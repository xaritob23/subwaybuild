import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_DESIGN_SETTINGS, DEFAULT_VEHICLE_STYLE, type AppState, type Corner, type DesignSettings, type PlayerSettings, type Vehicle, type VehicleStyle,
} from '../types';
import { fmtDate, projectLL, unprojectLL } from '../geo';
import {
  clampEventDuration, EVENT_DURATION_MAX, EVENT_DURATION_MIN, normalizeEventDurations,
  normalizeTrackGrowthSpeed, TRACK_GROWTH_SPEED_MAX, TRACK_GROWTH_SPEED_MIN,
} from '../playerSettings';
import { drawScene, preloadVehicleImages } from './render';
import { buildTimeline, evaluateTimeline, remapTimelineTime, type BuiltTimeline, type TimelineBeat, type View } from './timeline';
import { stageTileZooms, tileZoomAt } from './tiles';
import { recordCanvas, supportedVideoFormats, videoFrameSize, type VideoFormat, type VideoSession } from './video';
import { BASEMAPS, BASEMAP_ORDER, basemapOf, onBasemapUnavailable, resetBasemapAvailability } from '../mapTiles';
import { planWindowTiles, preloadWindow } from './preload';
import { VehicleFields } from './VehicleFields';
import { audioEngine, MUSIC_TRACKS, type SfxKind } from './audio';
import { t, useLang, useT } from '../i18n';

interface Props {
  state: AppState;
  dark: boolean;
  settings: PlayerSettings;
  onSettingsChange: (next: PlayerSettings) => void;
  onUpdateEventCaption?: (date: string, text: string) => void;
  /** Change one card of the rolling stock — the look lives here, the content in the editor. */
  onUpdateVehicle?: (id: string, patch: Partial<Vehicle>) => void;
  onClose: () => void;
  onAutoAssignDates: () => void;
  onHelp: () => void;
}

const KIND_ICON: Record<TimelineBeat['kind'], string> = {
  station: '🚉', line: '🚇', transfer: '⇄', rename: '🏷️', relocate: '📍',
  wpmove: '🛠️', close: '🚧', reopen: '🔓', note: '📝', vehicle: '🚋', multi: '✨',
};

