import { DEFAULT_TRACK_GROWTH_SPEED } from './playerSettings';

export type LatLng = [number, number]; // [lat, lng]

export interface WPEvent {
  /** 'YYYY-MM-DD' or null (initial, undated position) */
  date: string | null;
  latlng: LatLng;
}

export interface WaypointNode {
  type: 'waypoint';
  id: string;
  latlng: LatLng; // current (editing) position
  events: WPEvent[]; // sorted by date; events[0] is creation
  /**
   * Id of the permanent closure that retired this waypoint: from that closure's date it is no
   * longer part of the line (only a grey trace until it vanishes), and the line continues from
   * its last open station instead.
   */
  retiredBy?: string;
  /** Continuation cut: from this date the link immediately before this node no longer exists. */
  breakFrom?: string | null;
  /** Waypoint added while continuing a line after a closure: absent from the line before this date. */
  branchFrom?: string | null;
  /**
   * Set on nodes generated for an "along another line" stretch: they are geometry only, not
   * editable stops of the line.
   */
  alongId?: string;
}

export interface StationStop {
  type: 'station';
  id: string;
  openDate?: string | null; // start of service on this line
  /**
   * Continuation after a permanent closure: from this date the link between the previous
   * station of the line and this one no longer exists (the closed section is not part of the line).
   */
  breakFrom?: string | null;
  /**
   * Station added while continuing a line after a permanent closure: it does not exist on the line
   * before this date (so it can neither bend nor hide the old route that is still running).
   */
  branchFrom?: string | null;
}

export type LineNode = StationStop | WaypointNode;

export type DisappearDelayMonths = 0 | 6 | 12 | 60 | 120;

export interface ClosureDates {
  closeDate?: string | null;
  reopenDate?: string | null;
  /** For permanent closures: months after closeDate when even the grey trace disappears */
  disappearAfterMonths?: DisappearDelayMonths | null;
  /** For permanent closures: an exact date when the grey trace disappears (overrides months). */
  disappearDate?: string | null;
}

export interface SectionClosure extends ClosureDates {
  id: string;
  fromStationId: string;
  toStationId: string;
  closeDate: string;
}

export interface StationRename {
  id: string;
  date: string;
  name: string;
}

export interface LineRename {
  id: string;
  date: string;
  title: string;
  label?: string;
  /** Optional colours that take effect together with the new name/number. */
  bg?: string;
  fg?: string;
}

export interface StationMove {
  id: string;
  /** null = initial position; otherwise 'YYYY-MM-DD' */
  date: string | null;
  latlng: LatLng;
}

export interface ClosureSegment {
  lineId: string;
  fromStationId: string;
  toStationId: string;
}

/** A station-to-station link that was cut when the line was continued from one of its stations. */
export interface ClosureContinuation {
  lineId: string;
  /** Last open station: the line continues from it. */
  anchorId: string;
  /** Station at the far end of the closed link. */
  farId: string;
  /** Station that carries `breakFrom` (the link before it is cut). */
  cutId: string;
  /** 'after' = new nodes grow toward the end of the line, 'before' = toward its start. */
  dir: 'after' | 'before';
}

export interface NetworkClosure extends ClosureDates {
  id: string;
  title?: string;
  closeDate: string;
  reopenDate?: string | null;
  stationIds: string[];
  segments: ClosureSegment[];
  continuations?: ClosureContinuation[];
}

export type StationClosureScope = 'station' | 'adjacent';
export type StationOneWay = 'forward' | 'backward';

export type LineDrawStyle =
  | 'solid'
  | 'dashed'
  | 'dotted'
  | 'dashdot'
  | 'hollow'
  | 'rail'
  | 'double-dashed';

export interface Station extends ClosureDates {
  id: string;
  name: string;
  renames?: StationRename[];
  moves?: StationMove[];
  latlng: LatLng;
  /** 'YYYY-MM-DD' or null */
  openDate: string | null;
  transferDate?: string | null;
  closeScope?: StationClosureScope;
  /** One-way station: trains stop only in the chosen direction along the line. */
  oneWay?: StationOneWay | null;
}

/**
 * A permanently closed end (or cut link interior) moved out of `line.nodes` when the line
 * was continued from its last open station. Re-attached automatically before `closeDate`,
 * and drawn as a retreating stripe / grey trace from `closeDate` until it vanishes.
 */
