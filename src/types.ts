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
}

export interface StationStop {
  type: 'station';
  id: string;
  openDate?: string | null; // start of service on this line, not the station's opening
}

export type LineNode = StationStop | WaypointNode;

export type DisappearDelayMonths = 6 | 12 | 60 | 120;

export interface ClosureDates {
  closeDate?: string | null;
  reopenDate?: string | null;
  /** For permanent closures (no reopenDate): months after closeDate when even the grey trace disappears */
  disappearAfterMonths?: DisappearDelayMonths | null;
}

export type StationClosureScope = 'station' | 'adjacent';

export interface SectionClosure extends ClosureDates {
  id: string;
  fromStationId: string;
  toStationId: string;
  closeDate: string;
}

export interface StationRename {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  name: string;
}

export interface LineRename {
  id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  title: string;
  /** Optional updated 1-4 char badge */
  label?: string;
}

export interface ClosureSegment {
  lineId: string;
  fromStationId: string;
  toStationId: string;
}

export interface NetworkClosure extends ClosureDates {
  id: string;
  title?: string;
  closeDate: string;
  reopenDate?: string | null;
  stationIds: string[];
  segments: ClosureSegment[];
}

export interface StationMove {
  id: string;
  /** null = initial position (where the station was built); otherwise 'YYYY-MM-DD' when it took this position */
  date: string | null;
  latlng: LatLng;
}

export interface Station extends ClosureDates {
  id: string;
  name: string;
  renames?: StationRename[];
  /** Dated relocations; `latlng` always holds the current (latest) position */
  moves?: StationMove[];
  latlng: LatLng;
  /** 'YYYY-MM-DD' or null */
  openDate: string | null;
  transferDate?: string | null;
  closeScope?: StationClosureScope;
}

export interface Line extends ClosureDates {
  id: string;
  label: string; // 1-4 chars badge
  title: string;
  renames?: LineRename[];
  bg: string;
  fg: string;
  /** 'YYYY-MM-DD' or null (falls back to earliest station date) */
  openDate: string | null;
  sectionClosures?: SectionClosure[];
  /** Short description shown in the animation legend */
  description?: string;
  circular: boolean;
  smooth: boolean;
  nodes: LineNode[];
}

export interface Transfer {
  id: string;
  a: string;
  b: string;
  openDate?: string | null;
}

export interface AppState {
  stations: Record<string, Station>;
  lines: Record<string, Line>;
  transfers?: Record<string, Transfer>;
  closures?: Record<string, NetworkClosure>;
}

export type EventKind =
  | 'station'
  | 'line'
  | 'transfer'
  | 'rename'
  | 'relocate'
  | 'wpmove'
  | 'close'
  | 'reopen';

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