/** Which sound effect plays when a stage becomes active. */
const SFX_FOR: Record<TimelineBeat['kind'], SfxKind | null> = {
  station: 'open', line: 'open', transfer: 'transfer', rename: 'rename', relocate: 'relocate',
  wpmove: 'align', close: 'close', reopen: 'reopen', note: 'note', vehicle: 'open', multi: 'open',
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

type Tab = 'design' | 'animation' | 'video' | 'audio';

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

// Built on every render (not once at import), so the labels follow the interface language.
const cornerOptions = (): { value: Corner; label: string }[] => [
  { value: 'top-left', label: t('↖ Top left') },
  { value: 'top-right', label: t('↗ Top right') },
  { value: 'bottom-left', label: t('↙ Bottom left') },
  { value: 'bottom-right', label: t('↘ Bottom right') },
];
const unitOptions = (): { value: string; label: string }[] => [
  { value: 'metric', label: t('Kilometres') },
  { value: 'imperial', label: t('Miles') },
];
const DESIGN_INPUT = 'rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-[11px] font-semibold text-[var(--text)]';

function Section({ icon, title, children }: { icon: string; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-[var(--border)] bg-[var(--panel-2)]/35 px-3 py-2">
      <h3 className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{icon} {title}</h3>
      {children}
    </section>
  );
}

function SelectRow({ label, value, options, onChange }: {
  label: string;
  value: string;
  options?: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  const list = options ?? cornerOptions();
  return (
    <label className="flex items-center justify-between gap-3 py-1.5 text-xs font-semibold text-[var(--text)]">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={DESIGN_INPUT}>
        {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

function SettingsDialog({ settings, formats, previewAspect, onChange, onClose, state, onUpdateVehicle }: {
  settings: PlayerSettings;
  formats: VideoFormat[];
  /** Preview dimensions, used to preview the 'Preview' frame shape. */
  previewAspect: { w: number; h: number };
  onChange: (next: PlayerSettings) => void;
  onClose: () => void;
  state: AppState;
  onUpdateVehicle?: (id: string, patch: Partial<Vehicle>) => void;
}) {
  const t = useT();
  const vehicleCards = Object.values(state.vehicles ?? {}).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const [tab, setTab] = useState<Tab>('design');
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
        added.forEach((t) => { audioEngine.prepareCustomTrack(`custom:${t.id}`, t.dataUrl); });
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
    { id: 'design', label: t('Design'), icon: '🎨' },
    { id: 'animation', label: t('Animation'), icon: '🎬' },
    { id: 'video', label: t('Video'), icon: '🎥' },
    { id: 'audio', label: t('Sound'), icon: '🔊' },
  ];
  const design = settings.design ?? DEFAULT_DESIGN_SETTINGS;
  const setDesign = (patch: Partial<DesignSettings>) => set({ design: { ...design, ...patch } });
  const vehicleStyle: VehicleStyle = design.vehicle ?? DEFAULT_VEHICLE_STYLE;
  const setVehicleStyle = (patch: Partial<VehicleStyle>) => setDesign({ vehicle: { ...vehicleStyle, ...patch } });
  const size = videoFrameSize(settings.videoQuality, settings.videoAspect, previewAspect.w, previewAspect.h);

  return (
    <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/55 p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={t('Player settings')}
        className="flex max-h-[90vh] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <span className="text-xl">⚙️</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold text-[var(--text)]">{t('Settings')}</div>
            <div className="text-[10px] text-[var(--text-2)]">Press {SETTINGS_KEY} any time in the player to open this window</div>
          </div>
          <button onClick={onClose} className={TOOL_BTN} aria-label={t('Close settings')}>✕</button>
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
          {tab === 'design' && (
            <div className="space-y-3">
              <p className="rounded-md border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2 text-[10px] leading-snug text-[var(--text-2)]">{t('Every element of the animation has its own settings here. The preview, the PNG snapshot and the exported video all use exactly this design.')}</p>

              <Section icon="🗺" title={t('Basemap')}>
                <div className="space-y-2 py-1">
                  <SelectRow
                    label={t('Basemap')}
                    value={design.basemap}
                    options={BASEMAP_ORDER.map((id) => ({ value: id, label: t(BASEMAPS[id].label) }))}
                    onChange={(v) => { resetBasemapAvailability(); setDesign({ basemap: v }); }}
                  />
                  <p className="text-[10px] leading-snug text-[var(--text-2)]">{t(BASEMAPS[design.basemap as keyof typeof BASEMAPS]?.hint ?? '')}</p>
                  <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Every option works without an API key. If a tile service stops answering, the app switches to OpenStreetMap automatically so the animation never loses its map.')}</p>
                  <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">{t('This is the background of the film. The editor has its own base map — switch it in the top-right corner of the map.')}</p>
                  <Toggle label={t('Show map background')} hint={t('Off = clean schematic grid')} checked={settings.showMapBg} onChange={(v) => set({ showMapBg: v })} />
                  <Toggle label={t('Map credit')} hint={t('Small © Esri / © OpenStreetMap line at the bottom')} checked={design.showAttribution} onChange={(v) => setDesign({ showAttribution: v })} />
                  <SelectRow
                    label={t('Map detail in video')}
                    value={design.mapDetail}
                    options={[
                      { value: 'camera', label: t('Whole stage') },
                      { value: 'sharp', label: t('Sharp close-ups') },
                      { value: 'max', label: t('Maximum detail') },
                    ]}
                    onChange={(v) => setDesign({ mapDetail: v as DesignSettings['mapDetail'] })}
                  />
                  <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Every stage of the animation keeps one map scale: the camera flies smoothly at that scale, and the scale only steps at the cut between two events. Close-ups are painted at the camera’s own detail, so the map is never blown up into a few enormous roads. Only the tiles that actually enter the frame are downloaded — for whichever format you pick (16:9, 9:16, 1:1…).')}</p>
                  <Toggle
                    label={t('Preload frame tiles')}
                    hint={t('Fetch just the tiles of the upcoming frames before the recording starts')}
                    checked={design.mapPreload}
                    onChange={(v) => setDesign({ mapPreload: v })}
                  />
                  <Slider id="d-map-opacity" label={t('Map opacity')} value={design.mapOpacity} min={0.1} max={1} step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ mapOpacity: v })} />
                  <Slider id="d-map-sat" label={t('Map colour')} value={design.mapSaturation} min={0} max={1.6} step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ mapSaturation: v })} />
                  <Slider id="d-map-bright" label={t('Map brightness')} value={design.mapBrightness} min={0.7} max={1.4} step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ mapBrightness: v })} />
                  <Slider id="d-map-veil" label={t('Map veil')} value={design.mapVeil} min={0} max={0.7} step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ mapVeil: v })} />
                  <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Pale, desaturated tiles with a light veil keep the coloured lines readable — the look of the reference videos.')}</p>
                </div>
              </Section>

              <Section icon="🚉" title={t('Lines, stations & names')}>
                <Slider id="set-linewidth" label={t('🚇 Line thickness')} value={settings.lineWidth} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1}
                  format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ lineWidth: clampAppearance(v) })} />
                <Slider id="set-station" label={t('🚉 Station size')} value={settings.stationScale} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1}
                  format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ stationScale: clampAppearance(v) })} />
                <Slider id="set-namesize" label={t('🔤 Name size')} value={settings.nameScale} min={APPEARANCE_MIN} max={APPEARANCE_MAX} step={0.1}
                  format={(v) => `${v.toFixed(1)}×`} onChange={(v) => set({ nameScale: clampAppearance(v) })} />
                <div className="mt-2 mb-1 text-[10px] font-normal text-[var(--text-2)]">{t('Station ring colour')}</div>
                <Segmented options={[{ value: 'line', label: t('Line colour') }, { value: 'ink', label: t('Ink') }, { value: 'white', label: t('White on colour') }]}
                  value={design.stationRing} onChange={(v) => setDesign({ stationRing: v })} />
                <Slider id="d-ring" label={t('Ring thickness')} value={design.stationRingWidth} min={0.4} max={2.5} step={0.1}
                  format={(v) => `${v.toFixed(1)}×`} onChange={(v) => setDesign({ stationRingWidth: v })} />
                <div className="mt-2 mb-1 text-[10px] font-normal text-[var(--text-2)]">{t('Interchange marker')}</div>
                <Segmented options={[{ value: 'double', label: t('Double ring') }, { value: 'single', label: t('Single ring') }, { value: 'disc', label: t('Big disc') }]}
                  value={design.interchange} onChange={(v) => setDesign({ interchange: v })} />
                <Slider id="d-halo" label={t('Name halo')} value={design.nameHalo} min={0} max={2} step={0.1}
                  format={(v) => (v <= 0.05 ? 'off' : `${v.toFixed(1)}×`)} onChange={(v) => setDesign({ nameHalo: v })} />
                <div className="mt-2 mb-1 text-[10px] font-normal text-[var(--text-2)]">{t('Labels shown when names would overlap')}</div>
                <Segmented options={[{ value: 'auto', label: t('All that fit') }, { value: 'all', label: t('Always all') }, { value: 'major', label: t('Interchanges only') }]}
                  value={design.labelDensity} onChange={(v) => setDesign({ labelDensity: v })} />
                <Toggle label={t('Show station names')} checked={settings.showNames} onChange={(v) => set({ showNames: v })} />
                <Toggle label={t('Line numbers on the track')} hint={t('The line\'s badge as plain digits above the track')} checked={design.showLineNumbers} onChange={(v) => setDesign({ showLineNumbers: v })} />
                <Toggle label={t('Station ripple')} hint={t('Spreading rings around stations that open, rename or move')} checked={design.showStationRipple} onChange={(v) => setDesign({ showStationRipple: v })} />
              </Section>

              <Section icon="🗓" title={t('Year & date')}>
                <Toggle label={t('Show year counter')} checked={design.showYear} onChange={(v) => setDesign({ showYear: v })} />
                {design.showYear && (
                  <>
                    <SelectRow label={t('Position')} value={design.yearAnchor} onChange={(v) => setDesign({ yearAnchor: v as Corner })} />
                    <Slider id="d-year" label={t('Year size')} value={design.yearScale} min={0.4} max={1.8} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ yearScale: v })} />
                    <Toggle label={t('Show date')} checked={design.showDate} onChange={(v) => setDesign({ showDate: v })} />
                    {design.showDate && (
                      <>
                        <SelectRow label={t('Date style')} value={design.dateStyle}
                          options={[{ value: 'short', label: '23 Dec.' }, { value: 'long', label: '23 December' }, { value: 'numeric', label: '23.12.1865' }]}
                          onChange={(v) => setDesign({ dateStyle: v as DesignSettings['dateStyle'] })} />
                        <div className="py-1">
                          <Segmented options={[{ value: 'below', label: t('Under the year') }, { value: 'inline', label: t('Next to the year') }]}
                            value={design.dateLayout} onChange={(v) => setDesign({ dateLayout: v })} />
                        </div>
                      </>
                    )}
                    <Toggle label={t('Line about stations & lines')} hint={t('“12 stations · 1 line in service”')} checked={design.showCounters} onChange={(v) => setDesign({ showCounters: v })} />
                  </>
                )}
                <label className="flex items-center justify-between gap-3 py-1.5 text-xs font-semibold text-[var(--text)]">{t('Text colour')}<input type="color" aria-label={t('Text colour')} value={design.inkColor}
                    onChange={(e) => setDesign({ inkColor: e.target.value })}
                    className="h-7 w-12 cursor-pointer rounded border border-[var(--border)]" />
                </label>
                <SelectRow label={t('Palette')} value={design.palette}
                  options={[{ value: 'light', label: t('Light') }, { value: 'dark', label: t('Dark') }]}
                  onChange={(v) => setDesign({ palette: v as DesignSettings['palette'] })} />
                <SelectRow label={t('Font')} value={design.font}
                  options={[{ value: 'sans', label: t('Sans') }, { value: 'condensed', label: t('Condensed') }, { value: 'serif', label: t('Serif') }, { value: 'mono', label: t('Mono') }]}
                  onChange={(v) => setDesign({ font: v as DesignSettings['font'] })} />
              </Section>

              <Section icon="💬" title={t('Caption')}>
                <Toggle label={t('Show caption')} hint={t('Custom caption for the stage (editable in the stage list)')} checked={design.showCaption} onChange={(v) => setDesign({ showCaption: v })} />
                {design.showCaption && (
                  <>
                    <SelectRow label={t('Position')} value={design.captionAnchor} onChange={(v) => setDesign({ captionAnchor: v as Corner })} />
                    <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Notes of an event are shown here as well. The year block keeps its own corner: the caption stacks above it and never pushes the dates.')}</p>
                    <Slider id="d-cap" label={t('Caption size')} value={design.captionScale} min={0.4} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ captionScale: v })} />
                    <Slider id="d-capw" label={t('Text width')} value={design.captionWidth} min={0.25} max={1} step={0.02}
                      format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ captionWidth: v })} />
                    <Toggle label={t('Upper case')} checked={design.captionUppercase} onChange={(v) => setDesign({ captionUppercase: v })} />
                  </>
                )}
              </Section>

              <Section icon="📋" title={t('Legend')}>
                <Toggle label={t('Show legend')} checked={settings.showLegend} onChange={(v) => set({ showLegend: v })} />
                {settings.showLegend && (
                  <>
                    <div className="py-1">
                      <Segmented options={[{ value: 'plain', label: t('Plain') }, { value: 'card', label: t('Card') }, { value: 'discs', label: t('Badges') }]}
                        value={design.legendStyle} onChange={(v) => setDesign({ legendStyle: v })} />
                    </div>
                    <SelectRow label={t('Position')} value={design.legendAnchor} onChange={(v) => setDesign({ legendAnchor: v as Corner })} />
                    <Slider id="d-legend" label={t('Legend size')} value={design.legendScale} min={0.5} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ legendScale: v })} />
                    <label className="block py-1.5 text-xs font-semibold text-[var(--text)]">{t('Title')}<input type="text" value={design.legendTitle} onChange={(e) => setDesign({ legendTitle: e.target.value })}
                        className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-xs font-normal text-[var(--text)]" />
                    </label>
                    <Toggle label={t('Stations per line')} checked={design.legendCounts} onChange={(v) => setDesign({ legendCounts: v })} />
                  </>
                )}
              </Section>

              <Section icon="📊" title={t('Statistics panel')}>
                <Toggle label={t('Show statistics')} hint={t('Stations and track length, like the corner table in the reference videos')} checked={design.showStats} onChange={(v) => setDesign({ showStats: v })} />
                {design.showStats && (
                  <>
                    <SelectRow label={t('Rows')} value={design.statsMode}
                      options={[{ value: 'byNetwork', label: t('One per network') }, { value: 'byLine', label: t('One per line') }, { value: 'total', label: t('Network total') }]}
                      onChange={(v) => setDesign({ statsMode: v as DesignSettings['statsMode'] })} />
                    <SelectRow label={t('Position')} value={design.statsAnchor} onChange={(v) => setDesign({ statsAnchor: v as Corner })} />
                    <Slider id="d-stats" label={t('Panel size')} value={design.statsScale} min={0.5} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ statsScale: v })} />
                    <Toggle label={t('Column headers')} checked={design.statsShowHeader} onChange={(v) => setDesign({ statsShowHeader: v })} />
                    <SelectRow label={t('Units')} value={design.statsUnits} options={unitOptions()}
                      onChange={(v) => setDesign({ statsUnits: v as DesignSettings['statsUnits'] })} />
                    <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Networks come from each line\'s')}<b>Network</b>{t('field in the editor (Underground, DLR…). Length is measured along the track as it exists at the shown date.')}</p>
                  </>
                )}
              </Section>

              <Section icon="🗺" title={t('Minimap inset')}>
                <Toggle label={t('Show minimap')} hint={t('Small overview of the whole network with the current viewport')} checked={design.showInset} onChange={(v) => setDesign({ showInset: v })} />
                {design.showInset && (
                  <>
                    <SelectRow label={t('Position')} value={design.insetAnchor} onChange={(v) => setDesign({ insetAnchor: v as Corner })} />
                    <Slider id="d-inset" label={t('Width')} value={design.insetWidth} min={0.12} max={0.4} step={0.01}
                      format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ insetWidth: v })} />
                    <Toggle label={t('Viewport rectangle')} checked={design.insetShowViewport} onChange={(v) => setDesign({ insetShowViewport: v })} />
                  </>
                )}
              </Section>

              <Section icon="📏" title={t('Scale bar')}>
                <Toggle label={t('Show scale bar')} checked={design.showScaleBar} onChange={(v) => setDesign({ showScaleBar: v })} />
                {design.showScaleBar && (
                  <>
                    <SelectRow label={t('Position')} value={design.scaleAnchor} onChange={(v) => setDesign({ scaleAnchor: v as Corner })} />
                    <Slider id="d-scale" label={t('Size')} value={design.scaleScale} min={0.5} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ scaleScale: v })} />
                    <SelectRow label={t('Units')} value={design.scaleUnits} options={unitOptions()}
                      onChange={(v) => setDesign({ scaleUnits: v as DesignSettings['scaleUnits'] })} />
                  </>
                )}
              </Section>

              <Section icon="📝" title={t('Notes')}>
                <SelectRow label={t('How a note is shown')} value={design.noteStyle}
                  options={[{ value: 'card', label: t('Full screen, map dimmed') }, { value: 'caption', label: t('Caption') }]}
                  onChange={(v) => setDesign({ noteStyle: v as DesignSettings['noteStyle'] })} />
                <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('A full-screen note takes the stage on its date: the map dims and the text is read on its own. Notes at the very start of the clip are shown this way.')}</p>
                {design.noteStyle === 'card' && (
                  <>
                    <Slider id="d-note-dim" label={t('Background dimming')} value={design.noteDim} min={0} max={0.9} step={0.05}
                      format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setDesign({ noteDim: v })} />
                    <Slider id="d-note-scale" label={t('Text size')} value={design.noteScale} min={0.5} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setDesign({ noteScale: v })} />
                  </>
                )}
              </Section>

              <Section icon="🚋" title={t('Rolling stock')}>
                <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Photo cards shown on a vehicle\'s own date: the model name, its own colour and the badges of the lines it works on. The cards themselves are added in the editor (Working rolling stock).')}</p>
                <SelectRow label={t('Position')} value={vehicleStyle.anchor}
                  options={[
                    { value: 'bottom-left', label: t('Bottom left') }, { value: 'bottom-right', label: t('Bottom right') },
                    { value: 'top-left', label: t('Top left') }, { value: 'top-right', label: t('Top right') },
                  ]}
                  onChange={(v) => setVehicleStyle({ anchor: v as Corner })} />
                <Slider id="d-veh-w" label={t('Card width')} value={vehicleStyle.width} min={0.1} max={0.5} step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setVehicleStyle({ width: v })} />
                <Slider id="d-veh-aspect" label={t('Card height')} value={vehicleStyle.aspect} min={0.35} max={1.2} step={0.02}
                  format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setVehicleStyle({ aspect: v })} />
                <Slider id="d-veh-radius" label={t('Corner radius')} value={vehicleStyle.radius} min={0} max={48} step={1}
                  format={(v) => `${Math.round(v)} px`} onChange={(v) => setVehicleStyle({ radius: v })} />
                <Slider id="d-veh-gap" label={t('Space between cards')} value={vehicleStyle.gap} min={0} max={48} step={1}
                  format={(v) => `${Math.round(v)} px`} onChange={(v) => setVehicleStyle({ gap: v })} />
                <Slider id="d-veh-cards" label={t('Cards at once')} value={vehicleStyle.maxCards} min={1} max={6} step={1}
                  format={(v) => String(Math.round(v))} onChange={(v) => setVehicleStyle({ maxCards: Math.round(v) })} />
                <Slider id="d-veh-entrance" label={t('Entrance')} value={vehicleStyle.entrance} min={0} max={0.3} step={0.01}
                  format={(v) => (v <= 0.005 ? t('fade only') : `${Math.round(v * 100)}%`)} onChange={(v) => setVehicleStyle({ entrance: v })} />
                <div className="mt-2 border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{t('Model name')}</div>
                <label className="flex items-center justify-between gap-3 py-1.5 text-xs font-semibold text-[var(--text)]">{t('Name colour')}<input type="color" aria-label={t('Name colour')} value={vehicleStyle.nameColor}
                  onChange={(e) => setVehicleStyle({ nameColor: e.target.value })}
                  className="h-7 w-12 cursor-pointer rounded border border-[var(--border)]" /></label>
                <Slider id="d-veh-name" label={t('Name size')} value={vehicleStyle.nameScale} min={0.5} max={2} step={0.05}
                  format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setVehicleStyle({ nameScale: v })} />
                <Toggle label={t('Upper case name')} checked={vehicleStyle.nameUppercase} onChange={(v) => setVehicleStyle({ nameUppercase: v })} />
                <div className="mt-2 border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{t('Second line')}</div>
                <Toggle label={t('Show the second line')} hint={t('Years in service, depot, notes')} checked={vehicleStyle.showDetail} onChange={(v) => setVehicleStyle({ showDetail: v })} />
                {vehicleStyle.showDetail && (
                  <>
                    <label className="flex items-center justify-between gap-3 py-1.5 text-xs font-semibold text-[var(--text)]">{t('Colour')}<input type="color" aria-label={t('Second line colour')} value={vehicleStyle.detailColor}
                      onChange={(e) => setVehicleStyle({ detailColor: e.target.value })}
                      className="h-7 w-12 cursor-pointer rounded border border-[var(--border)]" /></label>
                    <Slider id="d-veh-detail" label={t('Size')} value={vehicleStyle.detailScale} min={0.5} max={2} step={0.05}
                      format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setVehicleStyle({ detailScale: v })} />
                  </>
                )}
                <div className="mt-2 border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{t('Line badges')}</div>
                <SelectRow label={t('Badges')} value={vehicleStyle.badges}
                  options={[{ value: 'filled', label: t('Filled') }, { value: 'outline', label: t('Outline') }, { value: 'none', label: t('Hidden') }]}
                  onChange={(v) => setVehicleStyle({ badges: v as VehicleStyle['badges'] })} />
                {vehicleStyle.badges !== 'none' && (
                  <Slider id="d-veh-badge" label={t('Badge size')} value={vehicleStyle.badgeScale} min={0.5} max={2} step={0.05}
                    format={(v) => `${v.toFixed(2)}×`} onChange={(v) => setVehicleStyle({ badgeScale: v })} />
                )}
                <div className="mt-2 border-t border-[var(--border)] pt-2">
                  <Slider id="d-veh-scrim" label={t('Darkening under the text')} value={vehicleStyle.scrim} min={0} max={1} step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setVehicleStyle({ scrim: v })} />
                  <Slider id="d-veh-shadow" label={t('Shadow')} value={vehicleStyle.shadow} min={0} max={1} step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setVehicleStyle({ shadow: v })} />
                </div>
                {vehicleCards.length > 0 && (
                  <div className="mt-2 border-t border-[var(--border)] pt-2">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-[var(--text-2)]">{t('Each card on its own')}</div>
                    <p className="mb-1.5 text-[10px] leading-snug text-[var(--text-2)]">{t('The name, the photo and the lines are set in the editor; here you decide how each card is printed.')}</p>
                    {vehicleCards.map((card) => (
                      <details key={card.id} className="mb-1 rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 py-1">
                        <summary className="cursor-pointer text-[11px] font-semibold text-[var(--text)]">
                          {card.name.trim() || t('Model')}
                          <span className="ml-1 font-normal text-[var(--text-2)]">{card.date}</span>
                          {!card.style && <span className="ml-1 text-[10px] font-normal text-[var(--text-2)]">· {t('general design')}</span>}
                        </summary>
                        <div className="pt-1">
                          <VehicleFields title={t('This card')} value={card.style}
                            onChange={(style) => onUpdateVehicle?.(card.id, { style })} />
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </Section>

              <Section icon="🖼" title={t('Video frame')}>
                <SelectRow label={t('Frame')} value={design.frameStyle}
                  options={[{ value: 'none', label: t('Full bleed') }, { value: 'solid', label: t('Border around the map') }]}
                  onChange={(v) => setDesign({ frameStyle: v as DesignSettings['frameStyle'], ...(v === 'solid' && design.framePadding < 1 ? { framePadding: 4 } : {}) })} />
                {design.frameStyle === 'solid' && (
                  <>
                    <label className="flex items-center justify-between gap-3 py-1.5 text-xs font-semibold text-[var(--text)]">{t('Frame colour')}<input type="color" value={design.frameColor} onChange={(e) => setDesign({ frameColor: e.target.value })}
                        className="h-7 w-12 cursor-pointer rounded border border-[var(--border)]" />
                    </label>
                    <Slider id="d-frame-pad" label={t('Frame padding')} value={design.framePadding} min={1} max={12} step={0.5}
                      format={(v) => `${v.toFixed(1)}%`} onChange={(v) => setDesign({ framePadding: v })} />
                    <Slider id="d-frame-rad" label={t('Corner radius')} value={design.frameRadius} min={0} max={48} step={1}
                      format={(v) => `${Math.round(v)} px`} onChange={(v) => setDesign({ frameRadius: v })} />
                  </>
                )}
              </Section>

              <button onClick={() => set({ design: DEFAULT_DESIGN_SETTINGS })} className={TOOL_BTN + ' w-full'}>{t('↺ Reset the whole design')}</button>
            </div>
          )}

          {tab === 'animation' && (
            <div className="space-y-3">
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('🎥 Camera on openings')}</div>
                <Segmented options={[{ value: 'follow', label: t('Follow the opening point') }, { value: 'frame', label: t('Show the whole section') }]}
                  value={settings.cameraMode} onChange={(v) => set({ cameraMode: v })} />
                <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">
                  {settings.cameraMode === 'follow'
                    ? t('The camera travels along the new track together with the running tip of the line; longer sections take longer to draw.')
                    : t('The camera frames the whole new section at once while the line is drawn (the classic view).')}
                </p>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Track drawing')}</div>
                <Slider id="set-track-growth-speed" label={t('Drawing speed')} value={settings.trackGrowthSpeed}
                  min={TRACK_GROWTH_SPEED_MIN} max={TRACK_GROWTH_SPEED_MAX} step={0.1} format={(v) => fmtSpeed(v)}
                  onChange={(v) => set({ trackGrowthSpeed: normalizeTrackGrowthSpeed(v) })} />
                <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Lower values draw new sections more slowly. This is separate from the overall animation speed and applies to both camera modes and video.')}</p>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('⏱ Time of each event')}</div>
                  {Object.keys(settings.eventDurations ?? {}).length > 0 && (
                    <button type="button" onClick={() => set({ eventDurations: {} })}
                      className="text-[10px] font-semibold text-[var(--accent)] hover:underline">{t('reset all')}</button>
                  )}
                </div>
                <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('The time of every event is set right in the stage list on the right — in the field next to the event. The camera distance follows that time: a longer stage is shown from closer, a quick one from further away. Empty = automatic.')}</p>
              </div>
              <div className="border-t border-[var(--border)] pt-2">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('⏩ Animation speed')}</div>
                <div className="flex flex-wrap gap-1">
                  {SPEED_PRESETS.map((sp) => (
                    <button key={sp} type="button" onClick={() => set({ playbackSpeed: sp })}
                      className={'rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ' +
                        (settings.playbackSpeed === sp ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--panel-2)]')}>
                      {fmtSpeed(sp)}
                    </button>
                  ))}
                </div>
                <Slider id="set-speed" label={t('Speed')} value={Math.min(5, settings.playbackSpeed)} min={SPEED_MIN} max={5} step={0.05} format={(v) => fmtSpeed(v)}
                  onChange={(v) => set({ playbackSpeed: clampSpeed(v) })} />
                <div className="flex items-center gap-2 py-1 text-xs text-[var(--text-2)]">
                  <span className="w-[120px] flex-shrink-0">{t('Custom speed')}</span>
                  <input type="number" aria-label={t('Custom animation speed')} min={SPEED_MIN} max={SPEED_MAX} step={0.05}
                    value={speedDraft ?? settings.playbackSpeed}
                    onChange={(e) => setSpeedDraft(e.target.value)}
                    onBlur={() => {
                      const v = Number(speedDraft);
                      if (speedDraft !== null && Number.isFinite(v) && v > 0) set({ playbackSpeed: clampSpeed(v) });
                      setSpeedDraft(null);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    className="w-24 rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1 text-xs text-[var(--text)]" />
                  <span className="text-[10px]">{t('× (0.1–10, saved in the project JSON)')}</span>
                </div>
                <Toggle label={t('Record at 1× speed')} hint={t("Video always plays at the timeline's own pace, whatever the preview speed is. Off = record at the preview speed.")} checked={settings.recordAtNormalSpeed} onChange={(v) => set({ recordAtNormalSpeed: v })} />
              </div>
            </div>
          )}

          {tab === 'video' && (
            <div className="space-y-3">
              {!formatsSupported && (
                <p className="rounded-md border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3 py-2 text-[11px] text-[var(--text)]">{t('Video recording is not available in this browser.')}</p>
              )}
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Format')}</div>
                <Segmented options={[{ value: 'mp4', label: 'MP4 (H.264)' }, { value: 'webm', label: 'WebM' }]} value={effFormat} onChange={(v) => set({ videoFormat: v })} />
                {!formats.includes('mp4') && <p className="mt-1 text-[10px] text-[var(--text-2)]">{t('MP4 is not supported by this browser; WebM will be used.')}</p>}
                {formats.includes('mp4') && settings.audioEnabled && (settings.musicTrack !== 'none' || settings.sfxEnabled) && (
                  <p className="mt-1 text-[10px] text-[var(--text-2)]">{t('Some browsers can\'t mux sound into MP4. If that happens, the recording automatically falls back to WebM so the sound is preserved.')}</p>
                )}
              </div>
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Frame shape')}</div>
                <Segmented options={[{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }, { value: 'source', label: t('Preview') }]}
                  value={settings.videoAspect} onChange={(v) => set({ videoAspect: v })} />
                <p className="mt-1 text-[10px] text-[var(--text-2)]">{t('16:9 is the YouTube standard; 9:16 suits Shorts, 1:1 works everywhere.')}</p>
              </div>
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Resolution')}</div>
                <Segmented options={[{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }, { value: '1440p', label: '1440p' }, { value: '4k', label: '4K' }]}
                  value={settings.videoQuality} onChange={(v) => set({ videoQuality: v })} />
                <p className="mt-1 text-[10px] text-[var(--text-2)]">{t('Output')}<b className="tabular-nums">{size.w}×{size.h}</b>{t('px. The scene is rendered natively at this size — not scaled up from the preview window — so text stays sharp.')}</p>
              </div>
              <div>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Frame rate')}</div>
                <Segmented options={[{ value: 30, label: t('30 fps') }, { value: 60, label: t('60 fps') }]} value={settings.videoFps} onChange={(v) => set({ videoFps: v })} />
              </div>
              <Slider id="set-bitrate" label={t('Bitrate')} value={settings.videoBitrateKbps} min={1000} max={40000} step={500} format={(v) => `${(v / 1000).toFixed(1)} Mbps`} onChange={(v) => set({ videoBitrateKbps: v })} />
              <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Higher resolution, frame rate and bitrate give a sharper but larger file. Sound from the')}<b>{t('Sound')}</b> tab is mixed into the video when the browser allows it.
                While recording, the preview shows exactly what is written to the file.
              </p>
            </div>
          )}

          {tab === 'audio' && (
            <div className="space-y-3">
              <Toggle label={t('Sound enabled')} hint={t('Master switch for music and effects (also mixed into the video)')} checked={settings.audioEnabled} onChange={(v) => set({ audioEnabled: v })} />
              <div className={settings.audioEnabled ? '' : 'pointer-events-none opacity-50'}>
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('Background music')}</div>
                <Segmented options={[{ value: 'none', label: t('None') }, ...MUSIC_TRACKS.map((t) => ({ value: t.id, label: t.name }))]} value={settings.musicTrack} onChange={(v) => { set({ musicTrack: v }); if (v === 'none') { audioEngine.stopMusic(); setPreviewing(null); } }} />
                {settings.musicTrack !== 'none' && !customTrackId(settings.musicTrack) && (
                  <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--panel-2)] px-3 py-2">
                    <span className="min-w-0 flex-1 text-[10px] text-[var(--text-2)]">{MUSIC_TRACKS.find((t) => t.id === settings.musicTrack)?.hint}</span>
                    <button onClick={() => previewTrack(settings.musicTrack)} className={TOOL_BTN}>{previewing === settings.musicTrack ? '⏹ Stop' : '▶ Preview'}</button>
                  </div>
                )}
                <div className="mt-3">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-2)]">{t('🎵 My music')}</div>
                  <input ref={musicFileRef} type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm" multiple className="hidden"
                    onChange={(e) => onMusicFiles(e.target.files)} />
                  <button type="button" onClick={() => musicFileRef.current?.click()} className={TOOL_BTN + ' w-full'}>{t('＋ Add music file(s)')}</button>
                  <p className="mt-1 text-[10px] leading-snug text-[var(--text-2)]">{t('You can add several songs. They are stored inside the project JSON and loop during the animation / video recording.')}</p>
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
                <Slider id="set-music-vol" label={t('Music volume')} value={settings.musicVolume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => { set({ musicVolume: v }); audioEngine.setMusicVolume(v); }} />
                <div className="mt-2 border-t border-[var(--border)] pt-2">
                  <Toggle label={t('Sound effects on events')} hint={t('Chime for openings, thud for closures, sweep for realignments…')} checked={settings.sfxEnabled} onChange={(v) => set({ sfxEnabled: v })} />
                  <Slider id="set-sfx-vol" label={t('Effects volume')} value={settings.sfxVolume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => { set({ sfxVolume: v }); audioEngine.setSfxVolume(v); }} />
                </div>
              </div>
              <p className="text-[10px] leading-snug text-[var(--text-2)]">{t('Built-in music and effects are synthesised in the browser; your own songs are stored in the project JSON. Browsers allow sound only after a click or key press.')}</p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--border)] bg-[var(--panel-2)] px-5 py-3">
          <button onClick={() => { audioEngine.stopMusic(); setPreviewing(null); }} className={TOOL_BTN}>{t('Stop preview')}</button>
          <button onClick={onClose} className="ml-auto rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white">{t('Done')}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Player ---------------- */

