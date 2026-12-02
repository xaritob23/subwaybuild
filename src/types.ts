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
  openDate?: string | null; // start of service on this line
}

/**
 * A stretch this line runs together with another ("host") line.
 * The stretch has no geometry of its own: every station and waypoint of the
 * host between `fromNode` and `toNode` (inclusive, in host order) is shared,
 * so moving a host waypoint moves this line too.
 */
export interface SharedStretchNode {
  type: 'shared';
  id: string;
  /** Id of the line whose tracks are used */
  lineId: string;
  /** Station or waypoint id of the host where the shared stretch begins */
  fromNode: string;
  /** Station or waypoint id of the host where the shared stretch ends */
  toNode: string;
  /** When this line starts running over the shared stretch */
  fromDate: string | null;
  /** When this line leaves the shared stretch (null = still shares it) */
  toDate?: string | null;
}

export type LineNode = StationStop | WaypointNode | SharedStretchNode;

export type DisappearDelayMonths = 6 | 12 | 60 | 120;

export interface ClosureDates {
  closeDate?: string | null;
  reopenDate?: string | null;
  /** For permanent closures: months after closeDate when even the grey trace disappears */
  disappearAfterMonths?: DisappearDelayMonths | null;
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

export interface NetworkClosure extends ClosureDates {
  id: string;
  title?: string;
  closeDate: string;
  reopenDate?: string | null;
  stationIds: string[];
  segments: ClosureSegment[];
}

export type StationClosureScope = 'station' | 'adjacent';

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
}

export interface Line extends ClosureDates {
  id: string;
  label: string; // 1-4 chars badge
  title: string;
  renames?: LineRename[];
  bg: string;
  fg: string;
  openDate: string | null;
  sectionClosures?: SectionClosure[];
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

/** Global appearance of the animation (shared by every line & station). */
export interface Appearance {
  /** Multiplier for station markers (1 = default size). */
  stationScale: number;
  /** Multiplier for track thickness (1 = default width). */
  lineWidth: number;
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
  | 'shared'
  | 'sharedEnd'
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
  /** For shared-stretch events: the other line taking part */
  otherLineId?: string;
  color: string;
}
