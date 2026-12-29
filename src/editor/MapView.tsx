import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { AppState, ClosureSegment, LatLng, Line, WaypointNode } from '../types';
import {
  allLineNodes, findPermanentClosedEndsAt, HEAD_ID, lineEffectiveDate, lineElementarySegments, lineLinksAt, lineStyleAt,
  sameClosureSegment, stationClosedAt, stationVanishedAt, TAIL_ID,
  stationNameAt, stationPositionAt, stationTrackAngle, stationVisibleAt, transferClosedAt, transferStartedAt, validStationMoves,
  waypointVisibleAt, wpPositionAt, wrapLatLng,
  retiredTracesAt, waypointRetiredAt, waypointRetireTs, isRetiredId, parseDate, ALONG_REF_ZOOM,
} from '../geo';
import { BASEMAPS, noteBasemapTile, OSM_COPYRIGHT_URL, type BasemapId } from '../mapTiles';
import { t as tr } from '../i18n';

/** Editor basemaps (everything from the shared registry except the schematic-only option). */
export type TilesKey = Exclude<BasemapId, 'none'>;

export const TILES_KEYS: { id: TilesKey; label: string }[] = [
  { id: 'esri-light', label: 'Light (no labels)' },
  { id: 'esri-light-labels', label: 'Light + labels' },
  { id: 'esri-dark', label: 'Dark (no labels)' },
  { id: 'esri-dark-labels', label: 'Dark + labels' },
  { id: 'osm', label: 'OSM' },
  { id: 'esri-imagery', label: 'Esri satellite' },
];

function providerOpts(id: TilesKey): L.TileLayerOptions {
  const p = BASEMAPS[id];
  return {
    attribution: p.id === 'osm'
      ? `&copy; <a href="${OSM_COPYRIGHT_URL}">OpenStreetMap</a> contributors`
      : p.attribution,
    subdomains: p.subdomains || 'abc',
    maxZoom: p.maxZoom,
    crossOrigin: true,
  };
}

/** Everything a rectangle on the map covers: whole stations and line waypoints. */
export interface RectSelection {
  stations: string[];
  waypoints: { lineId: string; id: string }[];
}

export interface MapViewProps {
  state: AppState;
  activeLineId: string | null;
  selectedStationId: string | null;
  selectedWaypointId: string | null;
  closureSelection: { stationIds: string[]; segments: ClosureSegment[] } | null;
  editMode: 'station' | 'waypoint';
  /** Node (station or waypoint) the next added point attaches to while a line is being continued. */
  continuationAnchorId?: string | null;
  tilesKey: TilesKey;
  /** Timeline date (ms): the network is drawn as it exists on this day. */
  simT: number;
  onMapReady: (map: L.Map) => void;
  onSelectStation: (id: string | null) => void;
  onSelectWaypoint: (id: string | null) => void;
  onToggleClosureStation: (stationId: string) => void;
  onToggleClosureSegment: (segment: ClosureSegment) => void;
  onAddStation: (latlng: LatLng, insertAfter: number) => void;
  onAddWaypoint: (latlng: LatLng, insertAfter: number) => void;
  /** `origin` = station position before the drag that ended with this commit */
  onDragStation: (id: string, latlng: LatLng, commit: boolean, origin?: LatLng) => void;
  onMoveWaypoint: (lineId: string, wpId: string, latlng: LatLng, commit: boolean) => void;
  /** `S` — drag a rectangle to pick several stations and waypoints at once. */
  selectMode?: boolean;
  rectSelection?: RectSelection | null;
  onRectSelect?: (selection: RectSelection) => void;
}

function segProject(map: L.Map, A: LatLng, B: LatLng, P: LatLng) {
  const z = 13;
  const a = map.project(L.latLng(A[0], A[1]), z);
  const b = map.project(L.latLng(B[0], B[1]), z);
  const p = map.project(L.latLng(P[0], P[1]), z);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return { t, dist: L.latLng(P[0], P[1]).distanceTo(map.unproject(L.point(a.x + t * dx, a.y + t * dy), z)) };
}

/** Unclamped position of P along A→B (0 = A, 1 = B; outside [0,1] = beyond the segment). */
function rawProjectT(map: L.Map, A: LatLng, B: LatLng, P: LatLng): number {
  const z = 13;
  const a = map.project(L.latLng(A[0], A[1]), z);
  const b = map.project(L.latLng(B[0], B[1]), z);
  const p = map.project(L.latLng(P[0], P[1]), z);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  return lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
}

interface EditableNode {
  idx: number;
  pt: LatLng;
  /** True when a `breakFrom` cut precedes this node at `simT` (no segment links the previous node to it). */
  cutBefore: boolean;
}