export default function Playback({ state, dark, settings, onSettingsChange, onUpdateEventCaption, onUpdateVehicle, onClose, onAutoAssignDates, onHelp }: Props) {
  const t = useT();
  // Language, so the stage labels (built inside buildTimeline → t()) follow a switch.
  const lang = useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 960, h: 600 });
  const followCamera = settings.cameraMode === 'follow';
  const timeline: BuiltTimeline = useMemo(
    () => buildTimeline(state, canvasSize.w, canvasSize.h, {
      follow: followCamera, trackGrowthSpeed: settings.trackGrowthSpeed, eventDurations: settings.eventDurations,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.stations, state.lines, state.transfers, state.closures, state.notes, canvasSize.w, canvasSize.h, followCamera, settings.trackGrowthSpeed, settings.eventDurations, lang],
  );

  // The exported file is rendered on its own canvas at the exact output resolution,
  // so neither the file nor the text depends on the size of the browser window.
  const exportSize = useMemo(
    () => videoFrameSize(settings.videoQuality, settings.videoAspect, canvasSize.w, canvasSize.h),
    [settings.videoQuality, settings.videoAspect, canvasSize.w, canvasSize.h],
  );
  const exportTimeline: BuiltTimeline = useMemo(
    () => buildTimeline(state, exportSize.w, exportSize.h, {
      follow: followCamera, trackGrowthSpeed: settings.trackGrowthSpeed, eventDurations: settings.eventDurations,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.stations, state.lines, state.transfers, state.closures, state.notes, exportSize.w, exportSize.h, followCamera, settings.trackGrowthSpeed, settings.eventDurations, lang],
  );
  // One tile zoom per stage: the map keeps its scale while the camera flies inside a stage,
  // and only steps at the cut between two events. Fixing the zoom for the whole clip meant
  // sizing it to the widest frame, which left close-ups painted from hugely magnified tiles —
  // a couple of enormous roads instead of a map.
  const previewTileZooms = useMemo(
    () => stageTileZooms(basemapOf(settings.design.basemap), timeline, canvasSize.w, canvasSize.h, settings.design.mapDetail),
    [timeline, canvasSize.w, canvasSize.h, settings.design.basemap, settings.design.mapDetail],
  );
  const exportTileZooms = useMemo(
    () => stageTileZooms(basemapOf(settings.design.basemap), exportTimeline, exportSize.w, exportSize.h, settings.design.mapDetail),
    [exportTimeline, exportSize.w, exportSize.h, settings.design.basemap, settings.design.mapDetail],
  );
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ensureExportCanvas = (w: number, h: number): HTMLCanvasElement => {
    let canvas = exportCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement('canvas');
      exportCanvasRef.current = canvas;
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return canvas;
  };

  const [playing, setPlaying] = useState(true);
  const [recording, setRecording] = useState(false);
  const [preparing, setPreparing] = useState(false);
  /** What the recorder is preparing right now (audio, map tiles…). */
  const [prepLabel, setPrepLabel] = useState<string | null>(null);
  const [recInfo, setRecInfo] = useState<string | null>(null);
  const [formats] = useState(supportedVideoFormats);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [basemapNotice, setBasemapNotice] = useState<string | null>(null);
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
  /** One look-ahead tile prefetch at a time, plus when it last ran. */
  const preloadRef = useRef({ busy: false, lastAt: 0 });
  const preloadAbortRef = useRef<AbortController | null>(null);
  const previousTimelineRef = useRef(timeline);

  const liveRef = useRef({ state, timeline, exportTimeline, exportSize, dark, speedMul: settings.playbackSpeed, settings, previewTileZooms, exportTileZooms });
  liveRef.current = { state, timeline, exportTimeline, exportSize, dark, speedMul: settings.playbackSpeed, settings, previewTileZooms, exportTileZooms };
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

  // Fall back to a working basemap instead of showing an empty map.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onSettingsChangeRef = useRef(onSettingsChange);
  onSettingsChangeRef.current = onSettingsChange;
  useEffect(() => onBasemapUnavailable((failed, fallback) => {
    const cur = settingsRef.current.design.basemap;
    if (cur !== failed) return;
    if (recRef.current) {
      setBasemapNotice('The basemap did not load. Stop the recording and pick another one in Settings → Design.');
      return;
    }
    onSettingsChangeRef.current({
      ...settingsRef.current,
      design: { ...settingsRef.current.design, basemap: fallback },
    });
    setBasemapNotice(`Basemap "${BASEMAPS[failed]?.label ?? failed}" is unavailable — switched to "${BASEMAPS[fallback]?.label ?? fallback}".`);
  }), []);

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

  /**
   * Fetch the tiles of the next frames only. The camera path is sampled ahead of the
   * playhead, so the map is ready exactly when those tiles enter the frame — and no other
   * tile of the map is downloaded at this zoom.
   */
  const prefetchAhead = (
    tl: BuiltTimeline, size: { w: number; h: number }, design: DesignSettings, fromU: number, ms: number,
  ) => {
    const st = preloadRef.current;
    if (st.busy) return;
    st.busy = true;
    st.lastAt = performance.now();
    const spans = tl === liveRef.current.exportTimeline ? liveRef.current.exportTileZooms : liveRef.current.previewTileZooms;
    void preloadWindow(tl, size, design, fromU, fromU + ms, { stepMs: 240, tileZoom: (tMs) => tileZoomAt(spans, tMs) })
      .catch(() => undefined)
      .finally(() => { st.busy = false; });
  };

  // Main render loop. While recording, the scene is drawn on the export canvas at the
  // exact video resolution and mirrored into the preview — what you see is what is saved.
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
      const session = recRef.current;
      const recordingNow = Boolean(session);
      const tl = recordingNow ? p.exportTimeline : p.timeline;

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
      // A recording always advances at the timeline's own pace unless the user opted out,
      // so the file never depends on the preview speed.
      const speedMul = recordingNow && p.settings.recordAtNormalSpeed ? 1 : p.speedMul;
      if (playingRef.current && tl.totalDurationMs > 0) {
        uRef.current += dtMs * speedMul;
        if (uRef.current >= tl.totalDurationMs) {
          uRef.current = tl.totalDurationMs;
          playingRef.current = false;
          setPlaying(false);
          reachedEnd = true;
        }
      }

      const outW = recordingNow ? p.exportSize.w : w;
      const outH = recordingNow ? p.exportSize.h : h;
      const sample = evaluateTimeline(tl, uRef.current, outW, outH);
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

      const drawOpts = (width: number, height: number) => ({
        w: width, h: height, dark: p.dark, showMapBg: p.settings.showMapBg, showLegend: p.settings.showLegend,
        showLegendBg: p.settings.showLegendBg, overviewZoom: tl.overview.zoom,
        simT: sample.simT, view: activeView, focusBeat: sample.focusBeat, focusAlpha: sample.focusAlpha,
        actionProgress: sample.actionProgress, eventProgress: sample.eventProgress, actionTs: sample.actionTs,
        showNames: p.settings.showNames, nowMs,
        stationScale: p.settings.stationScale, lineWidth: p.settings.lineWidth, nameScale: p.settings.nameScale,
        showLineNumbers: p.settings.design.showLineNumbers, showStationRipple: p.settings.design.showStationRipple,
        design: p.settings.design,
        growthDistance: sample.growthDistance, actionMs: sample.focusBeat?.actionMs,
        tileZoom: tileZoomAt(recordingNow ? p.exportTileZooms : p.previewTileZooms, uRef.current),
      });

      const ctx = canvas.getContext('2d');
      if (recordingNow && session) {
        const exp = ensureExportCanvas(p.exportSize.w, p.exportSize.h);
        const ectx = exp.getContext('2d', { alpha: false });
        if (ectx) {
          ectx.setTransform(1, 0, 0, 1, 0, 0);
          drawScene(ectx, drawOpts(exp.width, exp.height), p.state);
        }
        session.frame(nowMs, reachedEnd);
        if (reachedEnd) requestAnimationFrame(() => { if (recRef.current === session) session.stop(); });
        // Mirror the recorded frame into the visible viewport (letterboxed).
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.fillStyle = '#0b0d10';
          ctx.fillRect(0, 0, w, h);
          const scale = Math.min(w / exp.width, h / exp.height);
          const dw = exp.width * scale;
          const dh = exp.height * scale;
          ctx.drawImage(exp, (w - dw) / 2, (h - dh) / 2, dw, dh);
        }
      } else if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawScene(ctx, drawOpts(w, h), p.state);
      }

      // Keep the next ~1.4 s of frames fed with exactly their own tiles.
      if (p.settings.showMapBg && p.settings.design.mapPreload && playingRef.current
        && basemapOf(p.settings.design.basemap).url && nowMs - preloadRef.current.lastAt > 450) {
        prefetchAhead(
          tl,
          recordingNow ? p.exportSize : { w, h },
          p.settings.design,
          uRef.current,
          recordingNow ? 1400 : 900,
        );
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
      preloadAbortRef.current?.abort();
      preloadAbortRef.current = null;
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

  // Volumes and switches: cheap, and never restarts the song that is already playing.
  useEffect(() => {
    audioEngine.setSfxEnabled(settings.sfxEnabled);
    audioEngine.setSfxVolume(settings.sfxVolume);
    audioEngine.setMusicVolume(settings.musicVolume);
    // setEnabled(false) stops the music, so it only runs when the switch really changes.
    audioEngine.setEnabled(settings.audioEnabled);
  }, [settings.audioEnabled, settings.sfxEnabled, settings.sfxVolume, settings.musicVolume]);

  // Which track plays. Separate from the volumes above: dragging the volume slider used to
  // re-enter startMusic() on every tick, which restarted (or re-glitched) the song.
  useEffect(() => {
    if (recording) return; // recording manages audio itself
    if (settingsOpen) return; // let the settings dialog preview control music
    if (playing && settings.audioEnabled && settings.musicTrack !== 'none') {
      const cid = customTrackId(settings.musicTrack);
      void audioEngine.startMusic(settings.musicTrack, cid ? settings.customTracks.find((t) => t.id === cid)?.dataUrl : undefined);
    } else {
      audioEngine.stopMusic();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, recording, settingsOpen, settings.audioEnabled, settings.musicTrack]);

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

  /** Render one frame of the video timeline into a canvas at its native resolution. */
  const drawExportScene = (canvasEl: HTMLCanvasElement, uMs: number, viewOverride?: View | null) => {
    const ctx = canvasEl.getContext('2d', { alpha: false });
    if (!ctx) return;
    const sample = evaluateTimeline(exportTimeline, uMs, canvasEl.width, canvasEl.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawScene(ctx, {
      w: canvasEl.width, h: canvasEl.height, dark, showMapBg: settings.showMapBg, showLegend: settings.showLegend,
      showLegendBg: settings.showLegendBg, overviewZoom: exportTimeline.overview.zoom,
      simT: sample.simT, view: viewOverride ?? sample.view,
      focusBeat: sample.focusBeat, focusAlpha: sample.focusAlpha,
      actionProgress: sample.actionProgress, eventProgress: sample.eventProgress, actionTs: sample.actionTs,
      showNames: settings.showNames, nowMs: performance.now(),
      stationScale: settings.stationScale, lineWidth: settings.lineWidth, nameScale: settings.nameScale,
      showLineNumbers: settings.design.showLineNumbers, showStationRipple: settings.design.showStationRipple,
      design: settings.design,
      growthDistance: sample.growthDistance, actionMs: sample.focusBeat?.actionMs,
      tileZoom: tileZoomAt(exportTileZooms, uMs),
    }, state);
  };

  const snapshotPng = async () => {
    // PNG is rendered at the video resolution too, so a still frame can be used as a thumbnail.
    const exp = ensureExportCanvas(exportSize.w, exportSize.h);
    // A card whose photo has not been decoded yet would print without its picture.
    if (Object.keys(state.vehicles ?? {}).length) {
      try { await preloadVehicleImages(state); } catch { /* draw the plate instead */ }
    }
    if (settings.showMapBg && basemapOf(settings.design.basemap).url) {
      // Give the tiles of this exact frame a moment to decode, so the still is sharp.
      setPrepLabel('🗺 Map tiles…');
      const ac = new AbortController();
      const stopAt = window.setTimeout(() => ac.abort(), 2500);
      try {
        await preloadWindow(exportTimeline, { w: exp.width, h: exp.height }, settings.design,
          uRef.current, uRef.current + 1, { signal: ac.signal, stepMs: 200, tileZoom: (tMs) => tileZoomAt(exportTileZooms, tMs) });
      } catch { /* fall back to whatever is cached */ }
      window.clearTimeout(stopAt);
      setPrepLabel(null);
    }
    drawExportScene(exp, uRef.current, manualViewRef.current);
    exp.toBlob((b) => {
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
    const canvas = ensureExportCanvas(exportSize.w, exportSize.h);
    if (!canvas.width || !canvas.height || !timeline.totalDurationMs || recRef.current || preparing) return;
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

    // Map tiles: download only the tiles the opening seconds of the video will show.
    // Nothing else of the map is fetched at this detail zoom, so a "max detail" frame
    // still stays a few hundred tiles — and the first recorded frame is never blurry.
    if (settings.showMapBg && settings.design.mapPreload && basemapOf(settings.design.basemap).url) {
      setPreparing(true);
      // A short head start: the rolling prefetch keeps the rest of the recording fed.
      const windowMs = Math.min(exportTimeline.totalDurationMs || 900, 900);
      const planned = planWindowTiles(exportTimeline, exportSize, settings.design, 0, windowMs, 220, (tMs) => tileZoomAt(exportTileZooms, tMs));
      setPrepLabel(`🗺 Map tiles 0/${planned.length}`);
      const ac = new AbortController();
      preloadAbortRef.current?.abort();
      preloadAbortRef.current = ac;
      const stopAt = window.setTimeout(() => ac.abort(), 8000);
      try {
        await preloadWindow(exportTimeline, exportSize, settings.design, 0, windowMs, {
          signal: ac.signal,
          stepMs: 200,
          tileZoom: (tMs) => tileZoomAt(exportTileZooms, tMs),
          onProgress: (pr) => setPrepLabel(`🗺 Map tiles ${pr.loaded + pr.failed}/${pr.total}`),
        });
      } catch { /* a slow tile service must never block a recording */ }
      window.clearTimeout(stopAt);
      if (preloadAbortRef.current === ac) preloadAbortRef.current = null;
      setPrepLabel(null);
      setPreparing(false);
    }

    // Photos of the rolling stock: decoded before the recorder rolls, so no card misses its picture.
    if (Object.keys(state.vehicles ?? {}).length) {
      setPreparing(true);
      setPrepLabel(`🚋 ${t('Rolling stock photos')}`);
      try { await preloadVehicleImages(state); } catch { /* a broken photo must not block a recording */ }
      setPrepLabel(null);
      setPreparing(false);
    }

    drawExportScene(canvas, 0);

    let session!: VideoSession;
    try {
      session = recordCanvas(canvas, {
        format: effFormat, target: { w: exportSize.w, h: exportSize.h }, fps: settings.videoFps,
        bitrateKbps: settings.videoBitrateKbps, audioStream,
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
          <h2 className="mb-2 text-lg font-bold text-[var(--text)]">{t('No dated events yet')}</h2>
          <p className="mb-4 text-sm text-[var(--text-2)]">
            {stationCount > 0
              ? 'Your stations do not have opening dates assigned yet. Assign dates per station in the side panel, or generate sequential dates automatically:'
              : 'Add lines and stations with opening dates on the map first — then play or record the full development animation here.'}
          </p>
          <div className="flex justify-center gap-2">
            {stationCount > 0 && (
              <button onClick={onAutoAssignDates} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">{t('✨ Auto-assign sequential dates')}</button>
            )}
            <button onClick={onClose} className="rounded-lg border border-[var(--border)] bg-[var(--panel-2)] px-4 py-2 text-sm font-semibold text-[var(--text)]">{t('Back to editor')}</button>
          </div>
        </div>
      </div>
    );
  }

  // During recording the transport follows the video timeline (its action timings can differ).
  const activeTimeline = recording ? exportTimeline : timeline;
  const total = Math.max(1, activeTimeline.totalDurationMs);
  const pct = (uMs / total) * 100;
  const uiSample = recording
    ? evaluateTimeline(exportTimeline, uMs, exportSize.w, exportSize.h)
    : evaluateTimeline(timeline, uMs, canvasSize.w, canvasSize.h);

  return (
    <div className="fixed inset-0 z-[1000] flex flex-col bg-[var(--bg)]">
      {/* Top toolbar — compact: transport is below, everything else lives in Settings */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--panel)] px-4 py-2">
        <span className="text-lg">🎬</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold text-[var(--text)]">{t('Development Animation')}</div>
          <div className="text-[11px] text-[var(--text-2)]">
            {fmtDate(uiSample.simT)} · stage {Math.max(1, uiSample.activeBeatIdx + 1)}/{timeline.beats.length}
            {recording && recInfo && <span className="ml-2 font-semibold text-red-500">● REC {recInfo}</span>}
          </div>
        </div>
        {manualView && (
          <button onClick={() => setManualView(null)} className={TOOL_BTN + ' !border-[var(--accent)] !bg-[var(--accent-soft)] !text-[var(--accent)]'} title={t('Return to automatic event camera')}>{t('🎯 Auto camera')}</button>
        )}
        <button onClick={onHelp} className={TOOL_BTN} title={t('Tutorial')}>❓</button>
        <button onClick={() => { void snapshotPng(); }} className={TOOL_BTN} title={t('Save the current frame as PNG')}>{t('📸 PNG')}</button>
        {prepLabel && <span className="text-[11px] font-medium text-[var(--text-2)]">{prepLabel}</span>}
        <button onClick={recording ? stopRecording : startRecording} disabled={!formats.length || preparing}
          className={'rounded-md px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white disabled:opacity-50 ' +
            (recording ? 'bg-red-600 hover:bg-red-700' : 'bg-[var(--accent)] hover:opacity-90')}
          title={`Record ${exportSize.w}×${exportSize.h} · ${settings.videoFps} fps · ${effFormat.toUpperCase()}${settings.audioEnabled && settings.musicTrack !== 'none' ? ' · music' : ''}`}>
          {recording ? '⏹ Stop and save' : preparing ? `⏳ ${prepLabel ?? 'Preparing…'}` : `⏺ Record ${effFormat.toUpperCase()}`}
        </button>
        <button onClick={() => { void audioEngine.unlock(); setSettingsOpen(true); }} className={TOOL_BTN} title={`Settings (${SETTINGS_KEY})`}>{t('⚙️ Settings')}</button>
        <button onClick={onClose} disabled={recording} className={TOOL_BTN}>{t('✕ Close')}</button>
      </div>

      {basemapNotice && (
        <p role="status" className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--warning-soft,#fff7e6)] px-4 py-1.5 text-xs text-[var(--text)]">
          <span>🗺 {basemapNotice}</span>
          <button type="button" onClick={() => setBasemapNotice(null)} className="ml-auto px-1 font-bold text-[var(--text-2)]">×</button>
        </p>
      )}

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
            const durationKey = String(beat.ts);
            const customDuration = settings.eventDurations?.[durationKey];
            // Two stages of one date share the time of that date: the field sits on its first stage.
            const firstOfDate = i === 0 || timeline.beats[i - 1].ts !== beat.ts;
            return (
              <div key={beat.id} className={'border-b border-[var(--border-soft)] ' + (active ? 'bg-[var(--accent-soft)]' : '')}>
                <div className="flex items-stretch">
                  <button type="button" onClick={() => jumpToBeat(beat)} disabled={recording}
                    className="flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--panel-2)]/60 disabled:cursor-not-allowed">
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
                  {/* Time of this event: the camera distance follows it (longer = closer). */}
                  {!firstOfDate ? (
                    <div className="flex w-[62px] flex-shrink-0 items-center justify-center pr-2 text-[10px] text-[var(--text-2)]"
                      title={t('This stage shares the time of its date')}>↳</div>
                  ) : (
                  <div className="flex w-[62px] flex-shrink-0 flex-col items-center justify-center gap-0.5 pr-2"
                    title={t('Time of this event in seconds. Empty = automatic. The camera distance follows this time.')}>
                    <input
                      type="number" min={EVENT_DURATION_MIN} max={EVENT_DURATION_MAX} step={0.5}
                      aria-label={`${t('Time of this event')} — ${beat.title}`}
                      value={customDuration ?? ''}
                      placeholder={(Math.max(0.5, beat.actionMs / 1000)).toFixed(1)}
                      disabled={recording}
                      onFocus={() => pauseForInspect()}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const next = { ...(settings.eventDurations ?? {}) };
                        if (!raw) delete next[durationKey];
                        else {
                          const v = Number(raw);
                          if (!Number.isFinite(v) || v <= 0) return;
                          next[durationKey] = clampEventDuration(v);
                        }
                        onSettingsChange({ ...settings, eventDurations: normalizeEventDurations(next) });
                      }}
                      className="w-[50px] rounded border border-[var(--border)] bg-[var(--input)] px-1 py-0.5 text-right text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)] disabled:opacity-50" />
                    <span className="text-[9px] font-semibold uppercase tracking-wider text-[var(--text-2)]">{t('sec')}</span>
                  </div>
                  )}
                </div>
                {active && onUpdateEventCaption && !recording && (
                  <div className="px-3 pb-2">
                    <input
                      type="text"
                      aria-label={`Bottom caption for ${beat.date}`}
                      placeholder={t('💬 Add bottom caption…')}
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
          <button onClick={() => { setManualView(null); seekMs(0); }} disabled={recording} className={TOOL_BTN} title={t('Restart')}>⏮</button>
          <button onClick={() => stepBeat(-1)} disabled={recording} className={TOOL_BTN} title={t('Previous event (←)')}>⏪</button>
          <button onClick={togglePlay} disabled={recording} className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50">
            {playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <button onClick={() => stepBeat(1)} disabled={recording} className={TOOL_BTN} title={t('Next event (→)')}>⏩</button>
          <select aria-label={t('Animation speed')} value={settings.playbackSpeed} disabled={recording}
            onChange={(e) => onSettingsChange({ ...settings, playbackSpeed: clampSpeed(Number(e.target.value)) })}
            className="rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-xs text-[var(--text)] disabled:opacity-50">
            <option value={0.5}>{t('0.5× speed')}</option>
            <option value={0.75}>{t('0.75× speed')}</option>
            <option value={1}>{t('1× speed')}</option>
            <option value={1.5}>{t('1.5× speed')}</option>
            <option value={2}>{t('2× speed')}</option>
            <option value={3}>{t('3× speed')}</option>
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
          <input type="range" aria-label={t('Animation timeline')} disabled={recording} min={0} max={total} step={16} value={uMs}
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
        <SettingsDialog settings={settings} formats={formats} previewAspect={canvasSize} state={state} onUpdateVehicle={onUpdateVehicle}
          onChange={onSettingsChange} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  );
}