export interface RetiredBranch {
  id: string;
  closureId: string;
  /** Station on the active line where this branch was attached. */
  anchorId: string;
  /** 'tail' = followed anchorId toward the end; 'head' = preceded anchorId toward the start. */
  side: 'tail' | 'head';
  /** Nodes ordered outward from `anchorId` (does NOT include `anchorId`). */
  nodes: LineNode[];
  /** When set, this branch only stores the interior waypoints of a middle cut between `anchorId` and `farId`. */
  farId?: string;
}

/**
 * A stretch where this line runs beside another one, following its track with a small sideways
 * shift. The two stations are stops of both lines (they read as interchanges); the stations the
 * reference line serves in between are not stops of this line — the parallel track simply passes
 * them, so they are counted once and never shown as transfers.
 */
export interface AlongSection {
  id: string;
  /** The line this one runs along. */
  refLineId: string;
  /** Its own stop where the stretch starts (a station of the reference line). */
  fromStationId: string;
  /** Its own stop where the stretch ends. */
  toStationId: string;
  /** Sideways shift of the parallel track, in projected px at the reference zoom. */
  gap?: number;
  /** Which side of the reference line to run on: 1 = left of its direction, -1 = right. */
  side?: 1 | -1;
}

export interface Line extends ClosureDates {
  id: string;
  label: string; // 1-4 chars badge
  title: string;
  renames?: LineRename[];
  bg: string;
  fg: string;
  /** Track drawing style (default 'solid'). */
  lineStyle?: LineDrawStyle;
  openDate: string | null;
  sectionClosures?: SectionClosure[];
  description?: string;
  /**
   * Optional network/system this line belongs to (e.g. "Underground", "DLR", "Overground").
   * The statistics panel groups lines by it.
   */
  network?: string;
  circular: boolean;
  smooth: boolean;
  nodes: LineNode[];
  /** Permanently closed tails/heads retired from `nodes` when continuing the line. */
  retiredBranches?: RetiredBranch[];
  /** Stretches where this line runs alongside another one. */
  along?: AlongSection[];
}

export interface Transfer extends ClosureDates {
  id: string;
  a: string;
  b: string;
  openDate?: string | null;
}

/** A user-uploaded music file stored inside the project JSON as a data URL. */
export interface CustomMusicTrack {
  id: string;
  name: string;
  /** data:audio/... base64 URL */
  dataUrl: string;
}

/** Corner an overlay element is anchored to. */
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type DesignFont = 'sans' | 'condensed' | 'serif' | 'mono';
/**
 * Look of the animation. It never follows the app's own theme: the dark theme of the editor
 * is a UI preference and must not change how the exported animation looks.
 */
export type DesignPalette = 'light' | 'dark';
export type StationRingSource = 'line' | 'ink' | 'white';
export type InterchangeStyle = 'double' | 'single' | 'disc';
export type LabelDensity = 'auto' | 'all' | 'major';
export type LegendStyle = 'plain' | 'card' | 'discs';
export type StatsMode = 'total' | 'byNetwork' | 'byLine';
export type DateStyle = 'short' | 'long' | 'numeric';
export type FrameStyle = 'none' | 'solid';
export type ScaleUnits = 'metric' | 'imperial';
/**
 * How sharp the basemap of the animation is:
 * `camera` — tiles at the camera zoom (fastest, matches the editor map),
 * `sharp` — one zoom level above the camera (crisper roads, 4× the tiles),
 * `max` — the most detailed zoom the per-frame tile budget allows.
 * The whole map is never downloaded: only tiles that enter a frame are fetched.
 */
export type MapDetail = 'camera' | 'sharp' | 'max';

/**
 * Look of the "rolling stock" cards (see `Vehicle`). Global by default, and a single card may
 * override any of it, so one model can be printed in its own colour while the rest follow the
 * general design.
 */
