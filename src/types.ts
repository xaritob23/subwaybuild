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

export type LineNode = { type: 'station'; id: string } | WaypointNode;

export interface Station {
  id: string;
  name: string;
  latlng: LatLng;
  /** 'YYYY-MM-DD' or null */
  openDate: string | null;
  /** 'YYYY-MM-DD' or null — station is shown closed from this date */
  closeDate?: string | null;
  /** 'YYYY-MM-DD' or null — station reopens on this date (temporary closure) */
  reopenDate?: string | null;
  /** false = only the station is closed, adjacent track stays open (default: track closes too) */
  closeSections?: boolean;
}

export interface Line {
  id: string;
  label: string; // 1-4 chars badge
  title: string;
  bg: string;
  fg: string;
  /** 'YYYY-MM-DD' or null (falls back to earliest station date) */
  openDate: string | null;
  /** 'YYYY-MM-DD' or null — whole line shown closed from this date */
  closeDate?: string | null;
  /** 'YYYY-MM-DD' or null — line reopens on this date (temporary closure) */
  reopenDate?: string | null;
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
}

export interface AppState {
  stations: Record<string, Station>;
  lines: Record<string, Line>;
  transfers?: Record<string, Transfer>;
}

export type EventKind = 'station' | 'line' | 'wpmove' | 'close' | 'reopen';

export interface MapEvent {
  id: string;
  date: string;
  ts: number;
  kind: EventKind;
  title: string;
  detail: string;
  latlng: LatLng;
  lineId?: string;
  stationId?: string;
  waypointId?: string;
  wpEventIndex?: number;
  color: string;
}
