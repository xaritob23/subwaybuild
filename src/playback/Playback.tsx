import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState } from '../types';
import { fmtDate, projectLL, unprojectLL } from '../geo';
import { drawScene } from './render';
import {
  buildTimeline,
  evaluateTimeline,
  type BuiltTimeline,
  type TimelineBeat,
  type View,
} from './timeline';

interface Props {
  state: AppState;
  dark: boolean;
  onClose: () => void;
  onAutoAssignDates: () => void;
  onHelp: () => void;
}

const KIND_ICON: Record<TimelineBeat['kind'], string> = {
  station: '🚉',
  line: '🚇',
  wpmove: '🛠️',
  close: '🚧',
  reopen: '🔄',
  multi: '✨',
};

function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function Playback({ state, dark, onClose, onAutoAssignDates, onHelp }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 960, h: 600 });
  const timeline: BuiltTimeline = useMemo(
    () => buildTimeline(state, canvasSize.w, canvasSize.h),
    [state, canvasSize.w, canvasSize.h],
  );

  const [playing, setPlaying] = useState(true);
  const [recording, setRecording] = useState(false);
  const [showNames, setShowNames] = useState(true);
  const [showMapBg, setShowMapBg] = useState(true);
  const [showLegend, setShowLegend] = useState(true);
  const [speedMul, setSpeedMul] = useState(1);
  const [uMs, setUMs] = useState(0);
  const [manualView, setManualView] = useState<View | null>(null);

  const uRef = useRef(0);
  const playingRef = useRef(true);
  const manualViewRef = useRef<View | null>(null);
  const lastAutoViewRef = useRef<View>(timeline.overview);
  const recRef = useRef<MediaRecorder | null>(null);
  const lastUiRef = useRef(0);
  const sizeRef = useRef({ w: 0, h: 0 });
  const dragRef = useRef<{ startX: number; startY: number; baseView: View } | null>(null);

  const liveRef = useRef({
    state,
    timeline,
    dark,
    showNames,
    showMapBg,
    showLegend,
    speedMul,
  });
  liveRef.current = { state, timeline, dark, showNames, showMapBg, showLegend, speedMul };
  manualViewRef.current = manualView;

  const stopRecording = () => {
    const rec = recRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  };

  // Observe wrapper size so overview & beat framing always match real viewport
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const update = () => {
      const cw = wrap.clientWidth;
      const ch = wrap.clientHeight;
      if (cw > 0 && ch > 0) {
        setCanvasSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [timeline.beats.length]);

  // Main render loop
  useEffect(() => {
    let raf = 0;
    let lastNow: number | null = null;

    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      if (!canvas || !wrap) return;

      const dtMs = lastNow === null ? 0 : Math.max(0, Math.min(64, nowMs - lastNow));
      lastNow = nowMs;

      const p = liveRef.current;
      const tl = p.timeline;

      // 1. Ensure backing store matches wrapper dimensions FIRST
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = wrap.clientWidth;
      const ch = wrap.clientHeight;
      if (cw > 0 && ch > 0 && (sizeRef.current.w !== cw || sizeRef.current.h !== ch)) {
        sizeRef.current = { w: cw, h: ch };
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }

      const w = sizeRef.current.w;
      const h = sizeRef.current.h;
      if (!w || !h) return;

      // 2. Advance animation cursor uRef
      if (playingRef.current && tl.totalDurationMs > 0) {
        uRef.current += dtMs * p.speedMul;
        if (uRef.current >= tl.totalDurationMs) {
          uRef.current = tl.totalDurationMs;
          playingRef.current = false;
          setPlaying(false);
          stopRecording();
        }
      }

      // 3. Evaluate deterministic camera & state at uRef
      const sample = evaluateTimeline(tl, uRef.current, w, h);
      lastAutoViewRef.current = sample.view;
      const activeView = manualViewRef.current ?? sample.view;

      // 4. Draw frame
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScene(
          ctx,
          {
            w,
            h,
            dark: p.dark,
            showMapBg: p.showMapBg,
            showLegend: p.showLegend,
            simT: sample.simT,
            view: activeView,
            focusBeat: sample.focusBeat,
            focusAlpha: sample.focusAlpha,
            actionProgress: sample.actionProgress,
            actionTs: sample.actionTs,
            showNames: p.showNames,
            nowMs,
            recording: recRef.current !== null,
          },
          p.state,
        );
      }

      // 5. Throttled React UI update
      if (nowMs - lastUiRef.current > 80) {
        lastUiRef.current = nowMs;
        setUMs(uRef.current);
      }
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      stopRecording();
    };
  }, []);

  const seekMs = (nextU: number) => {
    const clamped = Math.max(0, Math.min(timeline.totalDurationMs, nextU));
    uRef.current = clamped;
    setUMs(clamped);
  };

  const togglePlay = () => {
    if (!timeline.totalDurationMs) return;
    if (!playingRef.current) {
      // Re-attach to automatic camera when resuming playback
      setManualView(null);
      if (uRef.current >= timeline.totalDurationMs - 20) {
        uRef.current = 0;
        setUMs(0);
      }
    }
    playingRef.current = !playingRef.current;
    setPlaying(playingRef.current);
  };

  const jumpToBeat = (beat: TimelineBeat) => {
    setManualView(null);
    seekMs(beat.holdStartMs);
  };

  const stepBeat = (dir: -1 | 1) => {
    const { beats } = timeline;
    if (!beats.length) return;
    setManualView(null);
    if (dir > 0) {
      const next = beats.find((b) => b.holdStartMs > uRef.current + 80);
      seekMs(next ? next.holdStartMs : timeline.totalDurationMs);
    } else {
      let prev: TimelineBeat | undefined;
      for (let i = beats.length - 1; i >= 0; i--) {
        if (beats[i].holdStartMs < uRef.current - 300) {
          prev = beats[i];
          break;
        }
      }
      seekMs(prev ? prev.holdStartMs : 0);
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepBeat(1);
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepBeat(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline]);

  // Manual pan/zoom on canvas
  const onCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || recording) return;
    playingRef.current = false;
    setPlaying(false);
    const base = manualViewRef.current ?? lastAutoViewRef.current;
    dragRef.current = { startX: e.clientX, startY: e.clientY, baseView: { ...base } };
  };

  const onCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const p0 = projectLL([d.baseView.lat, d.baseView.lng], d.baseView.zoom);
    const [lat, lng] = unprojectLL({ x: p0.x - dx, y: p0.y - dy }, d.baseView.zoom);
    setManualView({ lat, lng, zoom: d.baseView.zoom });
  };

  const onCanvasMouseUp = () => {
    dragRef.current = null;
  };

  const onCanvasWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (recording) return;
    e.preventDefault();
    playingRef.current = false;
    setPlaying(false);
    const cur = manualViewRef.current ?? lastAutoViewRef.current;
    const nextZoom = Math.max(1.5, Math.min(18, cur.zoom - e.deltaY * 0.002));
    setManualView({ ...cur, zoom: nextZoom });
  };

  const snapshotPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.toBlob((b) => {
        if (!b) return;
        const url = URL.createObjectURL(b);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'subway-frame-' + Date.now() + '.png';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }, 'image/png');
    } catch {
      // ignore
    }
  };

  const startRecording = () => {
    const canvas = canvasRef.current;
    if (!canvas || !timeline.totalDurationMs) return;
    const stream = (
      canvas as HTMLCanvasElement & { captureStream(fps: number): MediaStream }
    ).captureStream(30);
    const mimes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimes.find(
      (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m),
    );
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(
        stream,
        mimeType ? { mimeType, videoBitsPerSecond: 10_000_000 } : undefined,
      );
    } catch {
      return;
    }
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'subway-timeline.webm';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 8000);
      recRef.current = null;
      setRecording(false);
    };
    recRef.current = rec;
    rec.start(250);
    setRecording(true);
    setManualView(null);
    uRef.current = 0;
    setUMs(0);
    playingRef.current = true;
    setPlaying(true);
  };

  const stationCount = Object.keys(state.stations).length;

  if (!timeline.beats.length) {
    return (
      <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 p-6">
        <div className="max-w-md rounded-xl border border-[var(--border)] bg-[var(--panel)] p-6 text-center shadow-2xl">
          <div className="mb-3 text-4xl">🎬</div>
          <h2 className="mb-2 text-lg font-bold text-[var(--text)]">No dated events yet</h2>
          <p className="mb-4 text-sm text-[var(--text-2)]">
            {stationCount > 0
              ? 'Your stations do not have opening dates assigned yet. Assign dates per station in the side panel, or generate sequential dates automatically:'
              : 'Add lines and stations with opening dates on the map first — then play or record the full development animation here.'}
          </p>
          <div className="flex justify-center gap-2">
            {stationCount > 0 && (
              <button
                onClick={onAutoAssignDates}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
              >
                ✨ Auto-assign sequential dates
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-lg border border-[var(--border)] bg-[var(--panel-2)] px-4 py-2 text-sm font-semibold text-[var(--text)]"
            >
              Back to editor
            </button>
          </div>
        </div>
      </div>
    );
  }

  const total = Math.max(1, timeline.totalDurationMs);
  const pct = (uMs / total) * 100;
  const uiSample = evaluateTimeline(timeline, uMs, canvasSize.w, canvasSize.h);

  return (
    <div className="fixed inset-0 z-[1000] flex flex-col bg-[var(--bg)]">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--panel)] px-4 py-2">
        <span className="text-lg">🎬</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-[var(--text)]">
            Development Animation
          </div>
          <div className="text-[11px] text-[var(--text-2)]">
            {fmtDate(uiSample.simT)} · stage {Math.max(1, uiSample.activeBeatIdx + 1)}/
            {timeline.beats.length}
          </div>
        </div>

        {manualView && (
          <button
            onClick={() => setManualView(null)}
            className="rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent)]"
            title="Return to automatic event camera"
          >
            🎯 Auto camera
          </button>
        )}

        <button
          onClick={() => setShowMapBg((v) => !v)}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
          title="Toggle geographic map tiles vs clean schematic grid"
        >
          {showMapBg ? '🗺️ Map on' : '📐 Grid'}
        </button>

        <button
          onClick={() => setShowNames((v) => !v)}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
          title="Toggle station names"
        >
          {showNames ? '🏷️ Names on' : '🏷️ Names off'}
        </button>

        <button
          onClick={() => setShowLegend((v) => !v)}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
          title="Toggle line legend (name, description, station stats)"
        >
          {showLegend ? '📊 Legend on' : '📊 Legend off'}
        </button>

        <button
          onClick={onHelp}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
          title="Tutorial"
        >
          ❓
        </button>

        <button
          onClick={snapshotPng}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
        >
          📸 PNG
        </button>

        <button
          onClick={recording ? stopRecording : startRecording}
          className={
            'rounded-md px-2.5 py-1.5 text-xs font-semibold text-white ' +
            (recording ? 'bg-red-600 hover:bg-red-700' : 'bg-[var(--accent)] hover:opacity-90')
          }
        >
          {recording ? '⏹ Stop REC' : '⏺ Record WebM'}
        </button>

        <button
          onClick={onClose}
          className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
        >
          ✕ Close
        </button>
      </div>

      {/* Main viewport + right-side beat list */}
      <div className="flex min-h-0 flex-1">
        <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-hidden">
          <canvas
            ref={canvasRef}
            onMouseDown={onCanvasMouseDown}
            onMouseMove={onCanvasMouseMove}
            onMouseUp={onCanvasMouseUp}
            onMouseLeave={onCanvasMouseUp}
            onWheel={onCanvasWheel}
            className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
          />
        </div>

        <div className="hidden w-72 flex-shrink-0 overflow-y-auto border-l border-[var(--border)] bg-[var(--panel)] md:block">
          <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">
            Stages ({timeline.beats.length})
          </div>
          {timeline.beats.map((beat, i) => {
            const isActive = i === uiSample.activeBeatIdx;
            return (
              <button
                key={beat.id}
                onClick={() => jumpToBeat(beat)}
                className={
                  'flex w-full items-start gap-2 border-b border-[var(--border-soft)] px-3 py-2 text-left transition-colors hover:bg-[var(--panel-2)] ' +
                  (isActive ? 'bg-[var(--accent-soft)]' : '')
                }
              >
                <span
                  className="mt-1 h-2.5 w-2.5 flex-shrink-0 rounded-full"
                  style={{ background: beat.color }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-[var(--text)]">
                    {KIND_ICON[beat.kind]} {beat.title}
                  </span>
                  <span className="block truncate text-[10px] text-[var(--text-2)]">
                    {beat.detail}
                  </span>
                  <span className="block text-[10px] font-medium text-[var(--text-2)] opacity-80">
                    {fmtDate(beat.ts)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom transport */}
      <div className="border-t border-[var(--border)] bg-[var(--panel)] px-4 py-3">
        <div className="mb-2 flex items-center gap-2">
          <button
            onClick={() => {
              setManualView(null);
              seekMs(0);
            }}
            className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
            title="Restart"
          >
            ⏮
          </button>
          <button
            onClick={() => stepBeat(-1)}
            className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
            title="Previous event (←)"
          >
            ⏪
          </button>
          <button
            onClick={togglePlay}
            className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white hover:opacity-90"
          >
            {playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <button
            onClick={() => stepBeat(1)}
            className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)]"
            title="Next event (→)"
          >
            ⏩
          </button>
          <select
            value={speedMul}
            onChange={(e) => setSpeedMul(Number(e.target.value))}
            className="rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-xs text-[var(--text)]"
            title="Animation speed"
          >
            <option value={0.5}>0.5× speed</option>
            <option value={0.75}>0.75× speed</option>
            <option value={1}>1× speed</option>
            <option value={1.5}>1.5× speed</option>
            <option value={2}>2× speed</option>
            <option value={3}>3× speed</option>
          </select>

          <div className="ml-auto text-xs font-semibold tabular-nums text-[var(--text)]">
            {fmtDuration(uMs)} / {fmtDuration(total)} · {fmtDate(uiSample.simT)}
          </div>
        </div>

        <div className="relative">
          <div className="pointer-events-none absolute inset-x-0 top-1/2 h-4 -translate-y-1/2">
            {timeline.beats.map((b) => (
              <span
                key={b.id}
                className="absolute top-0 h-2 w-0.5 rounded"
                style={{
                  left: `${(b.holdStartMs / total) * 100}%`,
                  background: b.color,
                  opacity: 0.9,
                }}
              />
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={total}
            step={16}
            value={uMs}
            onChange={(e) => {
              setManualView(null);
              seekMs(Number(e.target.value));
            }}
            className="tl-range relative w-full"
            style={{
              background: `linear-gradient(to right, var(--accent) ${pct}%, var(--switch-off) ${pct}%)`,
            }}
          />
        </div>

        <div className="mt-1 flex justify-between text-[10px] text-[var(--text-2)]">
          <span>{fmtDate(timeline.beats[0].ts)}</span>
          <span>Space = play/pause · ←/→ = prev/next stage · drag/wheel = inspect</span>
          <span>{fmtDate(timeline.beats[timeline.beats.length - 1].ts)}</span>
        </div>
      </div>
    </div>
  );
}
