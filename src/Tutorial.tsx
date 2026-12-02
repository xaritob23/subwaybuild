import { useEffect, useState } from 'react';

export const TUTORIAL_SEEN_KEY = 'mts_tutorial_seen_v1';

interface Step {
  emoji: string;
  title: string;
  points: React.ReactNode[];
  tip?: string;
}

const STEPS: Step[] = [
  {
    emoji: '🚇',
    title: 'Welcome to Metro Timeline Studio',
    points: [
      <>Draw a metro network on a real map, give stations <b>opening dates</b>, and the app turns it into a <b>development animation</b> — like the metro-history videos on YouTube.</>,
      <>Not sure where to start? Press <b>✨ Demo Metro</b> in the side panel: it loads a sample network with openings, a route realignment and a closed section.</>,
      <>You can reopen this guide any time with the <b>❓</b> button (in the panel header and in the player).</>,
    ],
  },
  {
    emoji: '🛤️',
    title: 'Step 1 — Lines & stations',
    points: [
      <><b>+ Add Line</b> → choose a label (e.g. “1”), a title, and colours. The <b>Line opening date</b> automatically defaults to the current <b>Event date</b>, and you can edit or clear it freely.</>,
      <>Select a line (click its round badge) and <b>click the map</b> to add stations. New stations are inserted into the nearest part of the line — a dashed preview shows where.</>,
      <>Drag a station to move it. Click a station to open the <b>Station inspector</b> (name, dates, add it to another line as an interchange).</>,
      <>Use <b>Search location</b> to fly to any city.</>,
    ],
    tip: 'Press ⟳ Circular for ring lines and 〜 Smooth for curved tracks.',
  },
  {
    emoji: '📅',
    title: 'Step 2 — Event date & opening dates',
    points: [
      <>The <b>Event date</b> field is the “current year” of your editing. Every new station receives it as its opening date.</>,
      <>Use the <b>+1m / +6m / +1y / +5y</b> buttons to move forward in time between sections, or enable <b>Auto-advance</b> so each new station is a few months later.</>,
      <>Set <b>Line opening date</b> in line settings to start a new line between existing stations on a later date. Its tracks grow into view when service starts.</>,
      <>A shared station only becomes an interchange when the second line reaches it. Open <b>⇄ Service and transfer</b> in the station inspector and set the <b>Transfer opening date</b>: until then the other lines do not go to the station. Each line's own service start can be set there too.</>,
      <>To move a station, set an <b>Event date</b> and drag the station on the map. <b>📍 Location history</b> keeps every dated position; the animation glides the station (and its lines) there on that date.</>,
      <>In <b>🏷️ Name history (renames)</b> inside the station inspector (or <b>Edit line settings</b> for lines), add dated renames — the animation updates station labels, line badges, and the legend right on schedule.</>,
    ],
  },
  {
    emoji: '🛠️',
    title: 'Step 3 — Waypoints & route realignments',
    points: [
      <>Switch to <b>+ Waypoint</b> and click the map to add invisible curve-control points between stations.</>,
      <>Set an <b>Event date</b> and drag the waypoint to record its position for that date. Other dates stay unchanged. In the video the track morphs to the new alignment on that date.</>,
      <>Turn off <b>Record moves (waypoints &amp; stations)</b> to drag things in the editor without changing any recorded keyframe or the animation.</>,
      <>Click a waypoint to see its <b>route history</b>: edit the date of each keyframe or delete one.</>,
      <>Waypoints are never shown as points in the animation — only the track changes.</>,
    ],
  },
  {
    emoji: '🚧',
    title: 'Step 4 — Closing stations and sections',
    points: [
      <>Press <b>🚧 Select for closure</b> in the panel, then <b>click directly on the map</b> on any track sections and/or stations you want to close.</>,
      <>Clicking only a station closes the stop while trains continue passing through; clicking only a track section closes the tunnel between stations; clicking both retires a branch and its stations together.</>,
      <>Set a <b>Closing date</b> and an optional <b>Reopening date</b> for temporary closures. For permanent closures (reopening left blank), choose <b>Disappear from map after</b> (never, 6 months, 1, 5, or 10 years) to completely remove even the grey trace.</>,
      <>In <b>Demo Metro</b>, watch Mayakovskaya (1955 station closure), Komsomolskaya – Lubyanka (1956 track closure), Okhotny Ryad → Prospekt Marksa (1957), Line 1 · Kirovskaya → Sokolnicheskaya (1958), and Zatsepa (1960 permanent closure that vanishes after 1 year).</>,
    ],
  },
  {
    emoji: '🎬',
    title: 'Step 5 — Animation & recording',
    points: [
      <>Press <b>🎬 Animate</b>. The camera starts from a full-network overview, <b>flies to each event, zooms in</b>, shows an event card, and glides to the next location.</>,
      <>Use <b>Map on / Grid</b> to switch between OpenStreetMap and a schematic background. Use <b>Names</b> and <b>Legend</b> to control the station labels and line statistics.</>,
      <>Use Space, ←/→ (previous/next stage), the speed selector, or drag/scroll the canvas to inspect manually (press 🎯 Auto camera to resume).</>,
      <>Select <b>MP4</b> or <b>WebM</b>, then press <b>Record</b>. Playback restarts and the video downloads at the end. <b>Stop and save</b> exports a shorter clip, and <b>PNG</b> saves the current frame.</>,
    ],
    tip: 'Add a short description to each line in “Edit line settings” — it is shown in the legend.',
  },
  {
    emoji: '💾',
    title: 'Saving your work',
    points: [
      <><b>💾</b> downloads the project as JSON (stations, lines, dates, waypoint history, transfers).</>,
      <><b>📂</b> loads it back — files from the original Simple Subway Map are also supported (dates can then be added or auto-assigned).</>,
      <>Nothing is uploaded anywhere: everything runs in your browser.</>,
    ],
  },
];