export interface VehicleStyle {
  /** Corner the stack of cards is anchored to — the cards go there, not somewhere else. */
  anchor: Corner;
  /** One knob for the size: 1 = the standard card, 0.5 half of it, 1.6 half as big again. */
  size: number;
  /** Dark gradient over the photo under the text, 0..1. */
  scrim: number;
  /** Colour of the model name. */
  nameColor: string;
  /** Model name size multiplier (0.4..2.5). */
  nameScale: number;
  nameUppercase: boolean;
  /** Small line under the name (years, depot…). */
  showDetail: boolean;
  detailColor: string;
  detailScale: number;
  /** Line badges on the card: filled pills, outlined pills or none. */
  badges: 'filled' | 'outline' | 'none';
  badgeScale: number;
  /** Drop shadow strength, 0..1. */
  shadow: number;
  /** How many cards are on screen at once (1..6); the rest of a date's cards fade to the next. */
  maxCards: number;
  /** Entrance travel, as a fraction of the card size (0 = plain fade-in). */
  entrance: number;
}

/**
 * The proportions of a card: width, height, corner radius and the space between cards. Only the
 * overall size is a setting (`VehicleStyle.size`); everything else is fixed, so the cards look the
 * same in every project. A stack only ever gets smaller than this when its corner has no room.
 */
export const CARD_WIDTH = 0.24;
export const CARD_ASPECT = 0.62;
/** Corner radius, px at 1080p. */
export const CARD_RADIUS = 16;
/** Space between two cards, px at 1080p. */
export const CARD_GAP = 12;

export const DEFAULT_VEHICLE_STYLE: VehicleStyle = {
  anchor: 'bottom-left',
  size: 1,
  scrim: 0.72,
  nameColor: '#ffffff',
  nameScale: 1,
  nameUppercase: false,
  showDetail: true,
  detailColor: '#e9edf2',
  detailScale: 1,
  badges: 'filled',
  badgeScale: 1,
  shadow: 0.5,
  maxCards: 3,
  entrance: 0.06,
};

/**
 * A vehicle of the working rolling stock: a photo card with the model name and the badges of the
 * lines it runs on. It takes the stage on its own date, the way a note does.
 */
export interface Vehicle {
  id: string;
  /** Model name printed on the card ("МБ Brush"). */
  name: string;
  /** 'YYYY-MM-DD' — the date the card takes the stage. */
  date: string;
  /** 'YYYY-MM-DD' — the day the model entered service; the year is printed on the card. */
  from?: string;
  /** 'YYYY-MM-DD' — the day it was withdrawn; empty while it is still in service. */
  to?: string;
  /** Lines it works on: their badges are printed on the card, and the camera frames them. */
  lineIds: string[];
  /** Photo as a data URL, stored in the project file. */
  photo?: string;
  /** Optional small line under the years in service ("депо 1", "моторный вагон"). */
  detail?: string;
  /** Per-card overrides of the global look. */
  style?: Partial<VehicleStyle>;
}

/**
 * The "animation design": one block of settings per element drawn on top of the map.
 * Everything here is shared by the live preview, the PNG snapshot and the video export,
 * so the recorded file always matches what you see.
 */
