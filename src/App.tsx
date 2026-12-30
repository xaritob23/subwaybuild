import { useEffect, useMemo, useRef, useState } from 'react';
import type L from 'leaflet';
import {
  DEFAULT_DESIGN_SETTINGS, DEFAULT_PLAYER_SETTINGS, type DesignSettings, type PlayerSettings,
} from './types';
import type {
  AppState, ClosureContinuation, ClosureSegment, LatLng, Line, LineNode, LineRename, MapEvent,
  NetworkClosure, RetiredBranch, Station, StationMove, StationStop, TimelineNote, Transfer, Vehicle, WPEvent,
} from './types';
import {
  allLineNodes, findPermanentClosedEndsAt, isOpenEndId, permanentClosuresForStation, retireClosedBranch,
  deriveEvents, expandSectionToElementarySegments, genId, lineElementarySegments,
  normalizeDisappearDelay, normalizeLineDrawStyle, parseDate, readClosurePeriod, recordStationPosition,
  recordWaypointPosition, sameClosureSegment, segmentKey, sortLineRenames, sortStationMoves,
  sortStationRenames, sortWPEvents, stationClosureScope, stepIsoDate, validStationMoves, wrapLatLng,
} from './geo';
import type { ClosureDraft } from './editor/ClosureEditor';
import MapView, { findInsertion, type RectSelection, type TilesKey } from './editor/MapView';
import Panel, { type PanelProps } from './editor/Panel';
import Playback from './playback/Playback';
import Timeline from './editor/Timeline';
import Tutorial, { TUTORIAL_SEEN_KEY } from './Tutorial';
import MenuBar, { type MenuDef } from './desktop/MenuBar';
import { AppSettingsDialog, ScenePicker, WhatsNewDialog } from './desktop/Dialogs';
import { APP_VERSION, hasUnseenChanges, markVersionSeen } from './changelog';
import { followedCardDate } from './vehiclePeriod';
import { desktopBridge } from './desktop/bridge';
import { loadAppSettings, saveAppSettings, themeIsDark, type AppSettings } from './appSettings';
import { setLang, t, useT } from './i18n';
import {
  AUTOSAVE_ID, autosaveScene, listScenes, putScene, readScene,
  autosavedScene, deleteScene, clearScenes, type SceneSummary,
} from './scenes';
import { cleanVehicleStyle, normalizeEventDurations, normalizeTrackGrowthSpeed } from './playerSettings';
import { metromapFileName, packMetromap, parseProjectFile } from './projectFile';
import { BASEMAP_ORDER, BASEMAPS, onBasemapUnavailable, resetBasemapAvailability, resolveBasemapId } from './mapTiles';

const today = () => new Date().toISOString().slice(0, 10);
/** A date string if it parses as a date, otherwise null (used when loading JSON). */
const dateOrNull = (v: unknown): string | null => (typeof v === 'string' && v && parseDate(v) !== null ? v : null);

/** Clamp & round a loaded appearance value to the supported 0.5–2.5 range. */
function cleanAppearance(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(2.5, Math.max(0.5, n)) * 10) / 10;
}
function cleanUnit(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}
/** Clamp & round a loaded playback speed to the supported 0.1–10 range. */
function cleanSpeed(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(10, Math.max(0.1, n)) * 100) / 100;
}
/** Merge a loaded (possibly partial / legacy) design block onto the defaults. */
export function cleanDesign(raw: unknown): DesignSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_DESIGN_SETTINGS;
  const num = (v: unknown, lo: number, hi: number, fb: number) => {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return fb;
    return Math.round(Math.min(hi, Math.max(lo, n)) * 100) / 100;
  };
  const bool = (v: unknown, fb: boolean) => (typeof v === 'boolean' ? v : fb);
  const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fb: T): T =>
    (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fb);
  const color = (v: unknown, fb: string) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fb);
  const basemap = resolveBasemapId(r.basemap) ?? d.basemap;
  const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
  return {
    // 'auto' (follow the editor theme) is gone: the animation has a palette of its own.
    palette: oneOf(r.palette, ['light', 'dark'] as const, d.palette),
    font: oneOf(r.font, ['sans', 'condensed', 'serif', 'mono'] as const, d.font),
    basemap,
    mapOpacity: num(r.mapOpacity, 0.05, 1, d.mapOpacity),
    mapSaturation: num(r.mapSaturation, 0, 1.6, d.mapSaturation),
    mapBrightness: num(r.mapBrightness, 0.6, 1.6, d.mapBrightness),
    mapVeil: num(r.mapVeil, 0, 0.75, d.mapVeil),
    mapDetail: oneOf(r.mapDetail, ['camera', 'sharp', 'max'] as const, d.mapDetail),
    mapPreload: bool(r.mapPreload, d.mapPreload),
    showAttribution: bool(r.showAttribution, d.showAttribution),
    stationRing: oneOf(r.stationRing, ['line', 'ink', 'white'] as const, d.stationRing),
    stationRingWidth: num(r.stationRingWidth, 0.3, 3, d.stationRingWidth),
    interchange: oneOf(r.interchange, ['double', 'single', 'disc'] as const, d.interchange),
    nameHalo: num(r.nameHalo, 0, 2, d.nameHalo),
    labelDensity: oneOf(r.labelDensity, ['auto', 'all', 'major'] as const, d.labelDensity),
    showLineNumbers: bool(r.showLineNumbers, d.showLineNumbers),
    showStationRipple: bool(r.showStationRipple, d.showStationRipple),
    showYear: bool(r.showYear, d.showYear),
    yearAnchor: oneOf(r.yearAnchor, corners, d.yearAnchor),
    yearScale: num(r.yearScale, 0.3, 2, d.yearScale),
    showDate: bool(r.showDate, d.showDate),
    dateStyle: oneOf(r.dateStyle, ['short', 'long', 'numeric'] as const, d.dateStyle),
    dateLayout: oneOf(r.dateLayout, ['below', 'inline'] as const, d.dateLayout),
    showCounters: bool(r.showCounters, d.showCounters),
    inkColor: color(r.inkColor, d.inkColor),
    showCaption: bool(r.showCaption, d.showCaption),
    captionAnchor: oneOf(r.captionAnchor, corners, d.captionAnchor),
    captionScale: num(r.captionScale, 0.3, 2.5, d.captionScale),
    captionWidth: num(r.captionWidth, 0.2, 1, d.captionWidth),
    captionUppercase: bool(r.captionUppercase, d.captionUppercase),
    legendStyle: oneOf(r.legendStyle, ['plain', 'card', 'discs'] as const, d.legendStyle),
    legendAnchor: oneOf(r.legendAnchor, corners, d.legendAnchor),
    legendScale: num(r.legendScale, 0.4, 2.5, d.legendScale),
    legendTitle: typeof r.legendTitle === 'string' ? r.legendTitle.slice(0, 24) : d.legendTitle,
    legendCounts: bool(r.legendCounts, d.legendCounts),
    showStats: bool(r.showStats, d.showStats),
    statsMode: oneOf(r.statsMode, ['total', 'byNetwork', 'byLine'] as const, d.statsMode),
    statsAnchor: oneOf(r.statsAnchor, corners, d.statsAnchor),
    statsScale: num(r.statsScale, 0.4, 2.5, d.statsScale),
    statsShowHeader: bool(r.statsShowHeader, d.statsShowHeader),
    statsUnits: oneOf(r.statsUnits, ['metric', 'imperial'] as const, d.statsUnits),
    showInset: bool(r.showInset, d.showInset),
    insetAnchor: oneOf(r.insetAnchor, corners, d.insetAnchor),
    insetWidth: num(r.insetWidth, 0.1, 0.45, d.insetWidth),
    insetShowViewport: bool(r.insetShowViewport, d.insetShowViewport),
    showScaleBar: bool(r.showScaleBar, d.showScaleBar),
    scaleAnchor: oneOf(r.scaleAnchor, corners, d.scaleAnchor),
    scaleScale: num(r.scaleScale, 0.4, 2.5, d.scaleScale),
    scaleUnits: oneOf(r.scaleUnits, ['metric', 'imperial'] as const, d.scaleUnits),
    frameStyle: oneOf(r.frameStyle, ['none', 'solid'] as const, d.frameStyle),
    frameColor: color(r.frameColor, d.frameColor),
    framePadding: num(r.framePadding, 0, 14, d.framePadding),
    frameRadius: num(r.frameRadius, 0, 48, d.frameRadius),
    noteStyle: oneOf(r.noteStyle, ['card', 'caption'] as const, d.noteStyle),
    noteDim: num(r.noteDim, 0, 0.9, d.noteDim),
    noteScale: num(r.noteScale, 0.4, 2, d.noteScale),
    vehicle: cleanVehicleStyle(r.vehicle),
  };
}

/** Merge a loaded (possibly partial / legacy) settings object onto defaults. */
function cleanSettings(raw: unknown, legacyAppearance?: unknown): PlayerSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ap = (legacyAppearance && typeof legacyAppearance === 'object' ? legacyAppearance : {}) as Record<string, unknown>;
  const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fb: T): T => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fb);
  const bitrate = Number(r.videoBitrateKbps);
  const customTracks = Array.isArray(r.customTracks)
    ? (r.customTracks as Record<string, unknown>[]).flatMap((t) => {
        if (!t || typeof t.id !== 'string' || !t.id || typeof t.dataUrl !== 'string' || !t.dataUrl.startsWith('data:audio/')) return [];
        return [{ id: t.id, name: typeof t.name === 'string' && t.name ? t.name : 'Custom track', dataUrl: t.dataUrl }];
      })
    : [];
  const rawTrack = typeof r.musicTrack === 'string' ? r.musicTrack : DEFAULT_PLAYER_SETTINGS.musicTrack;
  const musicTrack = rawTrack === 'none' || rawTrack === 'ambient' || rawTrack === 'pulse' || rawTrack === 'curious'
    ? rawTrack
    : rawTrack.startsWith('custom:') && customTracks.some((t) => `custom:${t.id}` === rawTrack)
      ? rawTrack
      : DEFAULT_PLAYER_SETTINGS.musicTrack;
  return {
    stationScale: cleanAppearance(r.stationScale ?? ap.stationScale, 1),
    lineWidth: cleanAppearance(r.lineWidth ?? ap.lineWidth, 1),
    nameScale: cleanAppearance(r.nameScale, 1),
    showMapBg: typeof r.showMapBg === 'boolean' ? r.showMapBg : DEFAULT_PLAYER_SETTINGS.showMapBg,
    showNames: typeof r.showNames === 'boolean' ? r.showNames : DEFAULT_PLAYER_SETTINGS.showNames,
    showLegend: typeof r.showLegend === 'boolean' ? r.showLegend : DEFAULT_PLAYER_SETTINGS.showLegend,
    showLegendBg: typeof r.showLegendBg === 'boolean' ? r.showLegendBg : DEFAULT_PLAYER_SETTINGS.showLegendBg,
    // Legacy flat toggles now live inside the design block; keep old projects working.
    design: cleanDesign({
      showLineNumbers: r.showLineNumbers,
      showStationRipple: r.showStationRipple,
      ...(typeof r.design === 'object' && r.design ? r.design : {}),
    }),
    cameraMode: oneOf(r.cameraMode, ['follow', 'frame'] as const, DEFAULT_PLAYER_SETTINGS.cameraMode),
    playbackSpeed: cleanSpeed(r.playbackSpeed, DEFAULT_PLAYER_SETTINGS.playbackSpeed),
    recordAtNormalSpeed: typeof r.recordAtNormalSpeed === 'boolean' ? r.recordAtNormalSpeed : DEFAULT_PLAYER_SETTINGS.recordAtNormalSpeed,
    trackGrowthSpeed: normalizeTrackGrowthSpeed(r.trackGrowthSpeed),
    eventDurations: normalizeEventDurations(r.eventDurations),
    videoFormat: oneOf(r.videoFormat, ['mp4', 'webm'] as const, DEFAULT_PLAYER_SETTINGS.videoFormat),
    videoQuality: oneOf(r.videoQuality, ['4k', '1440p', '1080p', '720p', '480p'] as const, DEFAULT_PLAYER_SETTINGS.videoQuality),
    videoAspect: oneOf(r.videoAspect, ['16:9', '9:16', '1:1', 'source'] as const, DEFAULT_PLAYER_SETTINGS.videoAspect),
    videoFps: r.videoFps === 60 ? 60 : 30,
    videoBitrateKbps: Number.isFinite(bitrate) && bitrate > 0 ? Math.round(Math.min(40_000, Math.max(500, bitrate))) : DEFAULT_PLAYER_SETTINGS.videoBitrateKbps,
    audioEnabled: typeof r.audioEnabled === 'boolean' ? r.audioEnabled : DEFAULT_PLAYER_SETTINGS.audioEnabled,
    musicTrack,
    customTracks,
    musicVolume: cleanUnit(r.musicVolume, DEFAULT_PLAYER_SETTINGS.musicVolume),
    sfxEnabled: typeof r.sfxEnabled === 'boolean' ? r.sfxEnabled : DEFAULT_PLAYER_SETTINGS.sfxEnabled,
    sfxVolume: cleanUnit(r.sfxVolume, DEFAULT_PLAYER_SETTINGS.sfxVolume),
  };
}