interface Props {
  open: boolean;
  initialStep?: number;
  onClose: () => void;
}

export default function Tutorial({ open, initialStep = 0, onClose }: Props) {
  const [step, setStep] = useState(initialStep);
  const [dontShow, setDontShow] = useState(false);

  useEffect(() => {
    if (open) setStep(initialStep);
  }, [open, initialStep]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') setStep((s) => Math.min(STEPS.length - 1, s + 1));
      if (e.key === 'ArrowLeft') setStep((s) => Math.max(0, s - 1));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const close = () => {
    if (dontShow) {
      try {
        localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
      } catch {
        /* ignore */
      }
    }
    onClose();
  };

  const s = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <span className="text-2xl">{s.emoji}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold text-[var(--text)]">{s.title}</div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-2)]">
              Tutorial · {step + 1} / {STEPS.length}
            </div>
          </div>
          <button
            onClick={close}
            className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--panel)]"
          >
            ✕
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-5 py-4">
          <ul className="space-y-2.5">
            {s.points.map((p, i) => (
              <li key={i} className="flex gap-2.5 text-[13px] leading-snug text-[var(--text)]">
                <span className="mt-[5px] h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--accent)]" />
                <span>{p}</span>
              </li>
            ))}
          </ul>
          {s.tip && (
            <div className="mt-4 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[12px] text-[var(--text)]">
              💡 {s.tip}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <div className="flex gap-1">
            {STEPS.map((_, i) => (
              <button
                key={i}
                onClick={() => setStep(i)}
                className={
                  'h-1.5 rounded-full transition-all ' +
                  (i === step ? 'w-5 bg-[var(--accent)]' : 'w-1.5 bg-[var(--switch-off)]')
                }
                aria-label={`Step ${i + 1}`}
              />
            ))}
          </div>
          <label className="ml-2 flex items-center gap-1.5 text-[11px] text-[var(--text-2)]">
            <input
              type="checkbox"
              checked={dontShow}
              onChange={(e) => setDontShow(e.target.checked)}
            />
            Don’t show on start
          </label>
          <div className="ml-auto flex gap-1.5">
            <button
              onClick={() => setStep((v) => Math.max(0, v - 1))}
              disabled={step === 0}
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--text)] disabled:opacity-40"
            >
              ← Back
            </button>
            <button
              onClick={() => (last ? close() : setStep((v) => v + 1))}
              className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white"
            >
              {last ? 'Start building 🚀' : 'Next →'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
