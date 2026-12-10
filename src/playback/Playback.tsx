import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppState, PlayerSettings } from '../types';
import { fmtDate, projectLL, unprojectLL } from '../geo';
import { normalizeTrackGrowthSpeed, TRACK_GROWTH_SPEED_MAX, TRACK_GROWTH_SPEED_MIN } from '../playerSettings';
import { drawScene } from './render';
import { buildTimeline, evaluateTimeline, remapTimelineTime, type BuiltTimeline, type TimelineBeat, type View } from './timeline';
import { recordCanvas, supportedVideoFormats, VIDEO_QUALITY_SIZES, type VideoFormat, type VideoSession } from './video';
import { audioEngine, MUSIC_TRACKS, type SfxKind } from './audio';

interface Props {
  state: AppState;
  dark: boolean;
  settings: PlayerSettings;
  onSettingsChange: (next: PlayerSettings) => void;
  onUpdateEventCaption?: (date: string, text: string) => void;
  onClose: () => void;
  onAutoAssignDates: () => void;
  onHelp: () => void;
}

const KIND_ICON: Record<TimelineBeat['kind'], string> = {
  station: '🚉', line: '🚇', transfer: '⇄', rename: '🏷️', relocate: '📍',
  wpmove: '🛠️', close: '🚧', reopen: '🔓', note: '📝', multi: '✨',
};

/** Which sound effect plays when a stage becomes active. */
const SFX_FOR: Record<TimelineBeat['kind'], SfxKind | null> = {
  station: 'open', line: 'open', transfer: 'transfer', rename: 'rename', relocate: 'relocate',
  wpmove: 'align', close: 'close', reopen: 'reopen', note: 'note', multi: 'open',
};

const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5];
const SPEED_MIN = 0.1;
const SPEED_MAX = 10;
export function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)) * 100) / 100;
}
function fmtSpeed(v: number): string {
  return `${v}×`;
}
function customTrackId(trackId: string): string | null {
  return trackId.startsWith('custom:') ? trackId.slice('custom:'.length) : null;
}
function fmtFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const TOOL_BTN = 'rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--panel-2)] disabled:opacity-40 disabled:cursor-not-allowed';
const SETTINGS_KEY = 'S';

const APPEARANCE_MIN = 0.5;
const APPEARANCE_MAX = 2.5;
const clampAppearance = (v: number) => Math.round(Math.min(APPEARANCE_MAX, Math.max(APPEARANCE_MIN, v)) * 10) / 10;

function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/* ---------------- Settings dialog ---------------- */

type Tab = 'screen' | 'video' | 'audio';

function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5">
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-[var(--text)]">{label}</span>
        {hint && <span className="block text-[10px] leading-snug text-[var(--text-2)]">{hint}</span>}
      </span>
      <span className="relative inline-flex h-5 w-9 flex-shrink-0">
        <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="absolute inset-0 rounded-full bg-[var(--switch-off)] transition-colors peer-checked:bg-[var(--accent)]" />
        <span className="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

function Slider({ id, label, value, min, max, step, format, onChange }: {
  id: string; label: string; value: number; min: number; max: number; step: number;
  format: (v: number) => string; onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label htmlFor={id} className="flex items-center gap-2 py-1 text-xs text-[var(--text-2)]">
      <span className="w-[120px] flex-shrink-0">{label}</span>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
        className="tl-range min-w-0 flex-1" style={{ background: `linear-gradient(to right, var(--accent) ${pct}%, var(--switch-off) ${pct}%)` }} />
      <span className="w-[44px] flex-shrink-0 text-right font-semibold tabular-nums text-[var(--text)]">{format(value)}</span>
    </label>
  );
}