/**
 * Nodes of `line.nodes` that are live & editable at `simT`: excludes legacy retired waypoints,
 * future branch nodes, and permanently closed tail/head ends so clicking past the last open
 * station cleanly extends from that station instead of snapping onto dead/vanished track.
 */
function editableLineNodes(state: AppState, line: Line, simT?: number): EditableNode[] {
  const closedEnds = simT !== undefined ? findPermanentClosedEndsAt(line, state, simT) : {};
  const minIdx = closedEnds.head ? closedEnds.head.anchorIdx : 0;
  const maxIdx = closedEnds.tail ? closedEnds.tail.anchorIdx : line.nodes.length - 1;
  const collect = (filterByTime: boolean): EditableNode[] => {
    const out: EditableNode[] = [];
    let pendingCut = false;
    line.nodes.forEach((n, i) => {
      if (i < minIdx || i > maxIdx) return;
      const bTs = parseDate(n.breakFrom);
      if (bTs !== null && (simT === undefined || bTs <= simT)) pendingCut = true;
      if (simT !== undefined) {
        const br = parseDate(n.branchFrom);
        if (br !== null && br > simT) return;
      }
      let pt: LatLng | null = null;
      if (n.type === 'station') {
        const st = state.stations[n.id];
        if (!st) return;
        if (filterByTime && simT !== undefined && !stationVisibleAt(st.id, state, simT)) return;
        pt = simT !== undefined ? stationPositionAt(st, simT) : st.latlng;
      } else {
        if (waypointRetireTs(n, state) !== null) return;
        if (filterByTime && simT !== undefined && !waypointVisibleAt(n, simT)) return;
        pt = simT !== undefined ? wpPositionAt(n, simT) : n.latlng;
      }
      if (pt) {
        out.push({ idx: i, pt, cutBefore: out.length > 0 && pendingCut });
        pendingCut = false;
      }
    });
    return out;
  };
  const live = collect(true);
  return live.length ? live : collect(false);
}

/** Index in line.nodes AFTER which a new node should be inserted (-1 = before start). */
export function findInsertion(map: L.Map, state: AppState, line: Line, P: LatLng, simT?: number): number {
  const valid = editableLineNodes(state, line, simT);
  if (!valid.length) return -1;
  if (valid.length < 2) return valid[0].idx;
  const hasCuts = valid.some((v) => v.cutBefore);
  const circular = Boolean(line.circular && !hasCuts);
  let best = Infinity;
  let bestSeg = -1;
  let bestT = 0;
  const segCount = circular ? valid.length : valid.length - 1;
  for (let i = 0; i < segCount; i++) {
    const next = (i + 1) % valid.length;
    if (next > 0 && valid[next].cutBefore) continue; // never snap across a cut link!
    const r = segProject(map, valid[i].pt, valid[next].pt, P);
    if (r.dist < best) { best = r.dist; bestSeg = i; bestT = r.t; }
  }
  const pl = L.latLng(P[0], P[1]);
  if (bestSeg < 0) {
    // Every pair was cut (single-node pieces): attach after the closest node.
    let nearest = valid[0];
    let nd = Infinity;
    for (const v of valid) {
      const d = pl.distanceTo(L.latLng(v.pt[0], v.pt[1]));
      if (d < nd) { nd = d; nearest = v; }
    }
    return nearest.idx;
  }
  if (!circular) {
    const dFirst = pl.distanceTo(L.latLng(valid[0].pt[0], valid[0].pt[1]));
    const dLast = pl.distanceTo(L.latLng(valid[valid.length - 1].pt[0], valid[valid.length - 1].pt[1]));
    const lastLink = valid.length - 2;
    if (bestSeg === 0 && bestT < 0.15 && dFirst <= dLast) return valid[0].idx === 0 ? -1 : valid[0].idx - 1;
    if (bestSeg === lastLink && bestT > 0.85 && dLast < dFirst) return valid[valid.length - 1].idx;
    // Clicked beyond an end of the line: extend it there (e.g. a new waypoint after a station-less tail).
    if (bestSeg === lastLink && !valid[lastLink + 1].cutBefore && rawProjectT(map, valid[lastLink].pt, valid[lastLink + 1].pt, P) > 1 && dLast < dFirst) {
      return valid[valid.length - 1].idx;
    }
    if (bestSeg === 0 && !valid[1].cutBefore && rawProjectT(map, valid[0].pt, valid[1].pt, P) < 0 && dFirst <= dLast) {
      return valid[0].idx === 0 ? -1 : valid[0].idx - 1;
    }
    const th = best * 0.7;
    if (dFirst < th && dFirst <= dLast) return valid[0].idx === 0 ? -1 : valid[0].idx - 1;
    if (dLast < th && dLast < dFirst) return valid[valid.length - 1].idx;
  }
  return valid[bestSeg].idx;
}