function tutorialSeen(): boolean {
  try { return localStorage.getItem(TUTORIAL_SEEN_KEY) === '1'; } catch { return false; }
}

function nextName(prefix: string, obj: Record<string, { name: string }>): string {
  const used = new Set(Object.values(obj).map((o) => o.name));
  let i = Object.keys(obj).length + 1;
  while (used.has(`${prefix} ${i}`)) i++;
  return `${prefix} ${i}`;
}

function insertNode<T>(nodes: T[], node: T, after: number): T[] {
  const out = [...nodes];
  if (after < 0) out.unshift(node);
  else out.splice(Math.min(after + 1, out.length), 0, node);
  return out;
}

/** Sample network demonstrating every feature. Dates are illustrative, not historical. */
function buildDemoState(): AppState {
  const stations: Record<string, Station> = {
    s_sok: { id: 's_sok', name: 'Sokolniki', latlng: [55.7892, 37.6797], openDate: '1935-05-15' },
    s_kras: { id: 's_kras', name: 'Krasnoselskaya', latlng: [55.7801, 37.6663], openDate: '1935-05-15' },
    s_kom: {
      id: 's_kom', name: 'Komsomolskaya', latlng: [55.7755, 37.6553], openDate: '1935-05-15',
      transferDate: '1952-01-30', // Line 5 (1950) only reaches this Line 1 station when the transfer opens
    },
    s_lub: { id: 's_lub', name: 'Lubyanka', latlng: [55.7594, 37.6258], openDate: '1935-05-15' },
    s_okh: {
      id: 's_okh', name: 'Okhotny Ryad', renames: [{ id: 'rn_okh_1957', date: '1957-11-30', name: 'Prospekt Marksa' }],
      latlng: [55.7571, 37.6156], openDate: '1935-05-15',
    },
    s_pk: { id: 's_pk', name: 'Park Kultury', latlng: [55.7354, 37.5934], openDate: '1935-05-15' },
    s_spor: {
      id: 's_spor', name: 'Sportivnaya', openDate: '1957-05-01',
      moves: [
        { id: 'mv_spor_origin', date: null, latlng: [55.7235, 37.5629] },
        { id: 'mv_spor_1964', date: '1964-07-01', latlng: [55.7205, 37.5589] },
      ],
      latlng: [55.7205, 37.5589],
    },
    s_univ: { id: 's_univ', name: 'Universitet', latlng: [55.6931, 37.5344], openDate: '1959-01-12' },
    s_bel: { id: 's_bel', name: 'Belorusskaya', latlng: [55.7768, 37.5835], openDate: '1938-09-11' },
    s_may: { id: 's_may', name: 'Mayakovskaya', latlng: [55.7697, 37.5963], openDate: '1938-09-11' },
    s_tver: { id: 's_tver', name: 'Teatralnaya', latlng: [55.7586, 37.6194], openDate: '1938-09-11' },
    s_nov: { id: 's_nov', name: 'Novokuznetskaya', latlng: [55.7422, 37.6292], openDate: '1943-11-20' },
    s_pav: { id: 's_pav', name: 'Paveletskaya', latlng: [55.7313, 37.6378], openDate: '1943-11-20' },
    s_zat: { id: 's_zat', name: 'Zatsepa (temporary)', latlng: [55.7228, 37.6438], openDate: '1943-11-20' },
    s_kurs: { id: 's_kurs', name: 'Kurskaya', latlng: [55.7584, 37.6594], openDate: '1950-01-01' },
    s_tag: { id: 's_tag', name: 'Taganskaya', latlng: [55.7425, 37.6533], openDate: '1950-01-01' },
    s_kiev: { id: 's_kiev', name: 'Kievskaya', latlng: [55.7438, 37.5665], openDate: '1954-03-14' },
  };
  const lines: Record<string, Line> = {
    L1: {
      id: 'L1', label: '1', title: 'Line 1 · Kirovskaya',
      renames: [{ id: 'lr_l1_1958', date: '1958-06-01', title: 'Line 1 · Sokolnicheskaya' }],
      description: 'First line, NE–SW trunk', network: 'Metro', bg: '#e53935', fg: '#ffffff', openDate: '1935-05-15', circular: false, smooth: true,
      nodes: [
        { type: 'station', id: 's_sok' }, { type: 'station', id: 's_kras' }, { type: 'station', id: 's_kom' },
        { type: 'waypoint', id: 'wp_red_bend', latlng: [55.7668, 37.6462],
          events: [{ date: '1935-05-15', latlng: [55.7705, 37.6345] }, { date: '1952-06-15', latlng: [55.7668, 37.6462] }] },
        { type: 'station', id: 's_lub' }, { type: 'station', id: 's_okh' }, { type: 'station', id: 's_pk' },
        { type: 'station', id: 's_spor' }, { type: 'station', id: 's_univ' },
      ],
    },
    L2: {
      id: 'L2', label: '2', title: 'Line 2 · Green', description: 'Wartime extension south', network: 'Metro', bg: '#2e7d32', fg: '#ffffff',
      openDate: '1938-09-11', circular: false, smooth: true,
      nodes: [
        { type: 'station', id: 's_bel' }, { type: 'station', id: 's_may' }, { type: 'station', id: 's_tver' },
        { type: 'station', id: 's_nov' }, { type: 'station', id: 's_pav' }, { type: 'station', id: 's_zat' },
      ],
    },
    L5: {
      id: 'L5', label: '5', title: 'Line 5 · Circle', description: 'Ring line connecting the radial lines', network: 'Metro', bg: '#8d5524', fg: '#ffffff',
      openDate: '1950-01-01', circular: true, smooth: true,
      nodes: [
        { type: 'station', id: 's_pk' }, { type: 'station', id: 's_pav' }, { type: 'station', id: 's_tag' },
        { type: 'station', id: 's_kurs' }, { type: 'station', id: 's_kom' },
        { type: 'waypoint', id: 'wp_ring_north', latlng: [55.7835, 37.618], events: [{ date: null, latlng: [55.7835, 37.618] }] },
        { type: 'station', id: 's_bel' }, { type: 'station', id: 's_kiev' },
      ],
    },
  };
  const transfers: Record<string, Transfer> = { tr1: { id: 'tr1', a: 's_okh', b: 's_tver', openDate: '1944-01-01' } };
  const closures: Record<string, NetworkClosure> = {
    cl_may: { id: 'cl_may', closeDate: '1955-04-01', reopenDate: '1955-08-01', stationIds: ['s_may'], segments: [] },
    cl_red_works: { id: 'cl_red_works', closeDate: '1956-02-01', reopenDate: '1956-06-01', stationIds: [], segments: [{ lineId: 'L1', fromStationId: 's_kom', toStationId: 's_lub' }] },
    cl_zat: { id: 'cl_zat', closeDate: '1960-05-01', reopenDate: null, disappearAfterMonths: 12, stationIds: ['s_zat'], segments: [{ lineId: 'L2', fromStationId: 's_pav', toStationId: 's_zat' }] },
  };
  const notes: Record<string, TimelineNote> = {
    note_demo_1955: { id: 'note_demo_1955', date: '1955-01-01', text: 'Mid-century network overview' },
  };
  // Working rolling stock: the train that opened Line 1, and a later one that runs on two lines.
  const vehicles: Record<string, Vehicle> = {
    vh_demo_a: {
      id: 'vh_demo_a', name: 'А (A)', date: '1935-05-15', lineIds: ['L1'],
      detail: '1935–1951 · depot 1', style: { nameColor: '#ffd54f' },
    },
    vh_demo_g: { id: 'vh_demo_g', name: 'Г (G)', date: '1950-01-01', lineIds: ['L1', 'L5'], detail: '1947–1965 · ring line' },
  };
  return { stations, lines, transfers, closures, notes, vehicles };
}