export interface DesignSettings {
  /** Light / dark / follow the editor theme. */
  palette: DesignPalette;
  /** Overlay font family. */
  font: DesignFont;
  /* ---- basemap ---- */
  basemap: string;
  /** 0..1 tile layer opacity. */
  mapOpacity: number;
  /** 0..1.6 colour saturation of the tiles (1 = untouched). */
  mapSaturation: number;
  /** 0.6..1.4 brightness of the tiles. */
  mapBrightness: number;
  /** White (light palette) / black (dark palette) veil over the map, 0..0.7. */
  mapVeil: number;
  /** Detail of the basemap inside the video frame. */
  mapDetail: MapDetail;
  /** Download only the tiles of the upcoming frames before recording (recommended). */
  mapPreload: boolean;
  /** Small basemap credit (Esri / OpenStreetMap) at the bottom of the frame. */
  showAttribution: boolean;
  /* ---- stations & labels ---- */
  stationRing: StationRingSource;
  /** Ring thickness multiplier for station markers. */
  stationRingWidth: number;
  interchange: InterchangeStyle;
  /** Halo width behind station names, 0..2 (0 = no halo). */
  nameHalo: number;
  /** Which station names are kept when labels would overlap. */
  labelDensity: LabelDensity;
  /** Draw the line's number as plain digits above the track. */
  showLineNumbers: boolean;
  /** Expanding rings around stations that open, rename or relocate. */
  showStationRipple: boolean;
  /* ---- year + date counter ---- */
  showYear: boolean;
  yearAnchor: Corner;
  yearScale: number;
  showDate: boolean;
  dateStyle: DateStyle;
  /** 'below' = date under the year, 'inline' = next to it. */
  dateLayout: 'below' | 'inline';
  /** "12 stations · 3 lines in service" under the date. */
  showCounters: boolean;
  /** Big text colour (light palette). */
  inkColor: string;
  /* ---- caption ---- */
  showCaption: boolean;
  captionAnchor: Corner;
  captionScale: number;
  /** Fraction of the canvas width the caption may use (0.2..1). */
  captionWidth: number;
  captionUppercase: boolean;
  /* ---- legend ---- */
  legendStyle: LegendStyle;
  legendAnchor: Corner;
  legendScale: number;
  legendTitle: string;
  legendCounts: boolean;
  /* ---- statistics panel ---- */
  showStats: boolean;
  statsMode: StatsMode;
  statsAnchor: Corner;
  statsScale: number;
  statsShowHeader: boolean;
  statsUnits: ScaleUnits;
  /* ---- minimap inset ---- */
  showInset: boolean;
  insetAnchor: Corner;
  /** Width as a fraction of the canvas width (0.1..0.4). */
  insetWidth: number;
  insetShowViewport: boolean;
  /* ---- scale bar ---- */
  showScaleBar: boolean;
  scaleAnchor: Corner;
  scaleScale: number;
  scaleUnits: ScaleUnits;
  /* ---- video frame ---- */
  frameStyle: FrameStyle;
  frameColor: string;
  /** Padding in % of the canvas height (0..12). */
  framePadding: number;
  /** Corner radius of the map area inside the frame, px at 1080p (0..48). */
  frameRadius: number;
  /* ---- notes ---- */
  /** A note covers the frame as a card (dimming the map) or stays a plain caption. */
  noteStyle: 'card' | 'caption';
  /** How much a note card dims the map behind it (0..0.9). */
  noteDim: number;
  noteScale: number;
  /* ---- rolling stock ---- */
  vehicle: VehicleStyle;
}

export const DEFAULT_DESIGN_SETTINGS: DesignSettings = {
  palette: 'light',
  font: 'sans',
  basemap: 'esri-light',
  mapOpacity: 1,
  mapSaturation: 0.75,
  mapBrightness: 1.03,
  mapVeil: 0.2,
  mapDetail: 'max',
  mapPreload: true,
  showAttribution: true,
  stationRing: 'line',
  stationRingWidth: 1,
  interchange: 'double',
  nameHalo: 1,
  labelDensity: 'auto',
  showLineNumbers: true,
  showStationRipple: true,
  showYear: true,
  yearAnchor: 'bottom-left',
  yearScale: 1,
  showDate: true,
  dateStyle: 'short',
  dateLayout: 'below',
  showCounters: true,
  inkColor: '#111318',
  showCaption: true,
  captionAnchor: 'bottom-left',
  captionScale: 1,
  captionWidth: 0.66,
  captionUppercase: false,
  legendStyle: 'plain',
  legendAnchor: 'top-right',
  legendScale: 1,
  legendTitle: 'Lines',
  legendCounts: false,
  showStats: true,
  statsMode: 'byNetwork',
  statsAnchor: 'bottom-right',
  statsScale: 1,
  statsShowHeader: true,
  statsUnits: 'metric',
  showInset: false,
  insetAnchor: 'top-right',
  insetWidth: 0.22,
  insetShowViewport: true,
  showScaleBar: false,
  scaleAnchor: 'bottom-left',
  scaleScale: 1,
  scaleUnits: 'metric',
  frameStyle: 'none',
  frameColor: '#17191d',
  framePadding: 0,
  frameRadius: 0,
  noteStyle: 'card',
  noteDim: 0.55,
  noteScale: 1,
  vehicle: DEFAULT_VEHICLE_STYLE,
};

/** Output resolutions offered in the Video tab. */
export type VideoQuality = '4k' | '1440p' | '1080p' | '720p' | '480p';
/** Frame shape of the exported file. 'source' keeps the preview's aspect ratio. */
export type VideoAspect = '16:9' | '9:16' | '1:1' | 'source';