function Segmented<T extends string | number>({ options, value, onChange, disabled }: {
  options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; disabled?: boolean;
}) {
  return (
    <div className="flex gap-1" role="radiogroup">
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} disabled={disabled}
          onClick={() => onChange(o.value)}
          className={'flex-1 rounded-md border px-2 py-1.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed ' +
            (o.value === value ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--panel-2)]')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SettingsDialog({ settings, formats, onChange, onClose }: {
  settings: PlayerSettings;
  formats: VideoFormat[];
  onChange: (next: PlayerSettings) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>('screen');
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [speedDraft, setSpeedDraft] = useState<string | null>(null);
  const musicFileRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<PlayerSettings>) => onChange({ ...settings, ...patch });
  const formatsSupported = formats.length > 0;
  const effFormat: VideoFormat = formats.includes(settings.videoFormat) ? settings.videoFormat : (formats[0] ?? 'webm');

  const dataUrlFor = (trackId: string): string | undefined => {
    const cid = customTrackId(trackId);
    if (!cid) return undefined;
    return settings.customTracks.find((t) => t.id === cid)?.dataUrl;
  };

  const previewTrack = (id: string) => {
    if (previewing === id) { audioEngine.stopMusic(); setPreviewing(null); return; }
    void audioEngine.unlock();
    audioEngine.setEnabled(true);
    audioEngine.setMusicVolume(settings.musicVolume);
    void audioEngine.startMusic(id, dataUrlFor(id));
    setPreviewing(id);
  };
  useEffect(() => () => { if (previewing) audioEngine.stopMusic(); }, [previewing]);

  const onMusicFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files).filter((f) => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac|webm)$/i.test(f.name));
    if (!list.length) return;
    // Read all files first, then append them in a single settings update.
    Promise.all(list.map((file) => new Promise<{ name: string; dataUrl: string } | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '');
        resolve(dataUrl.startsWith('data:audio/') ? { name: file.name.replace(/\.[^.]+$/, ''), dataUrl } : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    }))).then((results) => {
      const added = results.filter((r): r is { name: string; dataUrl: string } => r !== null).map((r, i) => ({
        id: `ct_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 8)}`,
        name: r.name,
        dataUrl: r.dataUrl,
      }));
      if (added.length) {
        set({ customTracks: [...settings.customTracks, ...added] });
        // Decode in the background now, so preview/recording starts with no pause.
        added.forEach((t) => { void audioEngine.prepareCustomTrack(`custom:${t.id}`, t.dataUrl); });
      }
    });
    if (musicFileRef.current) musicFileRef.current.value = '';
  };

  const removeCustomTrack = (id: string) => {
    const next = settings.customTracks.filter((t) => t.id !== id);
    const patch: Partial<PlayerSettings> = { customTracks: next };
    if (settings.musicTrack === `custom:${id}`) patch.musicTrack = 'none';
    if (previewing === `custom:${id}`) { audioEngine.stopMusic(); setPreviewing(null); }
    audioEngine.dropCustomTrack(`custom:${id}`);
    onChange({ ...settings, ...patch });
  };

  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: 'screen', label: 'Screen', icon: '🖥' },
    { id: 'video', label: 'Video', icon: '🎥' },
    { id: 'audio', label: 'Sound', icon: '🔊' },
  ];
  const size = VIDEO_QUALITY_SIZES[settings.videoQuality];

  return (
    <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/55 p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Player settings"
        className="flex max-h-[90vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <span className="text-xl">⚙️</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold text-[var(--text)]">Settings</div>
            <div className="text-[10px] text-[var(--text-2)]">Press {SETTINGS_KEY} any time in the player to open this window</div>
          </div>
          <button onClick={onClose} className={TOOL_BTN} aria-label="Close settings">✕</button>
        </div>

        <div className="flex gap-1 border-b border-[var(--border)] px-3 pt-2">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={'rounded-t-md border border-b-0 px-3 py-1.5 text-xs font-semibold ' +
                (tab === t.id ? 'border-[var(--border)] bg-[var(--panel)] text-[var(--accent)]' : 'border-transparent text-[var(--text-2)] hover:text-[var(--text)]')}>
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'screen' && (
            <div className="space-y-3">
              <div>
                <Toggle label="Show map background" hint="OpenStreetMap tiles; off = clean schematic grid" checked={settings.showMapBg} onChange={(v) => set({ showMapBg: v })} />
                <Toggle label="Show station names" checked={settings.showNames} onChange={(v) => set({ showNames: v })} />
                <Toggle label="Show line legend" hint="Compact legend in the top-right corner" checked={settings.showLegend} onChange={(v) => set({ showLegend: v })} />
                {settings.showLegend && (
                  <Toggle label="Legend background" hint="Off = line badges and names directly over the map without a box" checked={settings.showLegendBg} onChange={(v) => set({ showLegendBg: v })} />
                )}
                <Toggle label="Show line numbers" hint="The line's number as plain digits above the track" checked={settings.showLineNumbers} onChange={(v) => set({ showLineNumbers: v })} />
                <Toggle label="Station ripple" hint="Spreading rings around stations that open, rename or move. Off = stations appear without the bloom." checked={settings.showStationRipple} onChange={(v) => set({ showStationRipple: v })} />
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">🎥 Camera on openings</div>
                <Segmented options={[{ value: 'follow', label: 'Follow the opening point' }, { value: 'frame', label: 'Show the whole section' }]}
                  value={settings.cameraMode} onChange={(v) => set({ cameraMode: v })} />
                <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">
                  {settings.cameraMode === 'follow'
                    ? 'The camera travels along the new track together with the running tip of the line; longer sections take longer to draw.'
                    : 'The camera frames the whole new section at once while the line is drawn (the classic view).'}
                </p>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Track drawing</div>
                <Slider id="set-track-growth-speed" label="Drawing speed" value={settings.trackGrowthSpeed}
                  min={TRACK_GROWTH_SPEED_MIN} max={TRACK_GROWTH_SPEED_MAX} step={0.1} format={(v) => fmtSpeed(v)}
                  onChange={(v) => set({ trackGrowthSpeed: normalizeTrackGrowthSpeed(v) })} />
                <p className="text-[10px] leading-snug text-[var(--text-2)]">
                  Lower values draw new sections more slowly. This is separate from the overall animation speed and applies to both camera modes and video.
                </p>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Appearance</div>
                <Slider id="set-station" label="🚉 Station size" value={settings.stationScale} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1} format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ stationScale: clampAppearance(v) })} />
                <Slider id="set-linewidth" label="🚇 Line thickness" value={settings.lineWidth} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1} format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ lineWidth: clampAppearance(v) })} />
                <Slider id="set-namesize" label="🔤 Name size" value={settings.nameScale} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1} format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ nameScale: clampAppearance(v) })} />
                <button onClick={() => set({ stationScale: 1, lineWidth: 1, nameScale: 1 })} disabled={settings.stationScale === 1 && settings.lineWidth === 1 && settings.nameScale === 1}
                  className={TOOL_BTN + ' mt-1'}>↺ Reset appearance</button>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">⏩ Animation speed</div>
                <div className="flex flex-wrap gap-1">
                  {SPEED_PRESETS.map((s) => (
                    <button key={s} type="button" onClick={() => set({ playbackSpeed: s })}
                      className={'rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ' +
                        (settings.playbackSpeed === s ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--panel-2)]')}>
                      {fmtSpeed(s)}
                    </button>
                  ))}
                </div>
                <Slider id="set-speed" label="Speed" value={Math.min(5, settings.playbackSpeed)} min={SPEED_MIN} max={5} step={0.05} format={(v) => fmtSpeed(v)}
                  onChange={(v) => set({ playbackSpeed: clampSpeed(v) })} />
                <div className="flex items-center gap-2 py-1 text-xs text-[var(--text-2)]">
                  <span className="w-[120px] flex-shrink-0">Custom speed</span>
                  <input type="number" aria-label="Custom animation speed" min={SPEED_MIN} max={SPEED_MAX} step={0.05}
                    value={speedDraft ?? settings.playbackSpeed}
                    onChange={(e) => setSpeedDraft(e.target.value)}
                    onBlur={() => {
                      const v = Number(speedDraft);
                      if (speedDraft !== null && Number.isFinite(v) && v > 0) set({ playbackSpeed: clampSpeed(v) });
                      setSpeedDraft(null);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    className="w-24 rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-xs text-[var(--text)]" />
                  <span className="text-[10px]">× (0.1–10, saved in the project JSON)</span>
                </div>
                <p className="text-[10px] leading-snug text-[var(--text-2)]">Speed also applies while recording video. The transport bar below stays in sync.</p>
              </div>
            </div>
          )}

          {tab === 'video' && (
            <div className="space-y-3">
              {!formatsSupported && (
                <p className="rounded-md border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3 py-2 text-[11px] text-[var(--text)]">Video recording is not available in this browser.</p>
              )}
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Format</div>
                <Segmented options={[{ value: 'mp4', label: 'MP4 (H.264)' }, { value: 'webm', label: 'WebM' }]} value={effFormat} onChange={(v) => set({ videoFormat: v })} />
                {!formats.includes('mp4') && <p className="mt-1 text-[10px] text-[var(--text-2)]">MP4 is not supported by this browser; WebM will be used.</p>}
                {formats.includes('mp4') && settings.audioEnabled && (settings.musicTrack !== 'none' || settings.sfxEnabled) && (
                  <p className="mt-1 text-[10px] text-[var(--text-2)]">Some browsers can't mux sound into MP4. If that happens, the recording automatically falls back to WebM so the sound is preserved.</p>
                )}
              </div>
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Quality</div>
                <Segmented options={[{ value: '1080p', label: '1080p' }, { value: '720p', label: '720p' }, { value: '480p', label: '480p' }]} value={settings.videoQuality} onChange={(v) => set({ videoQuality: v })} />
                <p className="mt-1 text-[10px] text-[var(--text-2)]">Output up to {size.w}×{size.h} px, keeping the preview's aspect ratio.</p>
              </div>
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Frame rate</div>
                <Segmented options={[{ value: 30, label: '30 fps' }, { value: 60, label: '60 fps' }]} value={settings.videoFps} onChange={(v) => set({ videoFps: v })} />
              </div>
              <Slider id="set-bitrate" label=" Bitrate" value={settings.videoBitrateKbps} min={1000} max={20000} step={500} format={(v) => `${(v / 1000).toFixed(1)} Mbps`} onChange={(v) => set({ videoBitrateKbps: v })} />
              <p className="text-[10px] leading-snug text-[var(--text-2)]">
                Higher quality, frame rate and bitrate give a sharper but larger file. Sound from the <b>Sound</b> tab is mixed into the video when the browser allows it.
              </p>
            </div>
          )}

          {tab === 'audio' && (
            <div className="space-y-3">
              <Toggle label="Sound enabled" hint="Master switch for music and effects (also mixed into the video)" checked={settings.audioEnabled} onChange={(v) => set({ audioEnabled: v })} />
              <div className={settings.audioEnabled ? '' : 'pointer-events-none opacity-50'}>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">Background music</div>
                <Segmented options={[{ value: 'none', label: 'None' }, ...MUSIC_TRACKS.map((t) => ({ value: t.id, label: t.name }))]} value={settings.musicTrack} onChange={(v) => { set({ musicTrack: v }); if (v === 'none') { audioEngine.stopMusic(); setPreviewing(null); } }} />
                {settings.musicTrack !== 'none' && !customTrackId(settings.musicTrack) && (
                  <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2">
                    <span className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{MUSIC_TRACKS.find((t) => t.id === settings.musicTrack)?.hint}</span>
                    <button onClick={() => previewTrack(settings.musicTrack)} className={TOOL_BTN}>{previewing === settings.musicTrack ? '⏹ Stop' : '▶ Preview'}</button>
                  </div>
                )}
                <div className="mt-3">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">🎵 My music</div>
                  <input ref={musicFileRef} type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm" multiple className="hidden"
                    onChange={(e) => onMusicFiles(e.target.files)} />
                  <button type="button" onClick={() => musicFileRef.current?.click()} className={TOOL_BTN + ' w-full'}>＋ Add music file(s)</button>
                  <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">You can add several songs. They are stored inside the project JSON and loop during the animation / video recording.</p>
                  {settings.customTracks.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      {settings.customTracks.map((t) => {
                        const trackId = `custom:${t.id}`;
                        const selected = settings.musicTrack === trackId;
                        const sizeKb = Math.round((t.dataUrl.length * 3) / 4 / 1024);
                        return (
                          <div key={t.id} className={'flex items-center gap-2 rounded-md border px-2.5 py-2 ' + (selected ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border)] bg-[var(--panel-2)]')}>
                            <button type="button" role="radio" aria-checked={selected} aria-label={`Use ${t.name} as background music`}
                              onClick={() => set({ musicTrack: selected ? 'none' : trackId })}
                              className={'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full border-2 ' + (selected ? 'border-[var(--accent)]' : 'border-[var(--border)]')}>
                              {selected && <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />}
                            </button>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-semibold text-[var(--text)]">{t.name}</span>
                              <span className="block text-[10px] text-[var(--text-2)]">≈ {fmtFileSize(sizeKb * 1024)} · loops in the animation</span>
                            </span>
                            <button type="button" onClick={() => previewTrack(trackId)} className={TOOL_BTN + ' !px-2 !py-1 !text-[10px]'}>{previewing === trackId ? '⏹' : '▶'}</button>
                            <button type="button" aria-label={`Remove ${t.name}`} onClick={() => removeCustomTrack(t.id)} className="px-1 text-xs font-bold text-[var(--danger)]">×</button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <Slider id="set-music-vol" label="Music volume" value={settings.musicVolume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => { set({ musicVolume: v }); audioEngine.setMusicVolume(v); }} />
                <div className="mt-2 border-t border-[var(--border)] pt-2">
                  <Toggle label="Sound effects on events" hint="Chime for openings, thud for closures, sweep for realignments…" checked={settings.sfxEnabled} onChange={(v) => set({ sfxEnabled: v })} />
                  <Slider id="set-sfx-vol" label="Effects volume" value={settings.sfxVolume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => { set({ sfxVolume: v }); audioEngine.setSfxVolume(v); }} />
                </div>
              </div>
              <p className="text-[10px] leading-snug text-[var(--text-2)]">Built-in music and effects are synthesised in the browser; your own songs are stored in the project JSON. Browsers allow sound only after a click or key press.</p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <button onClick={() => { audioEngine.stopMusic(); setPreviewing(null); }} className={TOOL_BTN}>Stop preview</button>
          <button onClick={onClose} className="ml-auto rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white">Done</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Player ---------------- */

export default function Playback({ state, dark, settings, onSettingsChange, onUpdateEventCaption, onClose, onAutoAssignDates, onHelp }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 960, h: 600 });
  const followCamera = settings.cameraMode === 'follow';
  const timeline: BuiltTimeline = useMemo(
    () => buildTimeline(state, canvasSize.w, canvasSize.h, { follow: followCamera, trackGrowthSpeed: settings.trackGrowthSpeed }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.stations, state.lines, state.transfers, state.closures, state.notes, canvasSize.w, canvasSize.h, followCamera, settings.trackGrowthSpeed],
  );

  const [playing, setPlaying] = useState(true);
  const [recording, setRecording] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [recInfo, setRecInfo] = useState<string | null>(null);
  const [formats] = useState(supportedVideoFormats);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoFile, setVideoFile] = useState<{ url: string; name: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [uMs, setUMs] = useState(0);
  const [manualView, setManualView] = useState<View | null>(null);

  const uRef = useRef(0);
  const playingRef = useRef(true);
  const manualViewRef = useRef<View | null>(null);
  const lastAutoViewRef = useRef<View>(timeline.overview);
  const recRef = useRef<VideoSession | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const lastUiRef = useRef(0);
  const sizeRef = useRef({ w: 0, h: 0 });
  const dragRef = useRef<{ startX: number; startY: number; baseView: View } | null>(null);
  const lastBeatIdxRef = useRef(-1);
  const previousTimelineRef = useRef(timeline);

  const liveRef = useRef({ state, timeline, dark, speedMul: settings.playbackSpeed, settings });
  liveRef.current = { state, timeline, dark, speedMul: settings.playbackSpeed, settings };
  manualViewRef.current = manualView;

  useLayoutEffect(() => {
    const previous = previousTimelineRef.current;
    if (previous === timeline) return;
    const nextTime = remapTimelineTime(previous, timeline, uRef.current);
    uRef.current = nextTime;
    setUMs(nextTime);
    lastBeatIdxRef.current = evaluateTimeline(timeline, nextTime, canvasSize.w, canvasSize.h).activeBeatIdx;
    previousTimelineRef.current = timeline;
  }, [timeline, canvasSize.w, canvasSize.h]);

  const effFormat: VideoFormat = formats.includes(settings.videoFormat) ? settings.videoFormat : (formats[0] ?? 'webm');

  const stopRecording = () => recRef.current?.stop();

  // keep the audio engine in sync with settings
  useEffect(() => {
    audioEngine.setEnabled(settings.audioEnabled);
    audioEngine.setMusicVolume(settings.musicVolume);
    audioEngine.setSfxVolume(settings.sfxVolume);
    audioEngine.setSfxEnabled(settings.sfxEnabled);
  }, [settings.audioEnabled, settings.musicVolume, settings.sfxVolume, settings.sfxEnabled]);

  // Decode the selected custom song as soon as the player opens (e.g. after loading
  // a project from JSON), so recording starts with music and no pause.
  useEffect(() => {
    const cid = customTrackId(settings.musicTrack);
    if (!cid) return;
    const dataUrl = settings.customTracks.find((t) => t.id === cid)?.dataUrl;
    if (dataUrl) void audioEngine.prepareCustomTrack(settings.musicTrack, dataUrl);
  }, [settings.musicTrack, settings.customTracks]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const update = () => {
      const cw = wrap.clientWidth;
      const ch = wrap.clientHeight;
      if (cw > 0 && ch > 0) setCanvasSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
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

      let reachedEnd = false;
      if (playingRef.current && tl.totalDurationMs > 0) {
        uRef.current += dtMs * p.speedMul;
        if (uRef.current >= tl.totalDurationMs) {
          uRef.current = tl.totalDurationMs;
          playingRef.current = false;
          setPlaying(false);
          reachedEnd = true;
        }
      }

      const sample = evaluateTimeline(tl, uRef.current, w, h);
      lastAutoViewRef.current = sample.view;
      const activeView = manualViewRef.current ?? sample.view;

      // sound effect when a new stage becomes active (only while playing forward)
      if (sample.activeBeatIdx !== lastBeatIdxRef.current) {
        const forward = sample.activeBeatIdx > lastBeatIdxRef.current;
        lastBeatIdxRef.current = sample.activeBeatIdx;
        const beat = tl.beats[sample.activeBeatIdx];
        if (forward && beat && playingRef.current) {
          const sfx = SFX_FOR[beat.kind];
          if (sfx) audioEngine.playSfx(sfx);
        }
      }

      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScene(ctx, {
          w, h, dark: p.dark, showMapBg: p.settings.showMapBg, showLegend: p.settings.showLegend,
          showLegendBg: p.settings.showLegendBg, overviewZoom: tl.overview.zoom,
          simT: sample.simT, view: activeView, focusBeat: sample.focusBeat, focusAlpha: sample.focusAlpha,
          actionProgress: sample.actionProgress, eventProgress: sample.eventProgress, actionTs: sample.actionTs, showNames: p.settings.showNames, nowMs,
          stationScale: p.settings.stationScale, lineWidth: p.settings.lineWidth, nameScale: p.settings.nameScale,
          showLineNumbers: p.settings.showLineNumbers, showStationRipple: p.settings.showStationRipple,
          growthDistance: sample.growthDistance, actionMs: sample.focusBeat?.actionMs,
        }, p.state);
      }

      const session = recRef.current;
      if (session) {
        session.frame(nowMs, reachedEnd);
        if (reachedEnd) requestAnimationFrame(() => { if (recRef.current === session) session.stop(); });
      }

      if (nowMs - lastUiRef.current > 80) {
        lastUiRef.current = nowMs;
        setUMs(uRef.current);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      recRef.current?.cancel();
      recRef.current = null;
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      audioEngine.stopMusic();
    };
  }, []);

  const seekMs = (nextU: number) => {
    if (recRef.current) return;
    const clamped = Math.max(0, Math.min(timeline.totalDurationMs, nextU));
    uRef.current = clamped;
    setUMs(clamped);
  };
  const togglePlay = () => {
    if (!timeline.totalDurationMs || recRef.current) return;
    void audioEngine.unlock();
    if (!playingRef.current) {
      setManualView(null);
      if (uRef.current >= timeline.totalDurationMs - 20) { uRef.current = 0; setUMs(0); lastBeatIdxRef.current = -1; }
    }
    playingRef.current = !playingRef.current;
    setPlaying(playingRef.current);
  };
  const jumpToBeat = (beat: TimelineBeat) => { setManualView(null); seekMs(beat.holdStartMs); };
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
        if (beats[i].holdStartMs < uRef.current - 300) { prev = beats[i]; break; }
      }
      seekMs(prev ? prev.holdStartMs : 0);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inText = Boolean(target && target.closest('input[type=text], input[type=number], textarea, select'));
      if (e.key === 'Escape') {
        if (settingsOpen) { setSettingsOpen(false); return; }
        if (recRef.current) stopRecording();
        else onClose();
        return;
      }
      if ((e.key === SETTINGS_KEY || e.key === SETTINGS_KEY.toLowerCase()) && !inText && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void audioEngine.unlock();
        setSettingsOpen((v) => !v);
        return;
      }
      const inField = Boolean(target && target.closest('input, select, textarea, button, a'));
      if (settingsOpen) return;
      if (e.key === ' ' && !inField) { e.preventDefault(); togglePlay(); }
      if (e.key === 'ArrowRight' && !inField) { e.preventDefault(); stepBeat(1); }
      if (e.key === 'ArrowLeft' && !inField) { e.preventDefault(); stepBeat(-1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, settingsOpen]);

  // Sync audio engine with playback/settings (music in preview + sfx).
  useEffect(() => {
    if (recording) return; // recording manages audio itself
    audioEngine.setEnabled(settings.audioEnabled);
    audioEngine.setSfxEnabled(settings.sfxEnabled);
    audioEngine.setSfxVolume(settings.sfxVolume);
    audioEngine.setMusicVolume(settings.musicVolume);
    if (settingsOpen) return; // let the settings dialog preview control music
    if (playing && settings.audioEnabled && settings.musicTrack !== 'none') {
      const cid = customTrackId(settings.musicTrack);
      void audioEngine.startMusic(settings.musicTrack, cid ? settings.customTracks.find((t) => t.id === cid)?.dataUrl : undefined);
    } else {
      audioEngine.stopMusic();
    }
  }, [playing, recording, settingsOpen, settings.audioEnabled, settings.musicTrack, settings.musicVolume, settings.sfxEnabled, settings.sfxVolume, settings.customTracks]);

  const pauseForInspect = () => {
    if (recRef.current) return;
    playingRef.current = false;
    setPlaying(false);
  };
  const onCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || recRef.current) return;
    pauseForInspect();
    dragRef.current = { startX: e.clientX, startY: e.clientY, baseView: { ...(manualViewRef.current ?? lastAutoViewRef.current) } };
  };
  const onCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const p0 = projectLL([d.baseView.lat, d.baseView.lng], d.baseView.zoom);
    const [lat, lng] = unprojectLL({ x: p0.x - (e.clientX - d.startX), y: p0.y - (e.clientY - d.startY) }, d.baseView.zoom);
    setManualView({ lat, lng, zoom: d.baseView.zoom });
  };
  const onCanvasMouseUp = () => { dragRef.current = null; };
  const onCanvasWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (recRef.current) return;
    const target = e.target as HTMLElement;
    if (target.closest('input')) return;
    e.preventDefault();
    pauseForInspect();
    const cur = manualViewRef.current ?? lastAutoViewRef.current;
    setManualView({ ...cur, zoom: Math.max(1.5, Math.min(18, cur.zoom - e.deltaY * 0.002)) });
  };

  const snapshotPng = () => {
    canvasRef.current?.toBlob((b) => {
      if (!b) return;
      const url = URL.createObjectURL(b);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'subway-frame-' + Date.now() + '.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }, 'image/png');
  };

  const startRecording = async () => {
    const canvas = canvasRef.current;
    if (!canvas?.width || !canvas.height || !timeline.totalDurationMs || recRef.current || preparing) return;
    setVideoError(null);
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    videoUrlRef.current = null;
    setVideoFile(null);

    // Prepare audio BEFORE the recorder starts: running context + decoded song,
    // so the video has sound from the very first frame with no pause.
    let audioStream: MediaStream | null = null;
    let musicFailed = false;
    if (settings.audioEnabled) {
      setPreparing(true);
      try {
        await audioEngine.unlock();
        const cid = customTrackId(settings.musicTrack);
        if (cid) {
          const dataUrl = settings.customTracks.find((t) => t.id === cid)?.dataUrl;
          if (!dataUrl) musicFailed = true;
          else if (!await audioEngine.prepareCustomTrack(settings.musicTrack, dataUrl)) musicFailed = true;
        }
        audioStream = audioEngine.createRecordingStream();
      } catch { audioStream = null; }
      setPreparing(false);
    }

    let session!: VideoSession;
    try {
      session = recordCanvas(canvas, {
        format: effFormat, quality: settings.videoQuality, fps: settings.videoFps, bitrateKbps: settings.videoBitrateKbps, audioStream,
      }, (result) => {
        recRef.current = null;
        setRecording(false);
        audioEngine.stopMusic();
        audioEngine.releaseRecordingStream();
        if ('error' in result) { setVideoError(result.error); return; }
        const url = URL.createObjectURL(result.file);
        videoUrlRef.current = url;
        const name = `subway-timeline.${session.format}`;
        setVideoFile({ url, name });
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
      });
    } catch (error) {
      audioEngine.releaseRecordingStream();
      setVideoError(error instanceof Error ? error.message : 'Could not start video recording.');
      return;
    }
    recRef.current = session;
    const sz = session.size();
    const actualFmt = session.format;
    const audioNote = session.hasAudio
      ? (musicFailed ? ' · sound (song failed to load)' : ' · sound')
      : (audioStream ? ` · no sound (${actualFmt.toUpperCase()} audio not supported)` : '');
    const fallbackNote = actualFmt !== effFormat ? ` · fell back to ${actualFmt.toUpperCase()}` : '';
    setRecInfo(`${sz.w}×${sz.h} · ${settings.videoFps} fps · ${(settings.videoBitrateKbps / 1000).toFixed(1)} Mbps${audioNote}${fallbackNote}`);
    setRecording(true);
    setSettingsOpen(false);
    manualViewRef.current = null;
    dragRef.current = null;
    uRef.current = 0;
    setUMs(0);
    lastBeatIdxRef.current = -1;
    playingRef.current = true;
    setPlaying(true);
    // background music starts with the recording (buffer already decoded above — no pause)
    if (settings.audioEnabled) {
      const cid = customTrackId(settings.musicTrack);
      void audioEngine.startMusic(settings.musicTrack, cid ? settings.customTracks.find((t) => t.id === cid)?.dataUrl : undefined);
    }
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
              <button onClick={onAutoAssignDates} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
                ✨ Auto-assign sequential dates
              </button>
            )}
            <button onClick={onClose} className="rounded-lg border border-[var(--border)] bg-[var(--panel-2)] px-4 py-2 text-sm font-semibold text-[var(--text)]">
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
      {/* Top toolbar — compact: transport is below, everything else lives in Settings */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--panel)] px-4 py-2">
        <span className="text-lg">🎬</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-[var(--text)]">Development Animation</div>
          <div className="text-[11px] text-[var(--text-2)]">
            {fmtDate(uiSample.simT)} · stage {Math.max(1, uiSample.activeBeatIdx + 1)}/{timeline.beats.length}
            {recording && recInfo && <span className="ml-2 font-semibold text-red-500">● REC {recInfo}</span>}
          </div>
        </div>
        {manualView && (
          <button onClick={() => setManualView(null)} className={TOOL_BTN + ' !border-[var(--accent)] !bg-[var(--accent-soft)] !text-[var(--accent)]'} title="Return to automatic event camera">
            🎯 Auto camera
          </button>
        )}
        <button onClick={onHelp} className={TOOL_BTN} title="Tutorial">❓</button>
        <button onClick={snapshotPng} className={TOOL_BTN} title="Save the current frame as PNG">📸 PNG</button>
        <button onClick={recording ? stopRecording : startRecording} disabled={!formats.length || preparing}
          className={'rounded-md px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white disabled:opacity-50 ' +
            (recording ? 'bg-red-600 hover:bg-red-700' : 'bg-[var(--accent)] hover:opacity-90')}
          title={`Record ${settings.videoQuality} · ${settings.videoFps} fps · ${effFormat.toUpperCase()}${settings.audioEnabled && settings.musicTrack !== 'none' ? ' · music' : ''}`}>
          {recording ? '⏹ Stop and save' : preparing ? '⏳ Preparing audio…' : `⏺ Record ${effFormat.toUpperCase()}`}
        </button>
        <button onClick={() => { void audioEngine.unlock(); setSettingsOpen(true); }} className={TOOL_BTN} title={`Settings (${SETTINGS_KEY})`}>⚙️ Settings</button>
        <button onClick={onClose} disabled={recording} className={TOOL_BTN}>✕ Close</button>
      </div>

      {(videoError || videoFile) && (
        <p role="status" className="border-b border-[var(--border)] bg-[var(--panel)] px-4 py-1.5 text-xs text-[var(--text-2)]">
          {videoError ?? (videoFile ? (
            <a href={videoFile.url} download={videoFile.name} className="font-semibold text-[var(--accent)] underline">
              Download {videoFile.name}
            </a>
          ) : '')}
        </p>
      )}

      {/* Viewport + stage list */}
      <div className="flex min-h-0 flex-1">
        <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-hidden">
          <canvas ref={canvasRef} onMouseDown={onCanvasMouseDown} onMouseMove={onCanvasMouseMove} onMouseUp={onCanvasMouseUp}
            onMouseLeave={onCanvasMouseUp} onWheel={onCanvasWheel}
            className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" />
        </div>
        <div className="hidden w-72 flex-shrink-0 overflow-y-auto border-l border-[var(--border)] bg-[var(--panel)] md:block">
          <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">
            Stages ({timeline.beats.length})
          </div>
          {timeline.beats.map((beat, i) => {
            const active = i === uiSample.activeBeatIdx;
            const beatCaption = state.captions?.[beat.date] ?? '';
            return (
              <div key={beat.id} className={'border-b border-[var(--border-soft)] ' + (active ? 'bg-[var(--accent-soft)]' : '')}>
                <button type="button" onClick={() => jumpToBeat(beat)} disabled={recording}
                  className="flex w-full items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--panel-2)]/60 disabled:cursor-not-allowed">
                  <span className="mt-1 h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: beat.color }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-[var(--text)]">{KIND_ICON[beat.kind]} {beat.title}</span>
                    <span className="block truncate text-[10px] text-[var(--text-2)]">{beat.detail}</span>
                    {!active && beatCaption.trim() && (
                      <span className="mt-0.5 block truncate text-[10px] font-medium text-[var(--accent)]">💬 {beatCaption}</span>
                    )}
                    <span className="block text-[10px] font-medium text-[var(--text-2)] opacity-80">{fmtDate(beat.ts)}</span>
                  </span>
                </button>
                {active && onUpdateEventCaption && !recording && (
                  <div className="px-3 pb-2">
                    <input
                      type="text"
                      aria-label={`Bottom caption for ${beat.date}`}
                      placeholder="💬 Add bottom caption…"
                      value={beatCaption}
                      onFocus={() => pauseForInspect()}
                      onChange={(e) => onUpdateEventCaption(beat.date, e.target.value)}
                      className="w-full rounded border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Transport */}
      <div className="border-t border-[var(--border)] bg-[var(--panel)] px-4 py-3">
        <div className="mb-2 flex items-center gap-2">
          <button onClick={() => { setManualView(null); seekMs(0); }} disabled={recording} className={TOOL_BTN} title="Restart">⏮</button>
          <button onClick={() => stepBeat(-1)} disabled={recording} className={TOOL_BTN} title="Previous event (←)">⏪</button>
          <button onClick={togglePlay} disabled={recording} className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50">
            {playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <button onClick={() => stepBeat(1)} disabled={recording} className={TOOL_BTN} title="Next event (→)">⏩</button>
          <select aria-label="Animation speed" value={settings.playbackSpeed} disabled={recording}
            onChange={(e) => onSettingsChange({ ...settings, playbackSpeed: clampSpeed(Number(e.target.value)) })}
            className="rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-xs text-[var(--text)] disabled:opacity-50">
            <option value={0.5}>0.5× speed</option>
            <option value={0.75}>0.75× speed</option>
            <option value={1}>1× speed</option>
            <option value={1.5}>1.5× speed</option>
            <option value={2}>2× speed</option>
            <option value={3}>3× speed</option>
            {![0.5, 0.75, 1, 1.5, 2, 3].includes(settings.playbackSpeed) && (
              <option value={settings.playbackSpeed}>{fmtSpeed(settings.playbackSpeed)} speed (custom)</option>
            )}
          </select>
          <div className="ml-auto text-xs font-semibold tabular-nums text-[var(--text)]">
            {fmtDuration(uMs)} / {fmtDuration(total)} · {fmtDate(uiSample.simT)}
          </div>
        </div>
        <div className="relative">
          <div className="pointer-events-none absolute inset-x-0 top-1/2 h-4 -translate-y-1/2">
            {timeline.beats.map((b) => (
              <span key={b.id} className="absolute top-0 h-2 w-0.5 rounded" style={{ left: `${(b.holdStartMs / total) * 100}%`, background: b.color, opacity: 0.9 }} />
            ))}
          </div>
          <input type="range" aria-label="Animation timeline" disabled={recording} min={0} max={total} step={16} value={uMs}
            onChange={(e) => { setManualView(null); seekMs(Number(e.target.value)); }}
            className="tl-range relative w-full"
            style={{ background: `linear-gradient(to right, var(--accent) ${pct}%, var(--switch-off) ${pct}%)` }} />
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-[var(--text-2)]">
          <span>{fmtDate(timeline.beats[0].ts)}</span>
          <span>Space = play/pause · ←/→ = prev/next stage · {SETTINGS_KEY} = settings · drag/wheel = inspect</span>
          <span>{fmtDate(timeline.endSimT)}</span>
        </div>
      </div>

      {settingsOpen && (
        <SettingsDialog settings={settings} formats={formats} onChange={onSettingsChange} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  );
}