export default function App({ variant = 'web' }: { variant?: 'web' | 'desktop' } = {}) {
  /** The desktop build adds a window menu and keeps scenes in the browser. */
  const shell = variant === 'desktop';
  const [appSettings, setAppSettings] = useState<AppSettings>(() => {
    const loaded = loadAppSettings({ autosave: shell });
    // Applied before the editor renders, so the very first paint is in the right language.
    setLang(loaded.lang);
    return loaded;
  });
  // Subscribed to the language: a switch re-renders the whole editor.
  useT();
  const [state, setState] = useState<AppState>({ stations: {}, lines: {}, transfers: {}, closures: {}, notes: {}, vehicles: {}, captions: {} });
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [selectedWaypointId, setSelectedWaypointId] = useState<string | null>(null);
  const [closureDraft, setClosureDraft] = useState<ClosureDraft | null>(null);
  const [editMode, setEditMode] = useState<'station' | 'waypoint'>('station');
  /** `S`: drag a rectangle to pick several stations and waypoints at once. */
  const [selectMode, setSelectMode] = useState(false);
  const [rectSelection, setRectSelection] = useState<RectSelection | null>(null);
  /** Where the last save went, so `J` can overwrite it without asking again. */
  const lastSaveRef = useRef<{ id: string; name: string } | null>(null);
  const [editorDate, setEditorDate] = useState<string>(today());
  /** Active continuation of a line past a permanently closed section (new stations attach after `afterStationId`). */
  const [continuation, setContinuation] = useState<{
    lineId: string;
    /** node (station or waypoint) the next added node attaches to */
    afterStationId: string;
    /** station the continuation started from (shown in the panel) */
    originStationId: string;
    from: string | null;
    /** 'after' = grow toward the end of the line, 'before' = grow toward its start */
    dir: 'after' | 'before';
  } | null>(null);
  /** Index to pass to insertNode so a new node attaches to the continuation anchor, or null when not continuing. */
  const continuationInsertIndex = (line: Line, cont: NonNullable<typeof continuation>): number | null => {
    const i = line.nodes.findIndex((n) => n.id === cont.afterStationId);
    if (i < 0) return null;
    return cont.dir === 'after' ? i : i - 1;
  };
  const [recordMoves, setRecordMoves] = useState(true);
  const [autoStepMonths, setAutoStepMonths] = useState<number>(0);
  const [settings, setSettings] = useState<PlayerSettings>(DEFAULT_PLAYER_SETTINGS);
  const [dark, setDark] = useState(() => themeIsDark(appSettings.theme));
  const [showAppSettings, setShowAppSettings] = useState(false);
  /** The list of changes, and whether this version's list has been read already. */
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [newsSeen, setNewsSeen] = useState(() => !hasUnseenChanges());
  const openWhatsNew = () => { setShowWhatsNew(true); setNewsSeen(true); markVersionSeen(); };
  const [scenePicker, setScenePicker] = useState(false);
  const [scenes, setScenes] = useState<SceneSummary[]>(() => listScenes());
  const [exited, setExited] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showPlayback, setShowPlayback] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState<boolean>(() => appSettings.showTutorial && !tutorialSeen());
  const [tutorialStep, setTutorialStep] = useState(0);
  const [toast, setToast] = useState<{ msg: string; id: number } | null>(null);

  const openTutorial = (step = 0) => { setTutorialStep(step); setTutorialOpen(true); };

  const mapRef = useRef<L.Map | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  // The editor has a base map of its own (OSM by default): it is a working surface, not a
  // frame of the film, so it is an app preference. The animation keeps its own basemap in the
  // project design — pale Esri by default, selectable in Design → Basemap.
  const editorBasemap = appSettings.editorBasemap;
  const editorTilesKey = (BASEMAPS[editorBasemap]?.url ? editorBasemap : 'osm') as TilesKey;
  const setEditorBasemap = (id: string) => {
    resetBasemapAvailability();
    const next = resolveBasemapId(id);
    if (!next) return;
    setAppSettings((prev) => ({ ...prev, editorBasemap: next }));
  };

  const events: MapEvent[] = useMemo(() => deriveEvents(state), [state]);
  /** The Timeline date as a timestamp: the editor map is drawn as it is on this day. */
  const editorT = parseDate(editorDate) ?? parseDate(today()) ?? Date.now();

  useEffect(() => { document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light'); }, [dark]);

  // The theme is an app preference: it is stored with the app, not with the project, and it
  // only ever affects the editor chrome — the animation has a palette of its own.
  useEffect(() => {
    setLang(appSettings.lang);
    // Keeps screen readers and the browser's own UI in the right language.
    document.documentElement.lang = appSettings.lang;
  }, [appSettings.lang]);
  useEffect(() => { setDark(themeIsDark(appSettings.theme)); }, [appSettings.theme]);
  useEffect(() => { saveAppSettings(appSettings); }, [appSettings]);
  useEffect(() => {
    if (appSettings.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [appSettings.theme]);

  useEffect(() => {
    if (!closureDraft || showPlayback || tutorialOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setClosureDraft(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closureDraft, showPlayback, tutorialOpen]);

  // D deletes, S picks a rectangle, J saves — the map keeps 1 / 2 for its click tool.
  useEffect(() => {
    if (showPlayback || tutorialOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'd') { e.preventDefault(); deleteSelection(); return; }
      if (key === 's') {
        e.preventDefault();
        setRectSelection(null);
        setSelectMode((v) => {
          if (v) showToast(t('Rectangle selection off'));
          else showToast(t('Rectangle selection — drag a box on the map'));
          return !v;
        });
        return;
      }
      if (key === 'j') { e.preventDefault(); quickSave(); return; }
      if (e.key === 'Escape') { setRectSelection(null); setSelectMode(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 1 / 2 switch the map click tool between stations and waypoints.
  useEffect(() => {
    if (showPlayback || tutorialOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== '1' && e.key !== '2') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      setEditMode(e.key === '1' ? 'station' : 'waypoint');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPlayback, tutorialOpen]);

  const showToast = (msg: string) => {
    setToast({ msg, id: Date.now() });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2700);
  };

  // If a tile service stops answering (retired basemap, blocking, offline), switch the editor
  // map to OpenStreetMap instead of leaving an empty background.
  const editorBasemapRef = useRef(editorBasemap);
  editorBasemapRef.current = editorBasemap;
  useEffect(() => onBasemapUnavailable((failed, fallback) => {
    if (editorBasemapRef.current !== failed) return;
    setEditorBasemap(fallback === 'none' ? 'osm' : fallback);
    showToast(t('That basemap is unavailable — switched to OpenStreetMap'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // ---------- Lines ----------
  const addLine: PanelProps['onAddLine'] = (def) => {
    const id = 'CX_' + genId();
    const line: Line = { id, label: def.label, title: def.title, bg: def.bg, fg: def.fg, lineStyle: def.lineStyle, openDate: def.openDate, circular: false, smooth: true, nodes: [] };
    setState((p) => ({ ...p, lines: { ...p.lines, [id]: line } }));
    setActiveLineId(id);
    showToast(t('Line {label} added — click the map to place stations', { label: def.label }));
  };
  const updateLine = (id: string, patch: Partial<Line>) => {
    setState((p) => {
      const l = p.lines[id];
      return l ? { ...p, lines: { ...p.lines, [id]: { ...l, ...patch } } } : p;
    });
  };
  /**
   * Run a line alongside another one: both stations become stops of this line (they read as
   * interchanges), and the stretch between them copies the reference track with a small sideways
   * shift. The stations the reference serves in between stay its own — they are counted once and
   * never become transfers.
   */
  const addAlongSection: PanelProps['onAddAlongSection'] = (lineId, refLineId, fromStationId, toStationId, opts = {}) => {
    const date = editorDate || today();
    setState((p) => {
      const line = p.lines[lineId];
      const ref = p.lines[refLineId];
      if (!line || !ref || lineId === refLineId) return p;
      const existing = line.along ?? [];
      if (existing.some((sec) => sec.refLineId === refLineId
        && ((sec.fromStationId === fromStationId && sec.toStationId === toStationId)
          || (sec.fromStationId === toStationId && sec.toStationId === fromStationId)))) return p;
      const nodes = [...line.nodes];
      const hasStop = (sid: string) => nodes.some((n) => n.type === 'station' && n.id === sid);
      const push = (sid: string) => {
        if (hasStop(sid)) return;
        nodes.push({ type: 'station', id: sid, openDate: date } as StationStop);
      };
      // Keep the reference's own order, so the copied track runs the same way round.
      const refStops = ref.nodes.filter((n): n is StationStop => n.type === 'station').map((n) => n.id);
      const forward = refStops.indexOf(fromStationId) <= refStops.indexOf(toStationId);
      if (forward) { push(fromStationId); push(toStationId); } else { push(toStationId); push(fromStationId); }
      const section = {
        id: 'along_' + genId(),
        refLineId,
        fromStationId,
        toStationId,
        gap: opts.gap,
        side: opts.side,
      };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes, along: [...existing, section] } } };
    });
  };
  const updateAlongSection: PanelProps['onUpdateAlongSection'] = (lineId, sectionId, patch) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line?.along) return p;
      return {
        ...p,
        lines: {
          ...p.lines,
          [lineId]: { ...line, along: line.along.map((sec) => (sec.id === sectionId ? { ...sec, ...patch } : sec)) },
        },
      };
    });
  };
  const removeAlongSection: PanelProps['onRemoveAlongSection'] = (lineId, sectionId) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line?.along) return p;
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, along: line.along.filter((sec) => sec.id !== sectionId) } } };
    });
  };
  const addLineRename = (lineId: string) => {
    const date = editorDate || today();
    setState((p) => {
      const l = p.lines[lineId];
      return l ? { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: sortLineRenames([...(l.renames ?? []), { id: genId(), date, title: '' }]) } } } : p;
    });
  };
  const updateLineRename = (lineId: string, renameId: string, patch: { date?: string; title?: string; label?: string; bg?: string | undefined; fg?: string | undefined }) => {
    setState((p) => {
      const l = p.lines[lineId];
      if (!l?.renames) return p;
      const updated = l.renames.map((r) => (r.id === renameId ? { ...r, ...patch } : r));
      return { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: patch.date !== undefined ? sortLineRenames(updated) : updated } } };
    });
  };
  const deleteLineRename = (lineId: string, renameId: string) => {
    setState((p) => {
      const l = p.lines[lineId];
      return l?.renames ? { ...p, lines: { ...p.lines, [lineId]: { ...l, renames: l.renames.filter((r) => r.id !== renameId) } } } : p;
    });
  };
  const deleteLine = (id: string) => {
    setState((p) => {
      const lines = { ...p.lines };
      delete lines[id];
      // Nothing can run alongside a line that is gone.
      Object.keys(lines).forEach((lid) => {
        const l = lines[lid];
        if (l.along?.some((sec) => sec.refLineId === id)) {
          lines[lid] = { ...l, along: l.along.filter((sec) => sec.refLineId !== id) };
        }
      });
      const used = new Set<string>();
      Object.values(lines).forEach((l) => allLineNodes(l).forEach((n) => { if (n.type === 'station') used.add(n.id); }));
      const stations: Record<string, Station> = {};
      Object.values(p.stations).forEach((s) => { if (used.has(s.id)) stations[s.id] = s; });
      const transfers: Record<string, Transfer> = {};
      Object.values(p.transfers ?? {}).forEach((t) => { if (stations[t.a] && stations[t.b]) transfers[t.id] = t; });
      const closures: Record<string, NetworkClosure> = {};
      Object.values(p.closures ?? {}).forEach((cl) => {
        const stationIds = cl.stationIds.filter((sid) => Boolean(stations[sid]));
        const segments = cl.segments.filter((s) => s.lineId !== id && stations[s.fromStationId] && stations[s.toStationId]);
        if (stationIds.length || segments.length) closures[cl.id] = { ...cl, stationIds, segments };
      });
      // A rolling-stock card only lists lines that still exist.
      const vehicles: Record<string, Vehicle> = {};
      Object.values(p.vehicles ?? {}).forEach((v) => {
        const lineIds = v.lineIds.filter((lid) => Boolean(lines[lid]));
        vehicles[v.id] = lineIds.length === v.lineIds.length ? v : { ...v, lineIds };
      });
      return { stations, lines, transfers, closures, notes: p.notes ?? {}, vehicles, captions: p.captions ?? {} };
    });
    if (activeLineId === id) setActiveLineId(null);
    setSelectedWaypointId(null);
    showToast(t('Line deleted'));
  };

  /**
   * Insert a newly placed station or waypoint onto `line` cleanly:
   * - If the user clicks past a permanently closed tail/head at `editorT` (without having clicked
   *   "Continue" first), auto-retire that closed end into `line.retiredBranches` so the new route
   *   extends cleanly from the last open station.
   * - Inherit `branchFrom` when extending a continued branch so historical eras stay untouched.
   * - If inserting `dir === 'before'` right in front of a `breakFrom` cut, slide `breakFrom` onto
   *   the new leading node so the cut always stays between the old and new branches.
   */
  const placeNodeOnActiveLine = (
    p: AppState,
    lineId: string,
    insertAfter: number,
    cont: typeof continuation,
    makeNode: (branchFrom: string | null) => LineNode,
    newStation?: (openDate: string | null) => Station,
  ): { next: AppState; nextCont: typeof continuation; effectiveDate: string | null } | null => {
    let line = p.lines[lineId];
    if (!line) return null;
    let closures = p.closures ?? {};
    let activeCont = cont;
    let after = insertAfter;

    // Auto-retire a permanently closed tail/head when clicking past the last open station!
    if (!activeCont) {
      const closedEnds = findPermanentClosedEndsAt(line, p, editorT);
      const hit = closedEnds.tail && after >= closedEnds.tail.anchorIdx
        ? closedEnds.tail
        : closedEnds.head && after < closedEnds.head.anchorIdx
          ? closedEnds.head
          : null;
      if (hit) {
        const res = retireClosedBranch(p, line.id, hit.closureId, hit.anchorId, hit.seg);
        if (res) {
          line = res.line;
          closures = { ...closures, [res.closure.id]: res.closure };
          activeCont = { lineId: line.id, afterStationId: res.anchorId, originStationId: hit.anchorId, from: res.cutFrom, dir: res.dir };
        }
      }
    }

    if (activeCont) {
      const i = continuationInsertIndex(line, activeCont);
      if (i !== null) after = i;
    }

    // Inherit `branchFrom` from continuation, adjacent branch nodes, or a retired branch anchored right here.
    let branchFrom: string | null = activeCont?.from ?? null;
    const prevNode = after >= 0 ? line.nodes[after] : undefined;
    const nextNode = line.nodes[after + 1];
    if (!branchFrom) {
      const inherited = [prevNode?.branchFrom, nextNode?.branchFrom].filter((d): d is string => Boolean(d)).sort();
      if (inherited.length) branchFrom = inherited[inherited.length - 1];
    }
    if (!branchFrom && line.retiredBranches?.length) {
      for (const rb of line.retiredBranches) {
        if (rb.farId) continue;
        const cl = closures[rb.closureId];
        if (!cl?.closeDate) continue;
        if (rb.side === 'tail' && prevNode?.type === 'station' && prevNode.id === rb.anchorId) {
          if (!branchFrom || cl.closeDate > branchFrom) branchFrom = cl.closeDate;
        }
        if (rb.side === 'head' && nextNode?.type === 'station' && nextNode.id === rb.anchorId) {
          if (!branchFrom || cl.closeDate > branchFrom) branchFrom = cl.closeDate;
        }
      }
    }

    let effectiveDate = editorDate || null;
    if (branchFrom && (!effectiveDate || effectiveDate < branchFrom)) effectiveDate = branchFrom;

    let node = makeNode(branchFrom);
    let nodes = line.nodes;

    // When extending `dir === 'before'` in front of a `breakFrom` cut, slide `breakFrom` onto the new node
    // so the cut stays strictly on the far side of the new branch!
    if (activeCont?.dir === 'before') {
      const anchorIdx = nodes.findIndex((n) => n.id === activeCont!.afterStationId);
      const anchor = anchorIdx >= 0 ? nodes[anchorIdx] : undefined;
      if (anchor?.breakFrom) {
        const cutDate = anchor.breakFrom;
        node = { ...node, breakFrom: cutDate };
        nodes = nodes.map((n, idx) => (idx === anchorIdx ? { ...n, breakFrom: null } : n));
        const updatedClosures: Record<string, NetworkClosure> = { ...closures };
        Object.values(updatedClosures).forEach((cl) => {
          if (!cl.continuations?.some((c) => c.lineId === line.id && c.cutId === anchor.id)) return;
          updatedClosures[cl.id] = {
            ...cl,
            continuations: cl.continuations.map((c) => (c.lineId === line.id && c.cutId === anchor.id ? { ...c, cutId: node.id } : c)),
          };
        });
        closures = updatedClosures;
      }
    }

    const nextNodes = insertNode(nodes, node, after);
    const nextLine: Line = { ...line, nodes: nextNodes };
    const nextStations = newStation ? { ...p.stations, [node.id]: newStation(effectiveDate) } : p.stations;
    const next: AppState = { ...p, stations: nextStations, lines: { ...p.lines, [line.id]: nextLine }, closures };
    const nextCont = activeCont ? { ...activeCont, afterStationId: node.id } : null;
    return { next, nextCont, effectiveDate };
  };

  // ---------- Stations ----------
  const addStation = (latlng: LatLng, insertAfter: number) => {
    if (!activeLineId) return;
    const sid = genId();
    const cont = continuation && continuation.lineId === activeLineId ? continuation : null;
    const placed = placeNodeOnActiveLine(
      state,
      activeLineId,
      insertAfter,
      cont,
      (branchFrom) => ({ type: 'station', id: sid, ...(branchFrom ? { branchFrom } : {}) }),
      (openDate) => ({ id: sid, name: nextName('Station', state.stations), latlng: wrapLatLng(latlng), openDate }),
    );
    if (!placed) return;
    setState(placed.next);
    if (placed.nextCont) setContinuation(placed.nextCont);
    setSelectedWaypointId(null);
    setSelectedStationId(sid);
    if (autoStepMonths > 0 && editorDate) setEditorDate(stepIsoDate(editorDate, autoStepMonths));
    showToast(t('Station added · opens {date}', { date: placed.effectiveDate || t('(no date)') }));
  };
  const addStationToActiveLine = (sid: string) => {
    if (!activeLineId) return;
    const interchangeDate = editorDate || null;
    setState((p) => {
      const line = p.lines[activeLineId];
      const st = p.stations[sid];
      if (!line || !st || line.nodes.some((n) => n.type === 'station' && n.id === sid)) return p;
      const idx = mapRef.current ? findInsertion(mapRef.current, p, line, st.latlng, editorT) : line.nodes.length - 1;
      // Building an interchange: the station is already served by another line, so the
      // transfer opening row starts on the current Event date (still editable afterwards).
      const alreadyServed = Object.values(p.lines).some(
        (l) => l.id !== line.id && l.nodes.some((n) => n.type === 'station' && n.id === sid),
      );
      const stations = alreadyServed && interchangeDate && !st.transferDate
        ? { ...p.stations, [sid]: { ...st, transferDate: interchangeDate } }
        : p.stations;
      // The stop's "serves this station from" row also starts on the Event date of the build.
      const stop: LineNode = { type: 'station', id: sid, ...(alreadyServed && interchangeDate ? { openDate: interchangeDate } : {}) };
      return { ...p, stations, lines: { ...p.lines, [line.id]: { ...line, nodes: insertNode(line.nodes, stop, idx) } } };
    });
    setSelectedWaypointId(null);
    setSelectedStationId(sid);
    showToast(t('Interchange added · transfer opens {date}', { date: interchangeDate || t('automatically') }));
  };
  /** New pedestrian passage between two different stations; opening date = current Event date. */
  const addTransfer = (a: string, b: string, openingDate: string | null = editorDate || null) => {
    if (!a || !b || a === b || !state.stations[a] || !state.stations[b]) return;
    const exists = Object.values(state.transfers ?? {}).some(
      (t) => (t.a === a && t.b === b) || (t.a === b && t.b === a),
    );
    if (exists) {
      showToast(t('These stations are already connected by a transfer'));
      return;
    }
    const id = genId();
    setState((p) => (
      p.stations[a] && p.stations[b]
        ? { ...p, transfers: { ...(p.transfers ?? {}), [id]: { id, a, b, openDate: openingDate || null } } }
        : p
    ));
    showToast(t('Transfer to {name} added · opens {date}', { name: state.stations[b].name, date: openingDate || t('automatically') }));
  };
  const deleteTransfer = (id: string) => {
    setState((p) => {
      const transfers = { ...(p.transfers ?? {}) };
      delete transfers[id];
      return { ...p, transfers };
    });
    showToast(t('Transfer removed'));
  };
  const updateStation = (id: string, patch: Partial<Station>) => {
    setState((p) => {
      const st = p.stations[id];
      return st ? { ...p, stations: { ...p.stations, [id]: { ...st, ...patch } } } : p;
    });
  };
  /** Station drag: with move recording on, a dated drop adds/updates a location keyframe. */
  const dragStation = (id: string, latlng: LatLng, commit: boolean, origin?: LatLng) => {
    const clean = wrapLatLng(latlng);
    const date = editorDate || null;
    setState((p) => {
      const st = p.stations[id];
      if (!st) return p;
      const next = commit && recordMoves ? recordStationPosition(st, clean, date, origin) : { ...st, latlng: clean };
      return { ...p, stations: { ...p.stations, [id]: next } };
    });
    if (commit) {
      showToast(!recordMoves ? t('Station moved in the editor. Location history unchanged.')
        : date ? t('Station position saved for {date}', { date }) : t('Latest station position updated'));
    }
  };
  const updateStationMoveDate = (stationId: string, moveId: string, date: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.moves) return p;
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, moves: sortStationMoves(st.moves.map((m) => (m.id === moveId ? { ...m, date } : m))) } } };
    });
  };
  const deleteStationMove = (stationId: string, moveId: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.moves) return p;
      const remaining = validStationMoves({ ...st, moves: st.moves.filter((m) => m.id !== moveId) });
      if (remaining.length <= 1) {
        return { ...p, stations: { ...p.stations, [stationId]: { ...st, latlng: remaining[0]?.latlng ?? st.latlng, moves: undefined } } };
      }
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, latlng: remaining[remaining.length - 1].latlng, moves: st.moves.filter((m) => m.id !== moveId) } } };
    });
    showToast(t('Relocation removed'));
  };
  const addStationRename = (stationId: string) => {
    const date = editorDate || today();
    setState((p) => {
      const st = p.stations[stationId];
      return st ? { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: sortStationRenames([...(st.renames ?? []), { id: genId(), date, name: '' }]) } } } : p;
    });
  };
  const updateStationRename = (stationId: string, renameId: string, patch: { date?: string; name?: string }) => {
    setState((p) => {
      const st = p.stations[stationId];
      if (!st?.renames) return p;
      const updated = st.renames.map((r) => (r.id === renameId ? { ...r, ...patch } : r));
      return { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: patch.date !== undefined ? sortStationRenames(updated) : updated } } };
    });
  };
  const deleteStationRename = (stationId: string, renameId: string) => {
    setState((p) => {
      const st = p.stations[stationId];
      return st?.renames ? { ...p, stations: { ...p.stations, [stationId]: { ...st, renames: st.renames.filter((r) => r.id !== renameId) } } } : p;
    });
  };
  const updateStopDate = (lineId: string, stationId: string, openDate: string | null) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const patch = (n: LineNode): LineNode => (n.type === 'station' && n.id === stationId ? { ...n, openDate } : n);
      const nodes = line.nodes.map(patch);
      const retiredBranches = line.retiredBranches?.map((rb) => ({ ...rb, nodes: rb.nodes.map(patch) }));
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes, ...(retiredBranches ? { retiredBranches } : {}) } } };
    });
  };
  const updateTransferDate = (id: string, openDate: string | null) => {
    setState((p) => {
      const transfer = p.transfers?.[id];
      return transfer ? { ...p, transfers: { ...p.transfers, [id]: { ...transfer, openDate } } } : p;
    });
  };
  const updateTransferClosure = (id: string, patch: { closeDate?: string | null; reopenDate?: string | null }) => {
    setState((p) => {
      const transfer = p.transfers?.[id];
      return transfer ? { ...p, transfers: { ...p.transfers, [id]: { ...transfer, ...patch } } } : p;
    });
  };
  const deleteStation = (id: string) => {
    if (continuation && (continuation.afterStationId === id || continuation.originStationId === id)) {
      const l = state.lines[continuation.lineId];
      const idx = l ? l.nodes.findIndex((n) => n.id === id) : -1;
      const fallback = l && idx >= 0
        ? (continuation.dir === 'after' ? l.nodes[idx - 1]?.id : l.nodes[idx + 1]?.id) ?? null
        : null;
      if (continuation.originStationId === id || !fallback) setContinuation(null);
      else setContinuation({ ...continuation, afterStationId: fallback });
    }
    setState((p) => {
      const stations = { ...p.stations };
      delete stations[id];
      const lines: Record<string, Line> = {};
      Object.values(p.lines).forEach((l) => {
        const retiredBranches = l.retiredBranches
          ?.filter((rb) => rb.anchorId !== id && rb.farId !== id)
          .map((rb) => ({ ...rb, nodes: rb.nodes.filter((n) => !(n.type === 'station' && n.id === id)) }))
          .filter((rb) => rb.nodes.length > 0 || Boolean(rb.farId));
        lines[l.id] = {
          ...l,
          nodes: l.nodes.filter((n) => !(n.type === 'station' && n.id === id)),
          retiredBranches: retiredBranches?.length ? retiredBranches : undefined,
          sectionClosures: l.sectionClosures?.filter((s) => s.fromStationId !== id && s.toStationId !== id),
          along: l.along?.filter((sec) => sec.fromStationId !== id && sec.toStationId !== id),
        };
      });
      const transfers: Record<string, Transfer> = {};
      Object.values(p.transfers ?? {}).forEach((t) => { if (t.a !== id && t.b !== id) transfers[t.id] = t; });
      const closures: Record<string, NetworkClosure> = {};
      Object.values(p.closures ?? {}).forEach((cl) => {
        const stationIds = cl.stationIds.filter((sid) => sid !== id);
        const segments = cl.segments.filter((s) => s.fromStationId !== id && s.toStationId !== id);
        if (stationIds.length || segments.length) closures[cl.id] = { ...cl, stationIds, segments };
      });
      return { stations, lines, transfers, closures, notes: p.notes ?? {}, vehicles: p.vehicles ?? {}, captions: p.captions ?? {} };
    });
    if (selectedStationId === id) setSelectedStationId(null);
    showToast(t('Station deleted'));
  };
  /** `D`: the picked rectangle first, otherwise whatever single station or waypoint is selected. */
  const deleteSelection = () => {
    const picked = rectSelection;
    if (picked && (picked.stations.length || picked.waypoints.length)) {
      setRectSelection(null);
      picked.waypoints.forEach((w) => deleteWaypoint(w.lineId, w.id));
      picked.stations.forEach((id) => deleteStation(id));
      const n = picked.stations.length + picked.waypoints.length;
      showToast(t('Deleted {n} object(s)', { n }));
      return;
    }
    if (selectedStationId) { deleteStation(selectedStationId); return; }
    if (selectedWaypointId) {
      const owner = Object.values(state.lines).find((l) => l.nodes.some((n) => n.id === selectedWaypointId));
      if (owner) deleteWaypoint(owner.id, selectedWaypointId);
    }
  };
  const focusStation = (id: string) => {
    setSelectedWaypointId(null);
    setSelectedStationId(id);
    const st = state.stations[id];
    if (st && mapRef.current) mapRef.current.flyTo(st.latlng, Math.max(mapRef.current.getZoom(), 13), { duration: 0.7 });
  };

  // ---------- Waypoints ----------
  const addWaypoint = (latlng: LatLng, insertAfter: number) => {
    if (!activeLineId) return;
    const wpId = genId();
    const clean = wrapLatLng(latlng);
    const cont = continuation && continuation.lineId === activeLineId ? continuation : null;
    const placed = placeNodeOnActiveLine(
      state,
      activeLineId,
      insertAfter,
      cont,
      (branchFrom) => {
        let date = editorDate || null;
        if (branchFrom && (!date || date < branchFrom)) date = branchFrom;
        return { type: 'waypoint', id: wpId, latlng: clean, events: [{ date, latlng: clean }], ...(branchFrom ? { branchFrom } : {}) };
      },
    );
    if (!placed) return;
    setState(placed.next);
    if (placed.nextCont) setContinuation(placed.nextCont);
    setSelectedStationId(null);
    setSelectedWaypointId(wpId);
    showToast(recordMoves ? 'Waypoint added. Set an event date to record a route shift.' : 'Waypoint added. Move recording is off.');
  };
  const moveWaypoint = (lineId: string, wpId: string, latlng: LatLng, commit: boolean) => {
    const clean = wrapLatLng(latlng);
    const date = editorDate || null;
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint') return p;
      const nodes = [...line.nodes];
      const appears = parseDate(wp.events?.[0]?.date ?? null);
      const when = parseDate(date);
      if (commit && recordMoves && appears !== null && when !== null && when < appears) {
        // Not on the map yet at this Timeline date: moving it must not create an earlier keyframe
        // (that would make the waypoint show up before it was built).
        const events = [{ ...wp.events[0], latlng: clean }, ...wp.events.slice(1)];
        nodes[idx] = { ...wp, latlng: events.length === 1 ? clean : wp.latlng, events };
      } else {
        nodes[idx] = commit && recordMoves ? recordWaypointPosition(wp, clean, date) : { ...wp, latlng: clean };
      }
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
    if (commit) {
      const wpNow = state.lines[lineId]?.nodes.find((n) => n.id === wpId);
      const before = wpNow?.type === 'waypoint' && date && parseDate(wpNow.events?.[0]?.date ?? null) !== null && (parseDate(date) ?? 0) < (parseDate(wpNow.events[0].date) ?? 0);
      showToast(before ? t('Waypoint is not built yet on this date — its starting position was updated')
        : !recordMoves ? t('Waypoint moved in the editor. History unchanged.')
        : date ? t('Waypoint position saved for {date}', { date }) : t('Latest waypoint position updated'));
    }
  };
  const updateWaypointEventDate = (lineId: string, wpId: string, evIdx: number, date: string | null) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint' || !wp.events[evIdx]) return p;
      const nodes = [...line.nodes];
      nodes[idx] = { ...wp, events: sortWPEvents(wp.events.map((ev, i) => (i === evIdx ? { ...ev, date } : ev))) };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const deleteWaypointEvent = (lineId: string, wpId: string, evIdx: number) => {
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const idx = line.nodes.findIndex((n) => n.type === 'waypoint' && n.id === wpId);
      const wp = line.nodes[idx];
      if (idx < 0 || wp.type !== 'waypoint' || wp.events.length <= 1 || !wp.events[evIdx]) return p;
      const filtered = wp.events.filter((_, i) => i !== evIdx);
      const matches = (ev: WPEvent) => ev.latlng[0] === wp.latlng[0] && ev.latlng[1] === wp.latlng[1];
      const removedCurrent = matches(wp.events[evIdx]) && !filtered.some(matches);
      const nodes = [...line.nodes];
      nodes[idx] = { ...wp, latlng: removedCurrent ? filtered[filtered.length - 1].latlng : wp.latlng, events: filtered };
      return { ...p, lines: { ...p.lines, [lineId]: { ...line, nodes } } };
    });
  };
  const deleteWaypoint = (lineId: string, wpId: string) => {
    if (continuation && continuation.lineId === lineId && continuation.afterStationId === wpId) {
      const l = state.lines[lineId];
      const idx = l ? l.nodes.findIndex((n) => n.id === wpId) : -1;
      const fallback = l && idx >= 0
        ? (continuation.dir === 'after' ? l.nodes[idx - 1]?.id : l.nodes[idx + 1]?.id) ?? continuation.originStationId
        : continuation.originStationId;
      setContinuation(fallback ? { ...continuation, afterStationId: fallback } : null);
    }
    setState((p) => {
      const line = p.lines[lineId];
      if (!line) return p;
      const retiredBranches = line.retiredBranches
        ?.map((rb) => ({ ...rb, nodes: rb.nodes.filter((n) => !(n.type === 'waypoint' && n.id === wpId)) }))
        .filter((rb) => rb.nodes.length > 0 || Boolean(rb.farId));
      return {
        ...p,
        lines: {
          ...p.lines,
          [lineId]: {
            ...line,
            nodes: line.nodes.filter((n) => !(n.type === 'waypoint' && n.id === wpId)),
            retiredBranches: retiredBranches?.length ? retiredBranches : undefined,
          },
        },
      };
    });
    if (selectedWaypointId === wpId) setSelectedWaypointId(null);
    showToast(t('Waypoint deleted'));
  };

  // ---------- Interactive closures ----------
  const expandSegmentsForState = (segments: ClosureSegment[], st: AppState): ClosureSegment[] => {
    const seen = new Set<string>();
    const out: ClosureSegment[] = [];
    segments.forEach((seg) => {
      const line = st.lines[seg.lineId];
      if (!line) return;
      // open ends (start/end of line, retired track) are already elementary
      const parts = isOpenEndId(seg.fromStationId) || isOpenEndId(seg.toStationId) ? [seg] : expandSectionToElementarySegments(line, seg, st);
      parts.forEach((el) => {
        const k = segmentKey(el.lineId, el.fromStationId, el.toStationId);
        if (!seen.has(k)) { seen.add(k); out.push(el); }
      });
    });
    return out;
  };
  const startClosurePick = () => {
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft({ closeDate: editorDate || today(), reopenDate: null, disappearAfterMonths: null, disappearDate: null, stationIds: [], segments: [] });
    showToast(t('Click track sections and stations on the map to select them for closure'));
  };
  const editClosure = (cl: NetworkClosure) => {
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft({
      id: cl.id, title: cl.title ?? '', closeDate: cl.closeDate, reopenDate: cl.reopenDate ?? null,
      disappearAfterMonths: cl.reopenDate ? null : normalizeDisappearDelay(cl.disappearAfterMonths),
      disappearDate: cl.reopenDate ? null : dateOrNull(cl.disappearDate),
      stationIds: cl.stationIds.filter((id) => Boolean(state.stations[id])), segments: expandSegmentsForState(cl.segments, state),
    });
  };
  const toggleClosureStation = (stationId: string) => {
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.stationIds.includes(stationId);
      return { ...prev, stationIds: exists ? prev.stationIds.filter((id) => id !== stationId) : [...prev.stationIds, stationId] };
    });
  };
  const toggleClosureSegment = (segment: ClosureSegment) => {
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const line = state.lines[segment.lineId];
      const circular = Boolean(line?.circular && line.nodes.filter((n) => n.type === 'station').length >= 3);
      const exists = prev.segments.some((s) => sameClosureSegment(s, segment, circular));
      return { ...prev, segments: exists ? prev.segments.filter((s) => !sameClosureSegment(s, segment, circular)) : [...prev.segments, segment] };
    });
  };
  const selectEntireLineClosure = (lineId: string) => {
    const line = state.lines[lineId];
    if (!line) return;
    const ids = line.nodes.filter((n): n is Extract<LineNode, { type: 'station' }> => n.type === 'station' && Boolean(state.stations[n.id])).map((n) => n.id);
    const segs = lineElementarySegments(line, state).map((s) => ({ lineId: s.lineId, fromStationId: s.fromStationId, toStationId: s.toStationId }));
    setClosureDraft((prev) => {
      if (!prev) return prev;
      const stationIds = Array.from(new Set([...prev.stationIds, ...ids]));
      const seen = new Set(prev.segments.map((s) => segmentKey(s.lineId, s.fromStationId, s.toStationId)));
      const segments = [...prev.segments];
      segs.forEach((s) => { const k = segmentKey(s.lineId, s.fromStationId, s.toStationId); if (!seen.has(k)) { seen.add(k); segments.push(s); } });
      return { ...prev, stationIds, segments };
    });
  };
  const saveClosureDraft = () => {
    if (!closureDraft) return;
    if (!readClosurePeriod(closureDraft)) { showToast(t('Enter a valid closing/reopening date range')); return; }
    if (!closureDraft.stationIds.length && !closureDraft.segments.length) { showToast(t('Select at least one station or track section on the map')); return; }
    const id = closureDraft.id ?? genId();
    const reopen = closureDraft.reopenDate || null;
    const prevCl = closureDraft.id ? state.closures?.[closureDraft.id] : undefined;
    const next: NetworkClosure = {
      id, title: closureDraft.title?.trim() || undefined, closeDate: closureDraft.closeDate, reopenDate: reopen,
      disappearAfterMonths: reopen ? null : normalizeDisappearDelay(closureDraft.disappearAfterMonths),
      disappearDate: reopen ? null : dateOrNull(closureDraft.disappearDate),
      stationIds: closureDraft.stationIds, segments: closureDraft.segments,
      continuations: prevCl?.continuations,
    };
    setState((p) => {
      let lines = p.lines;
      // If an existing closure's closeDate was edited, keep branchFrom / breakFrom on affected lines in sync.
      if (prevCl && prevCl.closeDate !== next.closeDate) {
        const affected = new Set(next.segments.map((s) => s.lineId));
        lines = { ...p.lines };
        affected.forEach((lid) => {
          const l = lines[lid];
          if (!l) return;
          lines[lid] = {
            ...l,
            nodes: l.nodes.map((n) => ({
              ...n,
              ...(n.branchFrom === prevCl.closeDate ? { branchFrom: next.closeDate } : {}),
              ...(n.breakFrom === prevCl.closeDate ? { breakFrom: next.closeDate } : {}),
            })),
          };
        });
      }
      return { ...p, lines, closures: { ...(p.closures ?? {}), [id]: next } };
    });
    setClosureDraft(null);
    showToast(t('Closure saved'));
  };
  /**
   * Continue a line past a permanently closed section from `fromStationId` (the last open station).
   * Moves the permanently closed end into `line.retiredBranches` so `line.nodes` stays clean and
   * new stations/waypoints chain cleanly from `fromStationId` with zero spline or growth corruption.
   */
  const continueLine = (seg: ClosureSegment, fromStationId: string) => {
    const line = state.lines[seg.lineId];
    if (!line) return;
    const closure = Object.values(state.closures ?? {}).find((cl) => !cl.reopenDate && cl.segments.some((s) => sameClosureSegment(s, seg, Boolean(line.circular))));
    if (!closure) return;
    const res = retireClosedBranch(state, seg.lineId, closure.id, fromStationId, seg);
    if (!res) return;
    setState((p) => ({
      ...p,
      lines: { ...p.lines, [res.line.id]: res.line },
      closures: { ...(p.closures ?? {}), [res.closure.id]: res.closure },
    }));
    setActiveLineId(seg.lineId);
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setContinuation({ lineId: seg.lineId, afterStationId: res.anchorId, originStationId: fromStationId, from: res.cutFrom, dir: res.dir });
    if (editorDate < res.cutFrom) setEditorDate(res.cutFrom);
    showToast(t('Line continues from {name} — click the map to add stations or waypoints', { name: state.stations[fromStationId]?.name ?? t('station') }));
  };
  /** Start building / extending `lineId` directly from a selected station. */
  const buildFromStation = (lineId: string, stationId: string, dir: 'after' | 'before' = 'after') => {
    const line = state.lines[lineId];
    if (!line) return;
    const perm = permanentClosuresForStation(state, lineId, stationId);
    if (perm.length) {
      continueLine(perm[0].seg, stationId);
      return;
    }
    const idx = line.nodes.findIndex((n) => n.type === 'station' && n.id === stationId);
    if (idx < 0) return;
    // If building from the first/last station and waypoints already trail beyond it, attach to the very tip!
    const stIndices = line.nodes.flatMap((n, i) => (n.type === 'station' && state.stations[n.id] ? [i] : []));
    let anchorId = stationId;
    if (dir === 'after' && idx === stIndices[stIndices.length - 1] && line.nodes.length - 1 > idx) {
      anchorId = line.nodes[line.nodes.length - 1].id;
    } else if (dir === 'before' && idx === stIndices[0] && idx > 0) {
      anchorId = line.nodes[0].id;
    }
    setActiveLineId(lineId);
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setContinuation({ lineId, afterStationId: anchorId, originStationId: stationId, from: null, dir });
    showToast(t('Building Line {label} from {name} — click the map', { label: line.label, name: state.stations[stationId]?.name ?? t('station') }));
  };
  const stopContinuation = () => setContinuation(null);

  const deleteClosure = (id: string) => {
    setState((p) => {
      const closures = { ...(p.closures ?? {}) };
      const removed = closures[id];
      delete closures[id];
      const cuts = new Set((removed?.continuations ?? []).map((c) => c.cutId));
      const lines: Record<string, Line> = {};
      Object.values(p.lines).forEach((l) => {
        const toRestore = (l.retiredBranches ?? []).filter((rb) => rb.closureId === id);
        const keepBranches = (l.retiredBranches ?? []).filter((rb) => rb.closureId !== id);
        let nodes = l.nodes.map((n) => {
          if (n.type === 'waypoint' && n.retiredBy === id) return { ...n, retiredBy: undefined };
          if (cuts.has(n.id) && n.breakFrom) return { ...n, breakFrom: null };
          return n;
        });
        // Restore any RetiredBranch nodes back into line.nodes so deleting a closure never loses stations/waypoints.
        for (const rb of toRestore) {
          const ai = nodes.findIndex((n) => n.type === 'station' && n.id === rb.anchorId);
          if (rb.farId) {
            const fi = nodes.findIndex((n) => n.type === 'station' && n.id === rb.farId);
            if (ai >= 0 && fi >= 0) {
              const at = Math.min(ai, fi) + 1;
              const ordered = ai < fi ? rb.nodes : [...rb.nodes].reverse();
              nodes = [...nodes.slice(0, at), ...ordered, ...nodes.slice(at)];
            }
          } else if (rb.side === 'tail') {
            const at = ai >= 0 ? ai + 1 : nodes.length;
            nodes = [...nodes.slice(0, at), ...rb.nodes, ...nodes.slice(at)];
          } else {
            const at = ai >= 0 ? ai : 0;
            nodes = [...nodes.slice(0, at), ...[...rb.nodes].reverse(), ...nodes.slice(at)];
          }
        }
        lines[l.id] = {
          ...l,
          nodes,
          retiredBranches: keepBranches.length ? keepBranches : undefined,
        };
      });
      return { ...p, lines, closures };
    });
    if (closureDraft?.id === id) setClosureDraft(null);
    showToast(t('Closure removed'));
  };

  // ---------- Notes ("Примечание") ----------
  const addNote = () => {
    const id = genId();
    const date = editorDate || today();
    setState((p) => ({ ...p, notes: { ...(p.notes ?? {}), [id]: { id, date, text: '' } } }));
    showToast(t('Note added — type its text'));
  };
  const updateNote = (id: string, patch: { date?: string; text?: string }) => {
    setState((p) => {
      const note = p.notes?.[id];
      return note ? { ...p, notes: { ...(p.notes ?? {}), [id]: { ...note, ...patch } } } : p;
    });
  };
  const deleteNote = (id: string) => {
    setState((p) => {
      const notes = { ...(p.notes ?? {}) };
      delete notes[id];
      return { ...p, notes };
    });
    showToast(t('Note removed'));
  };
  /** A new card of the working rolling stock, dated on the editor's timeline. */
  const addVehicle = () => {
    const id = genId();
    const date = editorDate || today();
    const lineIds = activeLineId && state.lines[activeLineId] ? [activeLineId] : [];
    setState((p) => ({ ...p, vehicles: { ...(p.vehicles ?? {}), [id]: { id, name: '', date, from: date, lineIds } } }));
    showToast(t('Rolling stock added — pick a photo and a model name'));
  };
  const updateVehicle = (id: string, patch: Partial<Vehicle>) => {
    setState((p) => {
      const vehicle = p.vehicles?.[id];
      if (!vehicle) return p;
      const next: Vehicle = { ...vehicle, ...patch };
      // An empty photo/detail/style is a removal, not an empty string in the file.
      if (!next.photo) delete next.photo;
      if (!next.detail?.trim()) delete next.detail;
      // Empty dates mean "not known", not an empty string in the file.
      if (!next.from) delete next.from;
      if (!next.to) delete next.to;
      // The card lands on the day its model entered service until it is placed on another day.
      const follow = followedCardDate(vehicle, patch);
      if (follow) next.date = follow;
      if (next.style && !Object.keys(next.style).length) delete next.style;
      return { ...p, vehicles: { ...(p.vehicles ?? {}), [id]: next } };
    });
  };
  const deleteVehicle = (id: string) => {
    setState((p) => {
      const vehicles = { ...(p.vehicles ?? {}) };
      delete vehicles[id];
      return { ...p, vehicles };
    });
    showToast(t('Rolling stock removed'));
  };
  const updateEventCaption = (date: string, text: string) => {
    if (!date) return;
    setState((p) => {
      const captions = { ...(p.captions ?? {}) };
      if (text) captions[date] = text;
      else delete captions[date];
      return { ...p, captions };
    });
  };

  // ---------- Auto dates & Demo ----------
  const autoAssignDates = () => {
    setState((p) => {
      const stations = { ...p.stations };
      let cursor = '1960-01-01';
      const assigned = new Set<string>();
      Object.values(p.lines).forEach((line) => allLineNodes(line).forEach((n) => {
        if (n.type !== 'station') return;
        const st = stations[n.id];
        if (!st || assigned.has(st.id)) return;
        assigned.add(st.id);
        if (!st.openDate) { stations[st.id] = { ...st, openDate: cursor }; cursor = stepIsoDate(cursor, 6); }
      }));
      Object.values(stations).forEach((st) => {
        if (!st.openDate) { stations[st.id] = { ...st, openDate: cursor }; cursor = stepIsoDate(cursor, 6); }
      });
      return { ...p, stations };
    });
    showToast(t('Sequential opening dates assigned!'));
  };
  const loadDemo = () => {
    const demo = buildDemoState();
    setState(demo);
    setActiveLineId('L1');
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft(null);
    setEditorDate('1962-01-01');
    if (mapRef.current) {
      const pts = Object.values(demo.stations).map((s) => s.latlng);
      mapRef.current.fitBounds([[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]], { padding: [50, 50], maxZoom: 13 });
    }
    showToast(t('Demo Metro loaded — click "🎬 Animate" to watch!'));
  };

  // ---------- Search / Save / Load ----------
  const searchCity = async (q: string) => {
    const query = q.trim();
    if (!query || !mapRef.current) return;
    try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1`);
      const data = await r.json();
      const f = data.features?.[0];
      const coords = f?.geometry?.coordinates;
      if (f && coords?.length >= 2) {
        mapRef.current.flyTo([coords[1], coords[0]], 12, { duration: 1.2 });
        showToast('→ ' + (f.properties?.name || query));
      } else showToast(t('Not found'));
    } catch { showToast(t('Search failed')); }
  };

  /** Everything a project file holds: the map, the animation settings and the view state. */
  const projectPayload = () => ({
    version: 34,
    savedAt: new Date().toISOString(),
    stations: state.stations, lines: state.lines, transfers: state.transfers ?? {}, closures: state.closures ?? {},
    notes: state.notes ?? {}, vehicles: state.vehicles ?? {}, captions: state.captions ?? {},
    playerSettings: settings,
    settings: { dark, tilesKey: settings.design.basemap, editorDate, recordMoves },
  });

  /** Save the project as a `.metromap` file: photos and music travel as raw bytes, not base64. */
  const saveToFile = () => {
    const bytes = packMetromap(projectPayload());
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/x-metromap' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = metromapFileName();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(t('Saved'));
  };

  const loadFromFile = () => fileRef.current?.click();

  /** Load a project (file contents or a scene from this browser) into the editor. */
  const applyProjectData = (raw: unknown, name = 'project'): boolean => {
      try {
        const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!data || typeof data !== 'object' || (!data.lines && !data.lineMeta && !data.stations)) throw new Error('Not a subway map file');

        // 1. Stations
        const stations: Record<string, Station> = {};
        const stList: Record<string, unknown>[] = Array.isArray(data.stations) ? data.stations : Object.values((data.stations ?? {}) as Record<string, Record<string, unknown>>);
        stList.forEach((s) => {
          if (!s || typeof s.id !== 'string') return;
          const ll = s.latlng;
          if (!Array.isArray(ll) || ll.length < 2) return;
          const lat = Number(ll[0]);
          const lng = Number(ll[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
          const renames = sortStationRenames(
            ((Array.isArray(s.renames) ? s.renames : []) as (Record<string, unknown> | null)[]).flatMap((r) =>
              r && typeof r.date === 'string' && typeof r.name === 'string' ? [{ id: typeof r.id === 'string' && r.id ? r.id : genId(), date: r.date, name: r.name }] : []),
          );
          const byDate = new Map<number, StationMove>();
          let origin: StationMove | null = null;
          ((Array.isArray(s.moves) ? s.moves : []) as (Record<string, unknown> | null)[]).forEach((m) => {
            if (!m || !Array.isArray(m.latlng) || m.latlng.length < 2) return;
            const mlat = Number(m.latlng[0]);
            const mlng = Number(m.latlng[1]);
            if (!Number.isFinite(mlat) || !Number.isFinite(mlng)) return;
            const id = typeof m.id === 'string' && m.id ? m.id : genId();
            const pos = wrapLatLng([mlat, mlng]);
            if (m.date === null) { if (!origin) origin = { id, date: null, latlng: pos }; return; }
            if (typeof m.date !== 'string') return;
            const mts = parseDate(m.date);
            if (mts === null) return;
            byDate.set(mts, { id, date: m.date, latlng: pos });
          });
          const dated = sortStationMoves([...byDate.values()]);
          const allMoves = dated.length > 0 ? sortStationMoves([origin ?? { id: genId(), date: null, latlng: dated[0].latlng }, ...dated]) : [];
          stations[s.id] = {
            id: s.id, name: String(s.name ?? 'Station'),
            renames: renames.length ? renames : undefined, moves: allMoves.length > 1 ? allMoves : undefined,
            latlng: wrapLatLng([lat, lng]),
            openDate: str(s.openDate), transferDate: str(s.transferDate),
            closeDate: str(s.closeDate), reopenDate: str(s.reopenDate),
            closeScope: s.closeScope === 'station' || s.closeScope === 'adjacent' ? s.closeScope : undefined,
            oneWay: s.oneWay === 'forward' || s.oneWay === 'backward' ? s.oneWay : undefined,
          };
        });

        // 2. Lines
        const lines: Record<string, Line> = {};
        const normalizeNode = (raw: Record<string, unknown>): LineNode | null => {
          if (!raw || typeof raw !== 'object') return null;
          if (raw.type === 'station' && typeof raw.id === 'string' && stations[raw.id]) {
            return { type: 'station', id: raw.id, openDate: typeof raw.openDate === 'string' && raw.openDate ? raw.openDate : undefined, breakFrom: dateOrNull(raw.breakFrom), ...(dateOrNull(raw.branchFrom) ? { branchFrom: dateOrNull(raw.branchFrom) } : {}) };
          }
          if (raw.type === 'waypoint') {
            const ll = raw.latlng;
            if (!Array.isArray(ll) || ll.length < 2) return null;
            const clean = wrapLatLng([Number(ll[0]), Number(ll[1])]);
            if (!Number.isFinite(clean[0]) || !Number.isFinite(clean[1])) return null;
            const evs: WPEvent[] = ((Array.isArray(raw.events) ? raw.events : []) as (Record<string, unknown> | null)[])
              .map((item) => {
                if (!item || !Array.isArray(item.latlng) || item.latlng.length < 2) return null;
                const pt = wrapLatLng([Number(item.latlng[0]), Number(item.latlng[1])]);
                if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
                return { date: typeof item.date === 'string' && item.date ? item.date : null, latlng: pt };
              })
              .filter((x): x is WPEvent => x !== null);
            const sorted = evs.length ? sortWPEvents(evs) : [{ date: null, latlng: clean }];
            return {
              type: 'waypoint', id: typeof raw.id === 'string' && raw.id ? raw.id : genId(), latlng: clean, events: sorted,
              retiredBy: typeof raw.retiredBy === 'string' && raw.retiredBy ? raw.retiredBy : undefined,
              ...(dateOrNull(raw.breakFrom) ? { breakFrom: dateOrNull(raw.breakFrom) } : {}),
              ...(dateOrNull(raw.branchFrom) ? { branchFrom: dateOrNull(raw.branchFrom) } : {}),
            };
          }
          return null;
        };
        if (data.lines && typeof data.lines === 'object') {
          Object.values(data.lines as Record<string, Record<string, unknown>>).forEach((l) => {
            if (!l || typeof l.id !== 'string') return;
            const rawNodes = Array.isArray(l.nodes) ? (l.nodes as Record<string, unknown>[]) : [];
            const renames: LineRename[] = sortLineRenames(
              ((Array.isArray(l.renames) ? l.renames : []) as (Record<string, unknown> | null)[]).flatMap((r) => {
                if (!r || typeof r.date !== 'string') return [];
                const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : undefined);
                return [{ id: typeof r.id === 'string' && r.id ? r.id : genId(), date: r.date, title: typeof r.title === 'string' ? r.title : '', label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 4) : undefined, bg: hex(r.bg), fg: hex(r.fg) }];
              }),
            );
            const reopenDate = typeof l.reopenDate === 'string' && l.reopenDate ? l.reopenDate : null;
            const line: Line = {
              id: l.id, label: String(l.label ?? '?').slice(0, 4), title: String(l.title ?? ''),
              renames: renames.length ? renames : undefined,
              bg: String(l.bg ?? '#888888'), fg: String(l.fg ?? '#ffffff'),
              lineStyle: normalizeLineDrawStyle(l.lineStyle),
              openDate: typeof l.openDate === 'string' && l.openDate ? l.openDate : null,
              closeDate: typeof l.closeDate === 'string' && l.closeDate ? l.closeDate : null,
              reopenDate, disappearAfterMonths: reopenDate ? null : normalizeDisappearDelay(l.disappearAfterMonths),
              disappearDate: reopenDate ? null : dateOrNull(l.disappearDate),
              description: typeof l.description === 'string' ? l.description : '',
              circular: Boolean(l.circular), smooth: l.smooth !== false,
              nodes: rawNodes.map(normalizeNode).filter((n): n is LineNode => n !== null),
            };
            if (Array.isArray(l.retiredBranches)) {
              const branches: RetiredBranch[] = (l.retiredBranches as (Record<string, unknown> | null)[]).flatMap((rb) => {
                if (!rb || typeof rb.closureId !== 'string' || typeof rb.anchorId !== 'string' || !stations[rb.anchorId]) return [];
                const rbNodes = (Array.isArray(rb.nodes) ? (rb.nodes as Record<string, unknown>[]) : [])
                  .map(normalizeNode)
                  .filter((n): n is LineNode => n !== null);
                const farId = typeof rb.farId === 'string' && stations[rb.farId] ? rb.farId : undefined;
                if (!rbNodes.length && !farId) return [];
                return [{
                  id: typeof rb.id === 'string' && rb.id ? rb.id : genId(),
                  closureId: rb.closureId,
                  anchorId: rb.anchorId,
                  side: rb.side === 'head' ? 'head' as const : 'tail' as const,
                  nodes: rbNodes,
                  ...(farId ? { farId } : {}),
                }];
              });
              if (branches.length) line.retiredBranches = branches;
            }
            if (Array.isArray(l.along)) {
              // Stretches the line copies from another one: keep the ones whose stations exist.
              const sections = (l.along as (Record<string, unknown> | null)[]).flatMap((sec) => {
                if (!sec || typeof sec.refLineId !== 'string') return [];
                if (typeof sec.fromStationId !== 'string' || typeof sec.toStationId !== 'string') return [];
                if (!stations[sec.fromStationId] || !stations[sec.toStationId]) return [];
                const gap = Number(sec.gap);
                return [{
                  id: typeof sec.id === 'string' && sec.id ? sec.id : genId(),
                  refLineId: sec.refLineId,
                  fromStationId: sec.fromStationId,
                  toStationId: sec.toStationId,
                  ...(Number.isFinite(gap) && gap > 0 ? { gap } : {}),
                  side: sec.side === -1 ? -1 as const : 1 as const,
                }];
              });
              if (sections.length) line.along = sections;
            }
            if (Array.isArray(l.sectionClosures)) {
              line.sectionClosures = (l.sectionClosures as (Record<string, unknown> | null)[]).flatMap((sc) => {
                if (!sc || typeof sc.fromStationId !== 'string' || typeof sc.toStationId !== 'string' || typeof sc.closeDate !== 'string') return [];
                const section = {
                  id: typeof sc.id === 'string' && sc.id ? sc.id : genId(), fromStationId: sc.fromStationId, toStationId: sc.toStationId,
                  closeDate: sc.closeDate, reopenDate: typeof sc.reopenDate === 'string' && sc.reopenDate ? sc.reopenDate : null,
                  disappearAfterMonths: normalizeDisappearDelay(sc.disappearAfterMonths),
                  disappearDate: sc.reopenDate ? null : dateOrNull(sc.disappearDate),
                };
                return readClosurePeriod(section) ? [section] : [];
              });
            }
            lines[l.id] = line;
          });
        } else if (data.lineMeta && typeof data.lineMeta === 'object') {
          const meta = data.lineMeta as Record<string, Record<string, unknown>>;
          const lsMap = (data.lineStates ?? {}) as Record<string, Record<string, unknown>>;
          Object.entries(meta).forEach(([id, m]) => {
            const ls = lsMap[id] ?? {};
            const rawNodes = Array.isArray(ls.nodes) ? (ls.nodes as Record<string, unknown>[]) : [];
            lines[id] = {
              id, label: String(m?.label ?? id).slice(0, 4), title: String(m?.title ?? ''), bg: String(m?.bg ?? '#888888'), fg: String(m?.fg ?? '#ffffff'),
              openDate: typeof m?.openDate === 'string' ? m.openDate : null, circular: Boolean(ls.circular), smooth: ls.smooth !== false,
              nodes: rawNodes.map(normalizeNode).filter((n): n is LineNode => n !== null),
            };
          });
        }

        // 3. Transfers
        const transfers: Record<string, Transfer> = {};
        const rawTransfers: Record<string, unknown>[] = Array.isArray(data.transfers) ? data.transfers : Object.values((data.transfers ?? {}) as Record<string, Record<string, unknown>>);
        rawTransfers.forEach((t) => {
          if (!t || typeof t.a !== 'string' || typeof t.b !== 'string') return;
          if (t.a === t.b || !stations[t.a] || !stations[t.b]) return;
          const id = typeof t.id === 'string' && t.id ? t.id : genId();
          transfers[id] = {
            id, a: t.a, b: t.b, openDate: typeof t.openDate === 'string' && t.openDate ? t.openDate : undefined,
            closeDate: dateOrNull(t.closeDate), reopenDate: dateOrNull(t.reopenDate),
          };
        });

        // 4. Closures
        const closures: Record<string, NetworkClosure> = {};
        const tempState: AppState = { stations, lines, transfers };
        const rawClosures: Record<string, unknown>[] = Array.isArray(data.closures) ? data.closures : Object.values((data.closures ?? {}) as Record<string, Record<string, unknown>>);
        rawClosures.forEach((cl) => {
          if (!cl || typeof cl.closeDate !== 'string') return;
          const reopenDate = typeof cl.reopenDate === 'string' && cl.reopenDate ? cl.reopenDate : null;
          if (!readClosurePeriod({ closeDate: cl.closeDate, reopenDate })) return;
          const id = typeof cl.id === 'string' && cl.id ? cl.id : genId();
          const stationIds = Array.isArray(cl.stationIds) ? cl.stationIds.filter((sid): sid is string => typeof sid === 'string' && Boolean(stations[sid])) : [];
          const validSegs: ClosureSegment[] = ((Array.isArray(cl.segments) ? cl.segments : []) as (Record<string, unknown> | null)[]).flatMap((sg) => {
            if (!sg || typeof sg.lineId !== 'string' || typeof sg.fromStationId !== 'string' || typeof sg.toStationId !== 'string' || !lines[sg.lineId]) return [];
            // open ends (start/end of line, retired track) are kept as they are
            if (isOpenEndId(sg.fromStationId) || isOpenEndId(sg.toStationId)) {
              return [{ lineId: sg.lineId, fromStationId: sg.fromStationId, toStationId: sg.toStationId }];
            }
            const expanded = expandSectionToElementarySegments(lines[sg.lineId], { fromStationId: sg.fromStationId, toStationId: sg.toStationId }, { stations, lines, transfers });
            if (expanded.length) return expanded;
            // Keep segments whose stations now live in a retired branch (e.g. an earlier temporary closure before retirement).
            const allStIds = new Set(allLineNodes(lines[sg.lineId]).filter((n) => n.type === 'station').map((n) => n.id));
            return allStIds.has(sg.fromStationId) && allStIds.has(sg.toStationId)
              ? [{ lineId: sg.lineId, fromStationId: sg.fromStationId, toStationId: sg.toStationId }]
              : [];
          });
          if (stationIds.length || validSegs.length) {
            const continuations: ClosureContinuation[] = ((Array.isArray(cl.continuations) ? cl.continuations : []) as (Record<string, unknown> | null)[]).flatMap((c) => (
              c && typeof c.lineId === 'string' && lines[c.lineId] && typeof c.anchorId === 'string' && stations[c.anchorId]
                && typeof c.farId === 'string' && stations[c.farId]
                && typeof c.cutId === 'string' && (Boolean(stations[c.cutId]) || lines[c.lineId].nodes.some((n) => n.id === c.cutId))
                ? [{ lineId: c.lineId, anchorId: c.anchorId, farId: c.farId, cutId: c.cutId, dir: c.dir === 'before' ? 'before' as const : 'after' as const }]
                : []));
            closures[id] = { id, title: typeof cl.title === 'string' && cl.title.trim() ? cl.title.trim() : undefined, closeDate: cl.closeDate, reopenDate, disappearAfterMonths: reopenDate ? null : normalizeDisappearDelay(cl.disappearAfterMonths), disappearDate: reopenDate ? null : dateOrNull(cl.disappearDate), stationIds, segments: validSegs, ...(continuations.length ? { continuations } : {}) };
          }
        });
        // legacy line.sectionClosures → closures
        Object.values(lines).forEach((line) => {
          line.sectionClosures?.forEach((sc) => {
            const segments = expandSectionToElementarySegments(line, sc, tempState);
            if (!segments.length) return;
            const id = 'cl_sec_' + sc.id;
            closures[id] = { id, closeDate: sc.closeDate, reopenDate: sc.reopenDate ?? null, disappearAfterMonths: sc.reopenDate ? null : normalizeDisappearDelay(sc.disappearAfterMonths), stationIds: [], segments };
          });
          line.sectionClosures = undefined;
        });
        // legacy station closeDate/reopenDate/closeScope → closures
        Object.values(stations).forEach((st) => {
          if (!st.closeDate || !readClosurePeriod(st)) return;
          const segments: ClosureSegment[] = [];
          if (stationClosureScope(st) === 'adjacent') {
            Object.values(lines).forEach((line) => lineElementarySegments(line, tempState).forEach((seg) => {
              if (seg.fromStationId === st.id || seg.toStationId === st.id) segments.push({ lineId: seg.lineId, fromStationId: seg.fromStationId, toStationId: seg.toStationId });
            }));
          }
          closures['cl_st_' + st.id] = { id: 'cl_st_' + st.id, closeDate: st.closeDate, reopenDate: st.reopenDate ?? null, disappearAfterMonths: st.reopenDate ? null : normalizeDisappearDelay(st.disappearAfterMonths), stationIds: [st.id], segments };
          st.closeDate = undefined; st.reopenDate = undefined; st.closeScope = undefined;
        });

        // 5. Notes ("Примечание")
        const notes: Record<string, TimelineNote> = {};
        const rawNotes: Record<string, unknown>[] = Array.isArray(data.notes) ? data.notes : Object.values((data.notes ?? {}) as Record<string, Record<string, unknown>>);
        rawNotes.forEach((n) => {
          if (!n || typeof n.date !== 'string' || typeof n.text !== 'string') return;
          if (parseDate(n.date) === null) return;
          const id = typeof n.id === 'string' && n.id ? n.id : genId();
          notes[id] = { id, date: n.date, text: n.text };
        });

        // 6. Working rolling stock (photo cards)
        const vehicles: Record<string, Vehicle> = {};
        const rawVehicles: Record<string, unknown>[] = Array.isArray(data.vehicles)
          ? data.vehicles
          : Object.values((data.vehicles ?? {}) as Record<string, Record<string, unknown>>);
        rawVehicles.forEach((v) => {
          if (!v || typeof v.date !== 'string' || parseDate(v.date) === null) return;
          const name = typeof v.name === 'string' ? v.name.trim() : '';
          const id = typeof v.id === 'string' && v.id ? v.id : genId();
          const lineIds = (Array.isArray(v.lineIds) ? v.lineIds : []).filter((lid): lid is string => typeof lid === 'string' && Boolean(lines[lid]));
          const photo = typeof v.photo === 'string' && v.photo.startsWith('data:image/') ? v.photo : undefined;
          const detail = typeof v.detail === 'string' && v.detail.trim() ? v.detail.trim() : undefined;
          const style = v.style && typeof v.style === 'object' ? cleanVehicleStyle(v.style) : undefined;
          const iso = (raw: unknown) => (typeof raw === 'string' && parseDate(raw) !== null ? raw : undefined);
          const from = iso(v.from);
          const to = iso(v.to);
          vehicles[id] = { id, name, date: v.date, lineIds, ...(from ? { from } : {}), ...(to ? { to } : {}),
            ...(photo ? { photo } : {}), ...(detail ? { detail } : {}), ...(style ? { style } : {}) };
        });

        const captions: Record<string, string> = {};
        if (data.captions && typeof data.captions === 'object' && !Array.isArray(data.captions)) {
          Object.entries(data.captions as Record<string, unknown>).forEach(([date, text]) => {
            if (typeof text === 'string' && text.trim() && parseDate(date) !== null) captions[date] = text;
          });
        }

        setState({ stations, lines, transfers, closures, notes, vehicles, captions });
        setActiveLineId(null);
        setSelectedStationId(null);
        setSelectedWaypointId(null);
        setClosureDraft(null);

        const s = data.settings ?? {};
        if (typeof s.dark === 'boolean') setDark(s.dark);
        else if (s.theme === 'dark' || s.theme === 'light') setDark(s.theme === 'dark');
        // Older projects kept the editor tiles apart from the animation; unify them.
        const legacyTiles = resolveBasemapId(s.tilesKey);
        if (typeof s.editorDate === 'string') setEditorDate(s.editorDate);
        setRecordMoves(s.recordMoves !== false && s.recordWaypointMoves !== false);
        const loaded = cleanSettings(data.playerSettings, data.appearance);
        const designSaysMap = Boolean((data.playerSettings as Record<string, unknown> | undefined)
          && typeof (data.playerSettings as { design?: unknown }).design === 'object');
        setSettings(legacyTiles && !designSaysMap ? { ...loaded, design: { ...loaded.design, basemap: legacyTiles } } : loaded);

        const pts = Object.values(stations).map((st) => st.latlng);
        if (pts.length && mapRef.current) {
          mapRef.current.fitBounds([[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]], { padding: [45, 45], maxZoom: 14 });
        }
        showToast(`${name}: ${Object.keys(stations).length} ${t('stations')}, ${Object.keys(lines).length} ${t('lines')}`);
        return true;
      } catch (err) {
        showToast(t('Load failed') + ': ' + (err instanceof Error ? err.message : 'unknown error'));
        return false;
      }
  };

  const handleFileLoad = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast(t('Could not read file'));
    reader.onload = (ev) => {
      try {
        const buffer = ev.target?.result as ArrayBuffer;
        applyProjectData(parseProjectFile(new Uint8Array(buffer)), file.name);
      } catch (err) {
        showToast(t('Load failed') + ': ' + (err instanceof Error ? err.message : 'unknown error'));
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const resetScene = () => {
    setState({ stations: {}, lines: {}, transfers: {}, closures: {}, notes: {}, vehicles: {}, captions: {} });
    setActiveLineId(null);
    setSelectedStationId(null);
    setSelectedWaypointId(null);
    setClosureDraft(null);
    setContinuation(null);
  };

  const clearAll = () => {
    if (!window.confirm(t('Clear the whole map?'))) return;
    resetScene();
    showToast(t('Cleared'));
  };

  const newScene = () => {
    if (!window.confirm(t('Start a new scene? The map on the screen will be cleared (saved scenes stay).'))) return;
    resetScene();
    setEditorDate(today());
    showToast(t('New scene'));
  };

  /** Save the current scene in this browser (File ▸ Save scene). */
  const saveSceneNow = () => {
    const stamp = new Date().toLocaleString();
    const suggested = `Scene ${stamp}`;
    const asked = window.prompt(t('Scene name'), suggested);
    if (asked === null) return;
    const name = asked.trim() || suggested;
    const data = packMetromap(projectPayload());
    // Saving under an existing name replaces that scene instead of piling up copies.
    const same = scenes.find((sc) => sc.name === name);
    const id = same?.id ?? `s${Date.now()}`;
    void putScene(id, data, name).then((summary) => {
      if (summary) lastSaveRef.current = { id, name };
      setScenes(listScenes());
      showToast(summary ? t('Scene “{name}” saved', { name }) : t('Could not save the scene — browser storage is full'));
    });
  };

  /** `J`: save straight away — into the last scene used, or into the autosave slot. */
  const quickSave = () => {
    const data = packMetromap(projectPayload());
    const last = lastSaveRef.current;
    const report = (ok: boolean) => showToast(ok ? t('Saved') : t('Could not save the scene — browser storage is full'));
    if (last) {
      void putScene(last.id, data, last.name).then((summary) => { setScenes(listScenes()); report(Boolean(summary)); });
      return;
    }
    void autosaveScene(data).then((summary) => report(Boolean(summary)));
  };

  const openScene = (id: string) => {
    setScenePicker(false);
    void readScene(id).then((data) => {
      if (!data) { showToast(t('That scene is gone')); return; }
      applyProjectData(parseProjectFile(data), id === AUTOSAVE_ID ? 'autosave' : 'scene');
    });
  };

  const removeScene = (id: string) => {
    void deleteScene(id).then(() => setScenes(listScenes()));
  };

  const exitApp = () => {
    if (appSettings.autosave) {
      void autosaveScene(packMetromap(projectPayload()));
    }
    // Inside the Electron shell the window really closes the application.
    const bridge = desktopBridge();
    if (bridge) { bridge.quit(); return; }
    window.close();
    // A browser tab cannot always close itself — offer a way back instead.
    window.setTimeout(() => setExited(true), 220);
  };

  const setTheme = (theme: AppSettings['theme']) => {
    setAppSettings((prev) => ({ ...prev, theme }));
    setDark(themeIsDark(theme));
  };

  const toggleDark = () => setTheme(dark ? 'light' : 'dark');
  const toggleLang = () => setAppSettings((prev) => ({ ...prev, lang: prev.lang === 'ru' ? 'en' : 'ru' }));

  // Keep the scene in this browser while the user works (File ▸ Open scene lists it).
  useEffect(() => {
    if (!appSettings.autosave) return;
    // A song inside the project makes the payload megabytes wide, so the write is debounced
    // a little longer — the editor must not stutter every second while a track is loaded.
    const timer = window.setTimeout(() => {
      // The project is packed into the `.metromap` container first: photos keep their bytes, so a
      // map with the rolling stock still fits the browser store.
      try { void autosaveScene(packMetromap(projectPayload())); } catch { /* quota */ }
    }, 2200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appSettings.autosave, state, settings, editorDate, dark]);

  // Reopen the last scene on start, once the editor is mounted.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    if (!appSettings.restoreLast) return;
    void readScene(AUTOSAVE_ID).then((data) => {
      if (data) applyProjectData(parseProjectFile(data), 'autosave');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Desktop window menu ----
  const menuDefs: MenuDef[] = [
    {
      label: t('File'),
      items: [
        { label: t('New scene'), hint: 'Ctrl+N', onSelect: newScene },
        { label: t('Open scene…'), hint: 'Ctrl+O', onSelect: () => { setScenes(listScenes()); setScenePicker(true); } },
        { label: t('Save scene'), hint: 'Ctrl+S', onSelect: saveSceneNow },
        { separator: true },
        { label: t('Open a project file…'), onSelect: loadFromFile },
        { label: t('Save to a file…'), onSelect: saveToFile },
        { separator: true },
        { label: t('Load the demo map'), onSelect: loadDemo },
        { label: t('Clear everything'), onSelect: clearAll },
        { separator: true },
        { label: t('Exit'), hint: 'Ctrl+Q', onSelect: exitApp },
      ],
    },
    {
      label: t('View'),
      items: [
        { label: t('Animation'), hint: 'Ctrl+Enter', onSelect: () => setShowPlayback(true) },
        { label: t('Dark theme'), hint: dark ? 'on' : 'off', onSelect: toggleDark },
        { label: t('Tutorial'), onSelect: () => openTutorial(0) },
        { separator: true },
        { label: t('What’s new'), hint: APP_VERSION, onSelect: openWhatsNew },
      ],
    },
    {
      label: t('Settings'),
      items: [
        { label: t('Application settings…'), onSelect: () => { setScenes(listScenes()); setShowAppSettings(true); } },
      ],
    },
  ];

  useEffect(() => {
    if (!shell) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const run: Record<string, (() => void) | undefined> = {
        n: newScene,
        o: () => { setScenes(listScenes()); setScenePicker(true); },
        s: saveSceneNow,
        q: exitApp,
        Enter: () => setShowPlayback(true),
      };
      const fn = run[e.key] ?? run[e.key.toLowerCase()];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell, dark, scenes, state, settings]);

  const activeLine = activeLineId ? state.lines[activeLineId] : null;
  const modeLabel = closureDraft
    ? t('🚧 Closure selection — click track sections and stations on the map to toggle them (Esc = cancel)')
    : selectMode
      ? t('⬚ Rectangle selection — drag a box, then D deletes what it picked (Esc = done)')
    : !activeLine
      ? t('Select or create a line, then click the map')
      : t('Line {label} — click to add {what} · 1 station · 2 waypoint · drag markers to move', {
        label: activeLine.label, what: editMode === 'waypoint' ? t('waypoints') : t('stations'),
      });

  return (
    <div className={(shell ? 'flex h-dvh w-screen flex-col overflow-hidden ' : 'flex h-dvh w-screen overflow-hidden ') + 'bg-[var(--bg)] text-[var(--text)]'}>
      {shell && (
        <MenuBar
          menus={menuDefs}
          right={<span className="pr-1 text-[10px] font-semibold text-[var(--text-2)]">{t('Desktop build')}</span>}
        />
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="relative isolate min-w-0 flex-1">
        <MapView
          state={state} activeLineId={activeLineId} selectedStationId={selectedStationId} selectedWaypointId={selectedWaypointId}
          closureSelection={closureDraft} editMode={editMode} tilesKey={editorTilesKey} simT={editorT}
          continuationAnchorId={continuation && continuation.lineId === activeLineId ? continuation.afterStationId : null}
          onMapReady={(m) => { mapRef.current = m; }}
          onSelectStation={setSelectedStationId} onSelectWaypoint={setSelectedWaypointId}
          onToggleClosureStation={toggleClosureStation} onToggleClosureSegment={toggleClosureSegment}
          onAddStation={addStation} onAddWaypoint={addWaypoint}
          onDragStation={dragStation} onMoveWaypoint={moveWaypoint}
          selectMode={selectMode} rectSelection={rectSelection}
          onRectSelect={(selection) => {
            setRectSelection(selection);
            const n = selection.stations.length + selection.waypoints.length;
            showToast(n ? t('Picked {n} object(s) — D deletes them', { n }) : t('Nothing inside the rectangle'));
          }}
        />

        <button type="button" onClick={() => { setSelectMode((v) => !v); setRectSelection(null); }}
          title={t('Rectangle selection (S) — drag a box to pick stations and waypoints, D deletes them')}
          className={'absolute right-3 top-3 z-[750] rounded-md border px-2 py-1 text-[11px] font-semibold shadow ' +
            (selectMode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border)] bg-[var(--panel)] text-[var(--text)]')}>
          {selectMode ? t('⬚ Picking…') : t('⬚ Select (S)')}
        </button>
        <div className="absolute right-3 top-12 z-[750]">
          <select aria-label={t('Editor map')} value={editorBasemap} onChange={(e) => setEditorBasemap(e.target.value)}
            title={t('Base map of the editor only — the animation has its own map in Design')}
            className="rounded-md border border-[var(--border)] bg-[var(--panel)] px-2 py-1 text-[11px] font-semibold text-[var(--text)] shadow">
            {BASEMAP_ORDER.filter((id) => BASEMAPS[id].url).map((id) => <option key={id} value={id}>{t(BASEMAPS[id].label)}</option>)}
          </select>
        </div>

        {/* Timeline: the map shows the network on the selected date; ticks = planned dates, bold tick = today */}
        <div className="absolute inset-x-3 bottom-9 z-[760] mx-auto max-w-[980px]">
          <Timeline state={state} value={editorDate} onChange={setEditorDate} onUpdateEventCaption={updateEventCaption} />
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[750] flex items-center justify-between border-t border-[var(--border)] bg-[var(--panel)]/85 px-3 py-1 text-[10px] text-[var(--text-2)] backdrop-blur">
          <span>{modeLabel}</span>
          <span className="hidden sm:inline">{t('click station/waypoint = edit dates · drag = move · D delete · S select · J save')}</span>
        </div>

        <button onClick={() => setMobileOpen(true)}
          className="absolute bottom-28 right-3 z-[750] flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--panel)] text-lg shadow-lg md:hidden">☰</button>

        {toast && (
          <div key={toast.id}
            className="toast-pop pointer-events-none absolute left-1/2 top-4 z-[800] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-4 py-1.5 text-xs text-white shadow-lg">
            {toast.msg}
          </div>
        )}
      </div>

      <Panel
        state={state} events={events} activeLineId={activeLineId}
        selectedStationId={selectedStationId} selectedWaypointId={selectedWaypointId}
        closureDraft={closureDraft} editMode={editMode} dark={dark} editorDate={editorDate}
        recordMoves={recordMoves} autoStepMonths={autoStepMonths} mobileOpen={mobileOpen}
        setActiveLineId={(id) => { setActiveLineId(id); setSelectedWaypointId(null); if (id !== continuation?.lineId) setContinuation(null); }}
        setEditMode={setEditMode}
        setSelectedStationId={setSelectedStationId} setSelectedWaypointId={setSelectedWaypointId}
        setEditorDate={setEditorDate} setRecordMoves={setRecordMoves} setAutoStepMonths={setAutoStepMonths}
        onToggleDark={toggleDark} onToggleLang={toggleLang} onToggleMobile={() => setMobileOpen(false)}
        onSearch={searchCity}
        onAddLine={addLine} onUpdateLine={updateLine}
        onAddAlongSection={addAlongSection} onUpdateAlongSection={updateAlongSection} onRemoveAlongSection={removeAlongSection}
        onAddLineRename={addLineRename} onUpdateLineRename={updateLineRename} onDeleteLineRename={deleteLineRename}
        onDeleteLine={deleteLine}
        onUpdateStation={updateStation}
        onAddStationRename={addStationRename} onUpdateStationRename={updateStationRename} onDeleteStationRename={deleteStationRename}
        onUpdateStationMoveDate={updateStationMoveDate} onDeleteStationMove={deleteStationMove}
        onUpdateStopDate={updateStopDate} onUpdateTransferDate={updateTransferDate} onUpdateTransferClosure={updateTransferClosure}
        onAddTransfer={addTransfer} onDeleteTransfer={deleteTransfer}
        onAddStationToActiveLine={addStationToActiveLine}
        onDeleteStation={deleteStation} onFocusStation={focusStation}
        onStartClosurePick={startClosurePick} onEditClosure={editClosure} onUpdateClosureDraft={setClosureDraft}
        onSelectEntireLineClosure={selectEntireLineClosure}
        onToggleClosureStation={toggleClosureStation} onToggleClosureSegment={toggleClosureSegment}
        onSaveClosureDraft={saveClosureDraft} onCancelClosureDraft={() => setClosureDraft(null)} onDeleteClosure={deleteClosure}
        continuation={continuation} onContinueLine={continueLine} onBuildFromStation={buildFromStation} onStopContinuation={stopContinuation}
        onAddNote={addNote} onUpdateNote={updateNote} onDeleteNote={deleteNote}
        onUpdateEventCaption={updateEventCaption}
        onUpdateWaypointEventDate={updateWaypointEventDate} onDeleteWaypointEvent={deleteWaypointEvent} onDeleteWaypoint={deleteWaypoint}
        onLoadDemo={loadDemo} onHelp={() => openTutorial(0)}
        onAddVehicle={addVehicle} onUpdateVehicle={updateVehicle} onDeleteVehicle={deleteVehicle}
        onSave={saveToFile} onLoad={loadFromFile} onAnimate={() => setShowPlayback(true)} onClearAll={clearAll}
        onWhatsNew={openWhatsNew} hasNews={!newsSeen} version={APP_VERSION}
      />
      </div>

      {showPlayback && (
        <Playback state={state} dark={dark} settings={settings} onSettingsChange={setSettings}
          onUpdateEventCaption={updateEventCaption} onUpdateVehicle={updateVehicle}
          onClose={() => setShowPlayback(false)} onAutoAssignDates={autoAssignDates} onHelp={() => openTutorial(6)} />
      )}

      {showWhatsNew && <WhatsNewDialog onClose={() => setShowWhatsNew(false)} />}

      {shell && showAppSettings && (
        <AppSettingsDialog
          settings={appSettings}
          onChange={setAppSettings}
          onClose={() => setShowAppSettings(false)}
          scenes={scenes}
          onDeleteScene={removeScene}
          onClearScenes={() => { clearScenes(); setScenes(listScenes()); showToast(t('Saved scenes cleared')); }}
        />
      )}

      {shell && scenePicker && (
        <ScenePicker
          autosave={autosavedScene()}
          scenes={scenes}
          onOpen={openScene}
          onOpenFile={() => { setScenePicker(false); loadFromFile(); }}
          onDelete={removeScene}
          onClose={() => setScenePicker(false)}
        />
      )}

      {shell && exited && (
        <div className="fixed inset-0 z-[1300] flex flex-col items-center justify-center gap-4 bg-[var(--bg)] text-[var(--text)]">
          <span className="text-3xl">🚇</span>
          <p className="text-sm font-semibold">{t('The window was closed.')}</p>
          <p className="max-w-sm text-center text-xs text-[var(--text-2)]">{t('The browser blocked the close — your work is saved in this browser, so you can simply start again.')}</p>
          <button type="button" onClick={() => setExited(false)} className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-white">{t('Start again')}</button>
        </div>
      )}

      <Tutorial open={tutorialOpen} initialStep={tutorialStep} onClose={() => setTutorialOpen(false)} />

      <input ref={fileRef} type="file" accept=".metromap,.json" className="hidden" onChange={handleFileLoad} />
    </div>
  );
}
