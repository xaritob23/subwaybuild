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
  circular: boolean;
  smooth: boolean;
  nodes: LineNode[];
  /** Permanently closed tails/heads retired from `nodes` when continuing the line. */
  retiredBranches?: RetiredBranch[];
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
  /** Line number drawn as plain digits above the track. */
  showLineNumbers: boolean;
  /** Expanding rings around stations that open, rename or relocate. */
  showStationRipple: boolean;
  /**
   * Camera on beats where track opens: 'follow' travels with the running opening point,
   * 'frame' shows the whole new section at once.
   */
  cameraMode: 'follow' | 'frame';
  /** Animation playback speed multiplier (1 = normal). Custom values allowed. */
  playbackSpeed: number;
  /** Speed of opening new track, independent of the overall playback speed. */
  trackGrowthSpeed: number;
  /** Video output */
  videoFormat: 'mp4' | 'webm';
  videoQuality: '1080p' | '720p' | '480p';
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
  showLineNumbers: true,
  showStationRipple: true,
  cameraMode: 'follow',
  playbackSpeed: 1,
  trackGrowthSpeed: DEFAULT_TRACK_GROWTH_SPEED,
  videoFormat: 'mp4',
  videoQuality: '1080p',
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
  | 'note';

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
  waypointId?: string;
  wpEventIndex?: number;
  color: string;
}