const isDragging = (m: L.Marker) => Boolean((m as unknown as { _dragging?: boolean })._dragging);

export default function MapView(props: MapViewProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer[]>([]);
  const linesGroup = useRef<L.LayerGroup | null>(null);
  const transferLayers = useRef<L.Polyline[]>([]);
  const wpHistoryLayer = useRef<L.Polyline | null>(null);
  const stHistoryLayer = useRef<L.LayerGroup | null>(null);
  const closureSegGroup = useRef<L.LayerGroup | null>(null);
  const selLayer = useRef<L.LayerGroup | null>(null);
  const stMarkers = useRef(new Map<string, L.Marker>());
  const wpMarkers = useRef(new Map<string, L.Marker>());
  const previewRef = useRef<L.Polyline | null>(null);
  const [mapZoom, setMapZoom] = useState(4);
  const stationDragOrigin = useRef<{ id: string; latlng: LatLng } | null>(null);
  const draggedMarker = useRef<L.Marker | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const clearPreview = () => {
    if (previewRef.current && mapRef.current) mapRef.current.removeLayer(previewRef.current);
    previewRef.current = null;
  };
  const trackDrag = (marker: L.Marker) => {
    marker.on('dragstart', () => { draggedMarker.current = marker; clearPreview(); });
    marker.on('dragend remove', () => { if (draggedMarker.current === marker) draggedMarker.current = null; });
  };
  const toLL = (ll: L.LatLng): LatLng => wrapLatLng([ll.wrap().lat, ll.wrap().lng]);

  // ---- init / dispose ----
  useEffect(() => {
    const map = L.map(divRef.current!, { center: [48, 12], zoom: 4, zoomControl: true, zoomSnap: 0.5, zoomDelta: 0.5, worldCopyJump: true });
    mapRef.current = map;

    map.on('click', (e: L.LeafletMouseEvent) => {
      const p = propsRef.current;
      if (p.closureSelection || p.selectMode) return;
      p.onSelectStation(null);
      p.onSelectWaypoint(null);
      const line = p.activeLineId ? p.state.lines[p.activeLineId] : null;
      if (!line) return;
      const ll = toLL(e.latlng);
      const idx = findInsertion(map, p.state, line, ll, p.simT);
      if (p.editMode === 'station') p.onAddStation(ll, idx);
      else p.onAddWaypoint(ll, idx);
    });
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      if (draggedMarker.current || propsRef.current.closureSelection) { clearPreview(); return; }
      const p = propsRef.current;
      const line = p.activeLineId ? p.state.lines[p.activeLineId] : null;
      if (!line) { clearPreview(); return; }
      const P = toLL(e.latlng);
      // While extending/continuing from a chosen station/node, the next point attaches straight to it.
      const anchorNode = p.continuationAnchorId ? line.nodes.find((n) => n.id === p.continuationAnchorId) : undefined;
      const anchorPt: LatLng | null = anchorNode
        ? (anchorNode.type === 'station'
          ? (p.state.stations[anchorNode.id] ? stationPositionAt(p.state.stations[anchorNode.id], p.simT) : null)
          : wpPositionAt(anchorNode, p.simT))
        : null;
      const segPts: LatLng[] = [];
      if (anchorPt) {
        segPts.push(anchorPt, P);
      } else {
        const valid = editableLineNodes(p.state, line, p.simT);
        const idx = findInsertion(map, p.state, line, P, p.simT);
        const circular = Boolean(line.circular && !valid.some((v) => v.cutBefore));
        let seg = -1;
        for (let i = 0; i < valid.length; i++) if (valid[i].idx === idx) seg = i;
        const prevPt = seg >= 0 ? valid[seg].pt : null;
        let nextPt: LatLng | null = null;
        if (seg >= 0) {
          const next = circular ? valid[(seg + 1) % valid.length] : valid[seg + 1];
          if (next && !next.cutBefore) nextPt = next.pt;
        } else if (valid.length) {
          nextPt = valid[0].pt;
        }
        if (prevPt) segPts.push(prevPt);
        segPts.push(P);
        if (nextPt) segPts.push(nextPt);
      }
      if (segPts.length < 2) { clearPreview(); return; }
      if (!previewRef.current) {
        previewRef.current = L.polyline(segPts, { color: line.bg, weight: 4, opacity: 0.6, dashArray: '7 5', lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(map);
      } else {
        previewRef.current.setLatLngs(segPts);
        previewRef.current.setStyle({ color: line.bg });
      }
    });
    // Rectangle selection: drag a box, everything inside it gets picked.
    let rectStart: L.LatLng | null = null;
    let rect: L.Rectangle | null = null;
    const pickIn = (bounds: L.LatLngBounds): RectSelection => {
      const p = propsRef.current;
      const stations: string[] = [];
      Object.values(p.state.stations).forEach((st) => {
        if (!stationVisibleAt(st.id, p.state, p.simT)) return;
        const pos = stationPositionAt(st, p.simT);
        if (pos && bounds.contains(L.latLng(pos[0], pos[1]))) stations.push(st.id);
      });
      const waypoints: { lineId: string; id: string }[] = [];
      Object.values(p.state.lines).forEach((line) => {
        line.nodes.forEach((node) => {
          if (node.type !== 'waypoint') return;
          const n = node as WaypointNode;
          if (!waypointVisibleAt(n, p.simT)) return;
          const pos = wpPositionAt(n, p.simT);
          if (pos && bounds.contains(L.latLng(pos[0], pos[1]))) waypoints.push({ lineId: line.id, id: n.id });
        });
      });
      return { stations, waypoints };
    };
    map.on('mousedown', (e: L.LeafletMouseEvent) => {
      if (!propsRef.current.selectMode || !propsRef.current.onRectSelect) return;
      if (e.originalEvent.button !== 0) return;
      L.DomEvent.stop(e.originalEvent);
      rectStart = e.latlng;
      clearPreview();
      rect = L.rectangle(L.latLngBounds(e.latlng, e.latlng), { color: '#0b5fd1', weight: 1.5, fillColor: '#0b5fd1', fillOpacity: 0.12, interactive: false }).addTo(map);
    });
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      if (!rect || !rectStart) return;
      rect.setBounds(L.latLngBounds(rectStart, e.latlng));
    });
    const finishRect = (e: L.LeafletMouseEvent) => {
      if (!rect || !rectStart) return;
      const bounds = L.latLngBounds(rectStart, e.latlng);
      map.removeLayer(rect);
      rect = null;
      rectStart = null;
      propsRef.current.onRectSelect?.(pickIn(bounds));
    };
    map.on('mouseup', finishRect);
    map.on('mouseout', finishRect);
    map.on('mouseout', clearPreview);
    setMapZoom(map.getZoom());
    map.on('zoom', () => setMapZoom(map.getZoom()));
    propsRef.current.onMapReady(map);
    const ro = new ResizeObserver(() => map.invalidateSize());
    if (divRef.current) ro.observe(divRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = [];
      linesGroup.current = null;
      closureSegGroup.current = null;
      transferLayers.current = [];
      wpHistoryLayer.current = null;
      stHistoryLayer.current = null;
      stMarkers.current.clear();
      wpMarkers.current.clear();
      previewRef.current = null;
      draggedMarker.current = null;
      stationDragOrigin.current = null;
    };
  }, []);

  useEffect(() => {
    const div = divRef.current;
    if (!div) return;
    if (props.closureSelection) { clearPreview(); div.style.cursor = ''; }
    else div.style.cursor = props.selectMode ? 'crosshair' : props.activeLineId ? 'crosshair' : '';
  }, [props.activeLineId, props.closureSelection, props.selectMode]);

  // While picking a rectangle the map must not pan under the pointer.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (props.selectMode) map.dragging.disable();
    else map.dragging.enable();
  }, [props.selectMode]);

  // What the rectangle picked: a ring around every station and waypoint in it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    selLayer.current?.remove();
    const group = L.layerGroup().addTo(map);
    selLayer.current = group;
    const sel = props.rectSelection;
    if (!sel) return;
    sel.stations.forEach((id) => {
      const st = props.state.stations[id];
      if (!st) return;
      const pos = stationPositionAt(st, props.simT);
      if (!pos) return;
      L.circleMarker(L.latLng(pos[0], pos[1]), { radius: 14, color: '#0b5fd1', weight: 3, fillOpacity: 0, interactive: false }).addTo(group);
    });
    sel.waypoints.forEach(({ lineId, id }) => {
      const node = props.state.lines[lineId]?.nodes.find((n) => n.id === id && n.type === 'waypoint') as WaypointNode | undefined;
      if (!node) return;
      const pos = wpPositionAt(node, props.simT);
      if (!pos) return;
      L.circleMarker(L.latLng(pos[0], pos[1]), { radius: 10, color: '#0b5fd1', weight: 3, fillOpacity: 0, interactive: false }).addTo(group);
    });
  }, [props.rectSelection, props.state, props.simT]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    tileRef.current.forEach((layer) => map.removeLayer(layer));
    tileRef.current = [];
    // 'No basemap' in the animation falls back to the pale one here: the editor always needs
    // something to draw on.
    const key = (BASEMAPS[props.tilesKey]?.url ? props.tilesKey : 'esri-light') as TilesKey;
    const provider = BASEMAPS[key];
    const urls = [provider.url, provider.labelUrl].filter((u): u is string => Boolean(u));
    urls.forEach((url, index) => {
      const layer = L.tileLayer(url, providerOpts(key)).addTo(map);
      // Report tile failures so the app can fall back to a working basemap.
      layer.on('tileload', () => noteBasemapTile(provider.id, true));
      layer.on('tileerror', () => noteBasemapTile(provider.id, false));
      if (index > 0) layer.bringToFront();
      tileRef.current.push(layer);
    });
  }, [props.tilesKey]);

  // ---- line polylines & transfers ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    // Rebuilt on every change: cheap, and it keeps the drawing in step with the Timeline date.
    const t = props.simT;
    const group = linesGroup.current ?? (linesGroup.current = L.layerGroup().addTo(map));
    group.clearLayers();
    Object.values(props.state.lines).forEach((base) => {
      if (base.nodes.length < 2 && !(base.retiredBranches?.length)) return;
      const opening = lineEffectiveDate(base, props.state);
      // Before the line opens neither its stations nor the waypoint silhouette exist on the map.
      if (opening !== null && opening > t) return;
      const line = { ...base, ...lineStyleAt(base, t) };
      const active = line.id === props.activeLineId;
      // grey trace of an open end that was closed for good and continued from the last open station
      retiredTracesAt(base, props.state, t).forEach((tr) => {
        L.polyline(tr.pts, { color: '#8a8f98', weight: active ? 5 : 4, opacity: 0.7 * tr.opacity, dashArray: '2 7', lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group);
      });
      const style = line.lineStyle ?? 'solid';
      const w = active ? 7 : 5;
      const op = active ? 1 : 0.85;
      // Map content keeps its own colours: the app theme never recolours the track.
      const innerCol = '#ffffff';
      // Dash lengths follow the map scale (anchored at city zoom ~14.2), not the stroke width,
      // so the pattern stays compact and glued to the track.
      const zScale = Math.max(0.3, Math.min(3, Math.pow(2, mapZoom - 14.2)));
      const dash = (...parts: number[]) => parts.map((n) => Math.max(0.5, n * zScale)).join(' ');
      const openLinks: LatLng[][] = [];
      // Parallel stretches are a screen distance: convert it with the zoom the editor draws at.
      lineLinksAt(base, props.state, t, Math.pow(2, mapZoom - ALONG_REF_ZOOM)).forEach((link) => {
        if (link.pts.length < 2) return;
        if (link.closed) {
          // closed section: grey, dashed (it is still there on this date)
          L.polyline(link.pts, { color: '#8a8f98', weight: active ? 5 : 4, opacity: 0.7, dashArray: '2 7', lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group);
        } else {
          openLinks.push(link.pts);
        }
      });
      if (openLinks.length) {
        // Draw all outer strokes of the line first, then inner cores so joints are seamless.
        openLinks.forEach((pts) => {
          if (style === 'solid') {
            L.polyline(pts, { color: line.bg, weight: w, opacity: op, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group);
          } else if (style === 'dashed') {
            L.polyline(pts, { color: line.bg, weight: w, opacity: op, dashArray: dash(11, 7.5), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
          } else if (style === 'dotted') {
            L.polyline(pts, { color: line.bg, weight: w, opacity: op, dashArray: dash(4, 5), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
          } else if (style === 'dashdot') {
            L.polyline(pts, { color: line.bg, weight: w, opacity: op, dashArray: dash(12, 5.5, 3.5, 5.5), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
          } else if (style === 'hollow' || style === 'rail') {
            L.polyline(pts, { color: line.bg, weight: w * 1.32, opacity: op, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group);
          } else if (style === 'double-dashed') {
            L.polyline(pts, { color: line.bg, weight: w * 1.32, opacity: op, dashArray: dash(11, 7), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
          }
        });
        if (style === 'hollow' || style === 'rail' || style === 'double-dashed') {
          openLinks.forEach((pts) => {
            if (style === 'hollow') {
              L.polyline(pts, { color: innerCol, weight: w * 0.56, opacity: 1, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(group);
            } else if (style === 'rail') {
              L.polyline(pts, { color: innerCol, weight: w * 0.6, opacity: 1, dashArray: dash(9, 9), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
            } else if (style === 'double-dashed') {
              L.polyline(pts, { color: innerCol, weight: w * 0.56, opacity: 1, dashArray: dash(11, 7), lineJoin: 'round', lineCap: 'butt', interactive: false }).addTo(group);
            }
          });
        }
      }
    });
    transferLayers.current.forEach((pl) => map.removeLayer(pl));
    transferLayers.current = [];
    const col = '#111111';
    Object.values(props.state.transfers ?? {}).forEach((tr) => {
      if (!transferStartedAt(tr, props.state, t)) return;
      const s1 = props.state.stations[tr.a];
      const s2 = props.state.stations[tr.b];
      if (!s1 || !s2) return;
      const closed = transferClosedAt(tr, props.state, t) || stationClosedAt(tr.a, props.state, t) || stationClosedAt(tr.b, props.state, t);
      transferLayers.current.push(L.polyline([stationPositionAt(s1, t), stationPositionAt(s2, t)], {
        color: closed ? '#8a8f98' : col, weight: 4, opacity: closed ? 0.55 : 0.9,
        dashArray: closed ? '2 7' : undefined, lineCap: 'round', interactive: false,
      }).addTo(map));
    });
  }, [props.state, props.activeLineId, props.simT, mapZoom]);

  // ---- clickable track segments for the closure picker ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!props.closureSelection) {
      closureSegGroup.current?.clearLayers();
      return;
    }
    if (!closureSegGroup.current) closureSegGroup.current = L.layerGroup().addTo(map);
    const group = closureSegGroup.current;
    group.clearLayers();
    const selected = props.closureSelection.segments;
    Object.values(props.state.lines).forEach((line) => {
      const opening = lineEffectiveDate(line, props.state);
      if (opening !== null && opening > props.simT) return;
      const circular = Boolean(line.circular && line.nodes.filter((n) => n.type === 'station').length >= 3);
      lineElementarySegments(line, props.state, props.simT).forEach((seg) => {
        const isSelected = selected.some((s) => sameClosureSegment(s, seg, circular));
        if (isSelected) {
          L.polyline(seg.pts, { color: '#111827', weight: 10, opacity: 0.85, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
          L.polyline(seg.pts, { color: '#f97316', weight: 5.5, opacity: 1, dashArray: '8 6', lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
        }
        const hover = L.polyline(seg.pts, { color: '#f97316', weight: 8, opacity: 0, dashArray: '6 5', lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
        const hit = L.polyline(seg.pts, { color: '#f97316', weight: 20, opacity: 0.01, className: 'closure-seg-hit', interactive: true, bubblingMouseEvents: false }).addTo(group);
        const a = props.state.stations[seg.fromStationId];
        const b = props.state.stations[seg.toStationId];
        const endName = (id: string, st: { name: string } | undefined) => id === HEAD_ID ? 'start of line' : id === TAIL_ID || isRetiredId(id) ? 'end of line' : st ? stationNameAt(st as Parameters<typeof stationNameAt>[0]) : id;
        hit.bindTooltip(`${endName(seg.fromStationId, a)} – ${endName(seg.toStationId, b)} (Line ${line.label}) · ${isSelected ? tr('Selected (click to unselect)') : tr('Click to select for closure')}`, { sticky: true, direction: 'top', offset: [0, -8], opacity: 0.94 });
        hit.on('mouseover', () => { if (!isSelected) hover.setStyle({ opacity: 0.65 }); });
        hit.on('mouseout', () => hover.setStyle({ opacity: 0 }));
        hit.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          propsRef.current.onToggleClosureSegment({ lineId: seg.lineId, fromStationId: seg.fromStationId, toStationId: seg.toStationId });
        });
      });
    });
  }, [props.state, props.closureSelection, props.simT]);

  // ---- station markers ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const { stations, lines, transfers } = props.state;
    const t = props.simT;
    if (stHistoryLayer.current) { map.removeLayer(stHistoryLayer.current); stHistoryLayer.current = null; }
    const lineOf: Record<string, string[]> = {};
    Object.values(lines).forEach((l) => allLineNodes(l).forEach((n) => { if (n.type === 'station') (lineOf[n.id] ||= []).push(l.id); }));
    const picking = Boolean(props.closureSelection);
    const seen = new Set<string>();
    Object.values(stations).forEach((st) => {
      if (!stationVisibleAt(st.id, props.state, t)) return; // not built yet on this date
      if (!picking && stationVanishedAt(st.id, props.state, t)) return; // permanently vanished on this date
      seen.add(st.id);
      const pos = stationPositionAt(st, t);
      const closed = stationClosedAt(st.id, props.state, t);
      const lids = lineOf[st.id] || [];
      const hasXfer = lids.length > 1 || Boolean(transfers && Object.values(transfers).some((tr) => tr.a === st.id || tr.b === st.id));
      const sel = !picking && st.id === props.selectedStationId;
      const inClosure = Boolean(props.closureSelection?.stationIds.includes(st.id));
      let m = stMarkers.current.get(st.id);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'sdot';
        el.dataset.stationId = st.id;
        m = L.marker(pos, { icon: L.divIcon({ html: el, className: '', iconSize: [18, 18], iconAnchor: [9, 9] }), draggable: true, zIndexOffset: 200 });
        trackDrag(m);
        m.on('dragstart', () => { stationDragOrigin.current = { id: st.id, latlng: propsRef.current.state.stations[st.id]?.latlng ?? st.latlng }; });
        m.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          if (propsRef.current.closureSelection) { propsRef.current.onToggleClosureStation(st.id); return; }
          propsRef.current.onSelectWaypoint(null);
          propsRef.current.onSelectStation(st.id);
        });
        m.on('drag', (ev) => {
          if (propsRef.current.closureSelection) return;
          propsRef.current.onDragStation(st.id, toLL((ev.target as L.Marker).getLatLng()), false);
        });
        m.on('dragend', (ev) => {
          if (propsRef.current.closureSelection) return;
          const origin = stationDragOrigin.current;
          propsRef.current.onDragStation(st.id, toLL((ev.target as L.Marker).getLatLng()), true, origin && origin.id === st.id ? origin.latlng : undefined);
          stationDragOrigin.current = null;
        });
        m.bindTooltip('', { direction: 'top', offset: [0, -10], opacity: 0.92 });
        m.addTo(map);
        stMarkers.current.set(st.id, m);
      }
      if (picking) m.dragging?.disable();
      else m.dragging?.enable();
      const dot = m.getElement()?.firstElementChild as HTMLElement | undefined;
      if (dot) {
        const lineCol = lineStyleAt(lines[lids[0]] ?? { bg: '#888' } as Line, t).bg;
        const isOneWay = st.oneWay === 'forward' || st.oneWay === 'backward';
        dot.className = 'sdot' + (isOneWay ? ' oneway' : '') + (hasXfer ? ' xfer' : '') + (sel ? ' sel' : '') + (inClosure ? ' closure-sel' : picking ? ' closure-pick' : '');
        dot.style.opacity = closed && !inClosure ? '0.55' : '';
        if (isOneWay) {
          dot.style.borderColor = '';
          const baseRad = stationTrackAngle(props.state, st.id, t);
          const deg = ((st.oneWay === 'backward' ? baseRad + Math.PI : baseRad) * 180) / Math.PI;
          const fill = inClosure ? '#f97316' : closed ? '#e6e7ea' : '#ffffff';
          const stroke = inClosure ? '#111827' : closed ? '#8a8f98' : hasXfer ? '#111111' : lineCol;
          const arrowCol = inClosure ? '#ffffff' : closed ? '#8a8f98' : stroke;
          const outerRing = hasXfer && !closed && !inClosure
            ? `<path d="M 0 8.3 A 8.3 8.3 0 1 1 0 -8.3 Q 6.5 -8.3 12.6 0 Q 6.5 8.3 0 8.3 Z" fill="none" stroke="${stroke}" stroke-width="2" />`
            : '';
          const innerStroke = hasXfer && !closed && !inClosure ? '#ffffff' : stroke;
          dot.innerHTML =
            `<svg viewBox="-14 -14 28 28" width="24" height="24" style="display:block;overflow:visible;transform:rotate(${deg.toFixed(1)}deg)">` +
            `<path d="M 0 6.5 A 6.5 6.5 0 1 1 0 -6.5 Q 5.1 -6.5 10.1 0 Q 5.1 6.5 0 6.5 Z" fill="${fill}" stroke="${innerStroke}" stroke-width="2.6" />` +
            outerRing +
            `<path d="M -1.8 -2.9 L 4.2 0 L -1.8 2.9 L -0.4 0 Z" fill="${arrowCol}" />` +
            `</svg>`;
        } else {
          if (dot.innerHTML) dot.innerHTML = '';
          dot.style.borderColor = closed ? '#8a8f98' : inClosure || hasXfer ? '' : lineCol;
        }
      }
      if (draggedMarker.current !== m) {
        if (!m.getLatLng().equals(pos)) m.setLatLng(pos);
        const offset = inClosure ? 700 : sel ? 600 : 200;
        if (m.options.zIndexOffset !== offset) m.setZIndexOffset(offset);
      }
      const latest = stationNameAt(st);
      const name = latest !== st.name ? `${st.name} → ${latest}` : st.name;
      const oneWayHint = st.oneWay ? ` · one-way ${st.oneWay === 'backward' ? '←' : '→'}` : '';
      if (picking) m.setTooltipContent(`${name} · ${inClosure ? tr('Selected for closure (click to unselect)') : tr('Click to select station for closure')}`);
      else m.setTooltipContent(name + (st.openDate ? ' · ' + st.openDate : ' · ' + tr('no date')) + oneWayHint);
    });
    // Trail of the selected station's recorded positions
    const selSt = props.selectedStationId ? stations[props.selectedStationId] : undefined;
    const selMoves = selSt ? validStationMoves(selSt) : [];
    if (!picking && selSt && selMoves.length > 1) {
      const group = L.layerGroup();
      const color = lines[(lineOf[selSt.id] ?? [])[0]]?.bg || '#888';
      L.polyline(selMoves.map((mv) => mv.latlng), { color, weight: 2, opacity: 0.75, dashArray: '4 5', interactive: false }).addTo(group);
      selMoves.slice(0, -1).forEach((mv) => L.circleMarker(mv.latlng, { radius: 5, color, weight: 2, opacity: 0.85, dashArray: '3 3', fillColor: '#ffffff', fillOpacity: 0.9, interactive: false }).addTo(group));
      group.addTo(map);
      stHistoryLayer.current = group;
    }
    Array.from(stMarkers.current.entries()).forEach(([id, m]) => {
      if (!seen.has(id)) { map.removeLayer(m); stMarkers.current.delete(id); }
    });
  }, [props.state, props.selectedStationId, props.closureSelection, props.simT]);

  // ---- waypoint markers (active line only) ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (wpHistoryLayer.current) { map.removeLayer(wpHistoryLayer.current); wpHistoryLayer.current = null; }
    const seen = new Set<string>();
    const activeId = props.closureSelection ? null : props.activeLineId;
    const line = activeId ? props.state.lines[activeId] : null;
    if (activeId && line) {
      line.nodes.forEach((n) => {
        if (n.type !== 'waypoint') return;
        if (waypointRetiredAt(n, props.state, props.simT)) return; // legacy retired waypoint: hidden after closure
        seen.add(n.id);
        const sel = n.id === props.selectedWaypointId;
        const moved = n.events.length > 1;
        let m = wpMarkers.current.get(n.id);
        if (!m) {
          const el = document.createElement('div');
          el.className = 'wpt';
          m = L.marker(n.latlng, { icon: L.divIcon({ html: el, className: '', iconSize: [14, 14], iconAnchor: [7, 7] }), draggable: true, zIndexOffset: 250 });
          trackDrag(m);
          m.on('drag', (ev) => propsRef.current.onMoveWaypoint(activeId, n.id, toLL((ev.target as L.Marker).getLatLng()), false));
          m.on('dragend', (ev) => {
            propsRef.current.onMoveWaypoint(activeId, n.id, toLL((ev.target as L.Marker).getLatLng()), true);
            propsRef.current.onSelectStation(null);
            propsRef.current.onSelectWaypoint(n.id);
          });
          m.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            if (isDragging(m as L.Marker)) return;
            propsRef.current.onSelectStation(null);
            propsRef.current.onSelectWaypoint(n.id);
          });
          m.bindTooltip('', { direction: 'top', offset: [0, -8], opacity: 0.9 });
          m.addTo(map);
          wpMarkers.current.set(n.id, m);
        }
        const branchTs = parseDate(n.branchFrom);
        const present = waypointVisibleAt(n, props.simT) && !waypointRetiredAt(n, props.state, props.simT) && (branchTs === null || branchTs <= props.simT);
        const appears = n.events[0]?.date;
        const dot = m.getElement()?.firstElementChild as HTMLElement | undefined;
        if (dot) {
          dot.className = 'wpt' + (moved ? ' wpt-moved' : '') + (sel ? ' sel' : '');
          dot.style.borderColor = moved ? line.bg : '#777';
          dot.style.opacity = present ? '' : '0.4'; // not built yet on the Timeline date
        }
        const wpPos = wpPositionAt(n, props.simT);
        if (draggedMarker.current !== m && !m.getLatLng().equals(wpPos)) m.setLatLng(wpPos);
        const base = moved ? `Waypoint · ${n.events.length - 1} route change${n.events.length > 2 ? 's' : ''} (click to edit)` : tr('Waypoint (drag to move, click for route history)');
        m.setTooltipContent(appears ? `${base} · appears ${appears}${present ? '' : ' (not yet)'}` : base);
        if (sel && moved) {
          wpHistoryLayer.current = L.polyline(n.events.map((ev) => ev.latlng), { color: line.bg, weight: 3, opacity: 0.75, dashArray: '5 5', interactive: false }).addTo(map);
        }
      });
    }
    Array.from(wpMarkers.current.entries()).forEach(([id, m]) => {
      if (!seen.has(id)) { map.removeLayer(m); wpMarkers.current.delete(id); }
    });
  }, [props.state, props.activeLineId, props.selectedWaypointId, props.closureSelection, props.simT]);

  return <div ref={divRef} className="absolute inset-0" />;
}