/** Player settings: appearance of the animation, what is shown, and how video/audio are exported. */
export interface PlayerSettings {
  /** Multiplier for station markers (1 = default size). */
  stationScale: number;
  /** Multiplier for track thickness (1 = default width). */
  lineWidth: number;
  /** Multiplier for station name labels (1 = default size). */
  nameScale: number;
  showMapBg: boolean;
  showNames: boolean;
  showLegend: boolean;
  /** Translucent card behind the line legend; off = text & badges directly on the map. */
  showLegendBg: boolean;
  /**
   * Camera on beats where track opens: 'follow' travels with the running opening point,
   * 'frame' shows the whole new section at once.
   */
  cameraMode: 'follow' | 'frame';
  /** Animation playback speed multiplier (1 = normal). Custom values allowed. */
  playbackSpeed: number;
  /** Record video at the timeline's own 1× pace, ignoring the preview speed. */
  recordAtNormalSpeed: boolean;
  /** Speed of opening new track, independent of the overall playback speed. */
  trackGrowthSpeed: number;
  /**
   * Per-event travel time in seconds, keyed by the stage timestamp (`String(beat.ts)`).
   * A stage without an entry plays at the automatic pace; the camera distance follows the
   * chosen time (a short event is shown from further away, a long one from closer).
   */
  eventDurations: Record<string, number>;
  /** Per-element look of the animation (HUD, legend, basemap, markers…). */
  design: DesignSettings;
  /** Video output */
  videoFormat: 'mp4' | 'webm';
  videoQuality: VideoQuality;
  /** Frame shape of the exported file. */
  videoAspect: VideoAspect;
  videoFps: 30 | 60;
  videoBitrateKbps: number;
  /** Audio */
  audioEnabled: boolean;
  /** 'none' | built-in track id ('ambient' | 'pulse' | 'curious') | 'custom:<CustomMusicTrack.id>' */
  musicTrack: string;
  /** User-uploaded music files (multiple allowed), stored in the project JSON. */
  customTracks: CustomMusicTrack[];
  musicVolume: number; // 0..1
  sfxEnabled: boolean;
  sfxVolume: number; // 0..1
}

export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  stationScale: 1,
  lineWidth: 1,
  nameScale: 1,
  showMapBg: true,
  showNames: true,
  showLegend: true,
  showLegendBg: true,
  design: DEFAULT_DESIGN_SETTINGS,
  cameraMode: 'follow',
  playbackSpeed: 1,
  recordAtNormalSpeed: true,
  trackGrowthSpeed: DEFAULT_TRACK_GROWTH_SPEED,
  eventDurations: {},
  videoFormat: 'mp4',
  videoQuality: '1080p',
  videoAspect: '16:9',
  videoFps: 30,
  videoBitrateKbps: 8000,
  audioEnabled: true,
  musicTrack: 'ambient',
  customTracks: [],
  musicVolume: 0.35,
  sfxEnabled: true,
  sfxVolume: 0.6,
};

/** A "Note" timeline event: on its date the camera surveys the whole system. */
export interface TimelineNote {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  text: string;
}

export interface AppState {
  stations: Record<string, Station>;
  lines: Record<string, Line>;
  transfers?: Record<string, Transfer>;
  closures?: Record<string, NetworkClosure>;
  notes?: Record<string, TimelineNote>;
  /** Working rolling stock: photo cards shown on their own dates. */
  vehicles?: Record<string, Vehicle>;
  /** Optional custom captions shown at the bottom of the animation, keyed by ISO date ('YYYY-MM-DD'). */
  captions?: Record<string, string>;
}

export type EventKind =
  | 'station'
  | 'line'
  | 'transfer'
  | 'rename'
  | 'relocate'
  | 'wpmove'
  | 'close'
  | 'reopen'
  | 'note'
  | 'vehicle';

export interface MapEvent {
  id: string;
  date: string;
  ts: number;
  kind: EventKind;
  title: string;
  detail: string;
  latlng: LatLng;
  focusPoints?: LatLng[];
  highlightPts?: LatLng[];
  lineId?: string;
  stationId?: string;
  /** Set on `vehicle` events: which card of the rolling stock takes this stage. */
  vehicleId?: string;
  waypointId?: string;
  wpEventIndex?: number;
  color: string;
}
