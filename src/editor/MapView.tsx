import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { AppState, ClosureSegment, LatLng, Line, StationStop, WaypointNode } from '../types';
import {
  STEPS, catmullRom, coRunnersByLink, lineElementarySegments, resolveSharedStretch, sameClosureSegment,
  slicePolyline, stationLinesAt, stationNameAt, stretchActiveAt, validStationMoves, wrapLatLng, lineIdentityAt, type ResolvedStretch,
} from '../geo';
import { offsetPolylinePx, parallelSlots } from '../shared';
import { OSM_ATTRIBUTION, OSM_COPYRIGHT_URL, OSM_TILE_ORIGIN } from '../mapTiles';

export type TilesKey = 'osm' | 'carto-dark' | 'esri';

const TILE_PROVIDERS: Record<TilesKey, { url: string; opts: L.TileLayerOptions }> = {
  osm: {
    url: `${OSM_TILE_ORIGIN}/{z}/{x}/{y}.png`,
    opts: { attribution: `<a href="${OSM_COPYRIGHT_URL}">${OSM_ATTRIBUTION}</a>`, crossOrigin: 'anonymous', maxZoom: 19 },
  },
  'carto-dark': {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    opts: { attribution: '&copy; OSM &copy; CARTO', subdomains: 'abcd', maxZoom: 19 },
  },
  esri: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    opts: { attribution: '&copy; Esri', maxZoom: 18 },
  },
};

export interface MapViewProps {
  state: AppState;
  activeLineId: string | null;
  selectedStationId: string | null;
  selectedWaypointId: string | null;
  closureSelection: { stationIds: string[]; segments: ClosureSegment[] } | null;
  /** while set, the user is picking the endpoints of a shared stretch on another line */
  sharedDraft: { hostLineId: string | null; fromNode: string | null } | null;
  editMode: 'station' | 'waypoint' | 'shared';
  tilesKey: TilesKey;
  dark: boolean;
  onMapReady: (map: L.Map) => void;
  onSelectStation: (id: string | null) => void;
  onSelectWaypoint: (id: string | null) => void;
  onToggleClosureStation: (stationId: string) => void;
  onToggleClosureSegment: (segment: ClosureSegment) => void;
  onAddStation: (latlng: LatLng, insertAfter: number) => void;
  onAddWaypoint: (latlng: LatLng, insertAfter: number) => void;
  /** In 'shared' mode the user picks the host line's node where the shared stretch should attach */
  onPickSharedNode: (hostLineId: string, nodeId: string, isStation: boolean) => void;
  /** `origin` = station position before the drag that ended with this commit */
  onDragStation: (id: string, latlng: LatLng, commit: boolean, origin?: LatLng) => void;
  onMoveWaypoint: (lineId: string, wpId: string, latlng: LatLng, commit: boolean) => void;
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

/** Index in line.nodes AFTER which a new node should be inserted (-1 = before start). */
export function findInsertion(map: L.Map, state: AppState, line: Line, P: LatLng): number {
  const valid: { idx: number; pt: LatLng }[] = [];
  line.nodes.forEach((n, i) => {
    if (n.type === 'shared') return;
    const pt = n.type === 'station' ? state.stations[n.id]?.latlng ?? null : n.latlng;
    if (pt) valid.push({ idx: i, pt });
  });
  if (!valid.length) return -1;
  if (valid.length < 2) return valid[0].idx;
  let best = Infinity;
  let bestSeg = 0;
  let bestT = 0;
  const segCount = line.circular ? valid.length : valid.length - 1;
  for (let i = 0; i < segCount; i++) {
    const r = segProject(map, valid[i].pt, valid[(i + 1) % valid.length].pt, P);
    if (r.dist < best) { best = r.dist; bestSeg = i; bestT = r.t; }
  }
  if (!line.circular) {
    const pl = L.latLng(P[0], P[1]);
    const dFirst = pl.distanceTo(L.latLng(valid[0].pt[0], valid[0].pt[1]));
    const dLast = pl.distanceTo(L.latLng(valid[valid.length - 1].pt[0], valid[valid.length - 1].pt[1]));
    if (bestSeg === 0 && bestT < 0.15 && dFirst <= dLast) return -1;
    if (bestSeg === valid.length - 2 && bestT > 0.85 && dLast < dFirst) return valid[valid.length - 1].idx;
    const th = best * 0.7;
    if (dFirst < th && dFirst <= dLast) return -1;
    if (dLast < th && dLast < dFirst) return valid[valid.length - 1].idx;
  }
  return valid[bestSeg].idx;
}

const isDragging = (m: L.Marker) => Boolean((m as unknown as { _dragging?: boolean })._dragging);

interface EditorNode {
  node: StationStop | WaypointNode;
  via: ResolvedStretch | null;
}

/** Expand a line into own nodes + host nodes borrowed through active shared stretches. */
function editorNodes(line: Line, state: AppState): EditorNode[] {
  const out: EditorNode[] = [];
  line.nodes.forEach((n) => {
    if (n.type === 'shared') {
      if (!stretchActiveAt(n, state, Infinity)) return;
      const r = resolveSharedStretch(n, state);
      if (!r) return;
      const slice = r.hostLine.nodes
        .slice(r.members[0].hostIndex, r.members[r.members.length - 1].hostIndex + 1)
        .filter((x): x is StationStop | WaypointNode => x.type === 'station' || x.type === 'waypoint');
      (r.reversed ? slice.reverse() : slice).forEach((x) => {
        if (x.type === 'station' && !state.stations[x.id]) return;
        out.push({ node: x, via: r });
      });
      return;
    }
    if (n.type === 'station' && !state.stations[n.id]) return;
    out.push({ node: n, via: null });
  });
  const dedup: EditorNode[] = [];
  out.forEach((d: EditorNode) => {
    const prev: EditorNode | undefined = dedup[dedup.length - 1];
    if (prev && prev.node.type === 'station' && d.node.type === 'station' && prev.node.id === d.node.id) {
      if (!prev.via) return;
      dedup[dedup.length - 1] = { node: d.node, via: d.via };
      return;
    }
    dedup.push(d);
  });
  return dedup;
}

/**
 * Paths of a line in the editor: one array of latlngs per elementary station link.
 * Links that are shared with other lines are shifted sideways (in map pixels) so the
 * lines run visibly next to each other, blending back into the host alignment at the ends.
 */
function editorLinePaths(
  line: Line,
  state: AppState,
  runnersFor: (host: Line) => Map<string, { line: Line; stretch: ResolvedStretch }[]>,
  trackWidthPx: number,
): LatLng[][] {
  const nodes = editorNodes(line, state);
  const stIdx: number[] = [];
  nodes.forEach((d, i) => { if (d.node.type === 'station') stIdx.push(i); });
  if (stIdx.length < 2) return [];
  const closed = Boolean(line.circular && stIdx.length >= 3);
  const pts = nodes.map((d) => (d.node.type === 'station' ? state.stations[d.node.id].latlng : d.node.latlng));
  const stepMul = line.smooth ? STEPS : 1;
  const full = line.smooth ? catmullRom(pts, closed) : closed ? [...pts, pts[0]] : pts;
  const paths: LatLng[][] = [];
  const sidAt = (i: number) => (nodes[i].node as StationStop).id;
  const segs: { v0: number; v1: number; a: string; b: string; via: ResolvedStretch | null }[] = [];
  for (let i = 0; i < stIdx.length - 1; i++) {
    segs.push({ v0: stIdx[i] * stepMul, v1: stIdx[i + 1] * stepMul, a: sidAt(stIdx[i]), b: sidAt(stIdx[i + 1]), via: nodes[stIdx[i] + 1]?.via ?? null });
  }
  if (closed) segs.push({ v0: stIdx[stIdx.length - 1] * stepMul, v1: full.length - 1, a: sidAt(stIdx[stIdx.length - 1]), b: sidAt(stIdx[0]), via: null });

  segs.forEach((seg) => {
    const sliced = slicePolyline(full, seg.v0, seg.v1);
    if (sliced.length < 2) return;
    let out = sliced;
    if (seg.via) {
      const host = seg.via.hostLine;
      const hostA = seg.via.reversed ? seg.b : seg.a;
      const hostB = seg.via.reversed ? seg.a : seg.b;
      const runners = runnersFor(host).get(`${hostA}>${hostB}`) ?? runnersFor(host).get(`${hostB}>${hostA}`) ?? [];
      const others = runners.filter((r) => r.line.id !== line.id);
      if (others.length) {
        const slots = parallelSlots(others.length, trackWidthPx);
        const isHost = line.id === host.id;
        const idx = isHost ? 0 : others.findIndex((o) => o.line.id === line.id) + 1;
        const dist = slots[Math.max(0, idx)] ?? 0;
        const dir = isHost ? 1 : seg.via.reversed ? -1 : 1;
        // work in zoom-13 pixel space for a stable offset regardless of the current zoom
        const Z = 13;
        const pxPts = sliced.map((ll) => map_project(ll, Z));
        const shifted = offsetPolylinePx(pxPts, dist * Math.pow(2, Z - 12) * 0.9 * dir, 26 * Math.pow(2, Z - 12));
        out = shifted.map((p) => map_unproject(p, Z));
      }
    }
    paths.push(out);
  });
  return paths;
}

// Local copies of the Mercator projection (kept at zoom 13 for pixel-accurate offsets).
function map_project(ll: LatLng, zoom: number): { x: number; y: number } {
  const s = 256 * Math.pow(2, zoom);
  const lat = Math.max(-85.05112878, Math.min(85.05112878, ll[0]));
  const sn = Math.sin((lat * Math.PI) / 180);
  return { x: ((ll[1] + 180) / 360) * s, y: (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * s };
}
function map_unproject(p: { x: number; y: number }, zoom: number): LatLng {
  const s = 256 * Math.pow(2, zoom);
  const lng = (p.x / s) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * p.y) / s;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return [lat, lng];
}

export default function MapView(props: MapViewProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const lineLayers = useRef(new Map<string, L.Polyline>());
  const transferLayers = useRef<L.Polyline[]>([]);
  const wpHistoryLayer = useRef<L.Polyline | null>(null);
  const stHistoryLayer = useRef<L.LayerGroup | null>(null);
  const closureSegGroup = useRef<L.LayerGroup | null>(null);
  const sharedPickGroup = useRef<L.LayerGroup | null>(null);
  const stMarkers = useRef(new Map<string, L.Marker>());
  const wpMarkers = useRef(new Map<string, L.Marker>());
  const previewRef = useRef<L.Polyline | null>(null);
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
      if (p.closureSelection) return;
      if (p.editMode === 'shared') return;
      p.onSelectStation(null);
      p.onSelectWaypoint(null);
      const line = p.activeLineId ? p.state.lines[p.activeLineId] : null;
      if (!line) return;
      const ll = toLL(e.latlng);
      const idx = findInsertion(map, p.state, line, ll);
      if (p.editMode === 'station') p.onAddStation(ll, idx);
      else p.onAddWaypoint(ll, idx);
    });
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      if (draggedMarker.current || propsRef.current.closureSelection) { clearPreview(); return; }
      const p = propsRef.current;
      const line = p.activeLineId ? p.state.lines[p.activeLineId] : null;
      if (!line) { clearPreview(); return; }
      const P = toLL(e.latlng);
      const valid: { idx: number; pt: LatLng }[] = [];
      line.nodes.forEach((n, i) => {
        if (n.type === 'shared') return;
        const pt = n.type === 'station' ? p.state.stations[n.id]?.latlng ?? null : n.latlng;
        if (pt) valid.push({ idx: i, pt });
      });
      const idx = findInsertion(map, p.state, line, P);
      let seg = -1;
      for (let i = 0; i < valid.length; i++) if (valid[i].idx === idx) seg = i;
      const prevPt = seg >= 0 ? valid[seg].pt : null;
      const nextPt = seg >= 0 ? (line.circular ? valid[(seg + 1) % valid.length].pt : valid[seg + 1]?.pt ?? null) : valid[0]?.pt ?? null;
      const segPts: LatLng[] = [];
      if (prevPt) segPts.push(prevPt);
      segPts.push(P);
      if (nextPt) segPts.push(nextPt);
      if (segPts.length < 2) { clearPreview(); return; }
      if (!previewRef.current) {
        previewRef.current = L.polyline(segPts, { color: line.bg, weight: 4, opacity: 0.6, dashArray: '7 5', lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(map);
      } else {
        previewRef.current.setLatLngs(segPts);
        previewRef.current.setStyle({ color: line.bg });
      }
    });
    map.on('mouseout', clearPreview);
    propsRef.current.onMapReady(map);
    const ro = new ResizeObserver(() => map.invalidateSize());
    if (divRef.current) ro.observe(divRef.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      lineLayers.current.clear();
      closureSegGroup.current = null;
      sharedPickGroup.current = null;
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
    else div.style.cursor = props.activeLineId ? 'crosshair' : '';
  }, [props.activeLineId, props.closureSelection]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current) { map.removeLayer(tileRef.current); tileRef.current = null; }
    const p = TILE_PROVIDERS[props.tilesKey];
    tileRef.current = L.tileLayer(p.url, p.opts).addTo(map);
  }, [props.tilesKey]);

  // ---- line polylines (shared stretches expanded, co-running lines drawn side by side) ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    const zoom = map.getZoom();
    const px = (ll: LatLng) => map.project(L.latLng(ll[0], ll[1]), zoom);
    const unpx = (p: L.Point) => map.unproject(p, zoom);
    Object.values(props.state.lines).forEach((line) => {
      seen.add(line.id);
      const active = line.id === props.activeLineId;
      let entry = lineLayers.current.get(line.id);
      if (entry) {
        map.removeLayer(entry);
        lineLayers.current.delete(line.id);
      }
      const paths: LatLng[][] = editorLinePaths(line, props.state, (host) => coRunnersByLink(props.state, host, Infinity), 6);
      if (!paths.length) return;
      const style: L.PolylineOptions = { color: line.bg, weight: active ? 7 : 5, opacity: active ? 1 : 0.85, lineJoin: 'round', lineCap: 'round', interactive: false };
      const pl = L.polyline(paths, style).addTo(map);
      lineLayers.current.set(line.id, pl);
    });
    Array.from(lineLayers.current.entries()).forEach(([id, pl]) => {
      if (!seen.has(id)) { map.removeLayer(pl); lineLayers.current.delete(id); }
    });
    void px; void unpx;
    transferLayers.current.forEach((pl) => map.removeLayer(pl));
    transferLayers.current = [];
    const col = props.dark ? '#ffffff' : '#111111';
    Object.values(props.state.transfers ?? {}).forEach((t) => {
      const s1 = props.state.stations[t.a];
      const s2 = props.state.stations[t.b];
      if (!s1 || !s2) return;
      transferLayers.current.push(L.polyline([s1.latlng, s2.latlng], { color: col, weight: 4, opacity: 0.9, lineCap: 'round', interactive: false }).addTo(map));
    });
  }, [props.state, props.activeLineId, props.dark]);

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
      const circular = Boolean(line.circular && line.nodes.filter((n) => n.type === 'station').length >= 3);
      lineElementarySegments(line, props.state).forEach((seg) => {
        const isSelected = selected.some((s) => sameClosureSegment(s, seg, circular));
        if (isSelected) {
          L.polyline(seg.pts, { color: '#111827', weight: 10, opacity: 0.85, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
          L.polyline(seg.pts, { color: '#f97316', weight: 5.5, opacity: 1, dashArray: '8 6', lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
        }
        const hover = L.polyline(seg.pts, { color: '#f97316', weight: 8, opacity: 0, dashArray: '6 5', lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
        const hit = L.polyline(seg.pts, { color: '#f97316', weight: 20, opacity: 0.01, className: 'closure-seg-hit', interactive: true, bubblingMouseEvents: false }).addTo(group);
        const a = props.state.stations[seg.fromStationId];
        const b = props.state.stations[seg.toStationId];
        hit.bindTooltip(`${a ? stationNameAt(a) : seg.fromStationId} – ${b ? stationNameAt(b) : seg.toStationId} (Line ${line.label}) · ${isSelected ? 'Selected (click to unselect)' : 'Click to select for closure'}`, { sticky: true, direction: 'top', offset: [0, -8], opacity: 0.94 });
        hit.on('mouseover', () => { if (!isSelected) hover.setStyle({ opacity: 0.65 }); });
        hit.on('mouseout', () => hover.setStyle({ opacity: 0 }));
        hit.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          propsRef.current.onToggleClosureSegment({ lineId: seg.lineId, fromStationId: seg.fromStationId, toStationId: seg.toStationId });
        });
      });
    });
  }, [props.state, props.closureSelection]);

  // ---- shared-stretch picker: click two nodes of ANOTHER line to run along it ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (sharedPickGroup.current) {
      map.removeLayer(sharedPickGroup.current);
      sharedPickGroup.current = null;
    }
    const draft = props.sharedDraft;
    if (!draft) return;
    const group = L.layerGroup().addTo(map);
    sharedPickGroup.current = group;
    const host = draft.hostLineId ? props.state.lines[draft.hostLineId] : undefined;
    const activeId = props.activeLineId;

    // Every station / waypoint that can become an endpoint of the stretch
    Object.values(props.state.lines).forEach((line) => {
      if (line.id === activeId) return; // cannot share with itself
      if (host && line.id !== host.id) return; // second pick must be on the same host
      if (line.nodes.some((n) => n.type === 'shared')) return; // nested sharing is not supported
      line.nodes.forEach((n) => {
        if (n.type === 'shared') return;
        const pos = n.type === 'station' ? props.state.stations[n.id]?.latlng : n.latlng;
        if (!pos) return;
        const isFirst = draft.fromNode === n.id;
        const marker = L.circleMarker(pos, {
          radius: isFirst ? 10 : 7,
          color: line.bg,
          weight: 3,
          opacity: 0.95,
          fillColor: isFirst ? line.bg : '#ffffff',
          fillOpacity: isFirst ? 0.9 : 0.85,
          className: 'shared-pick-node',
        }).addTo(group);
        const label = n.type === 'station'
          ? stationNameAt(props.state.stations[n.id])
          : `waypoint ${n.id.slice(-4)}`;
        marker.bindTooltip(
          host
            ? `${label} · Line ${lineIdentityAt(line).label} — click to END the shared stretch here`
            : `${label} · Line ${lineIdentityAt(line).label} — click to START running along this line`,
          { direction: 'top', offset: [0, -6], opacity: 0.95 },
        );
        marker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          propsRef.current.onPickSharedNode(line.id, n.id, n.type === 'station');
        });
      });
    });
  }, [props.state, props.activeLineId, props.sharedDraft]);

  // ---- station markers ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const { stations, lines, transfers } = props.state;
    if (stHistoryLayer.current) { map.removeLayer(stHistoryLayer.current); stHistoryLayer.current = null; }
    const lineOf: Record<string, string[]> = {};
    Object.values(lines).forEach((l) => l.nodes.forEach((n) => { if (n.type === 'station') (lineOf[n.id] ||= []).push(l.id); }));
    const picking = Boolean(props.closureSelection);
    const seen = new Set<string>();
    Object.values(stations).forEach((st) => {
      seen.add(st.id);
      const lids = lineOf[st.id] || [];
      const hasXfer = lids.length > 1 || Boolean(transfers && Object.values(transfers).some((t) => t.a === st.id || t.b === st.id));
      const sel = !picking && st.id === props.selectedStationId;
      const inClosure = Boolean(props.closureSelection?.stationIds.includes(st.id));
      let m = stMarkers.current.get(st.id);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'sdot';
        el.dataset.stationId = st.id;
        m = L.marker(st.latlng, { icon: L.divIcon({ html: el, className: '', iconSize: [18, 18], iconAnchor: [9, 9] }), draggable: true, zIndexOffset: 200 });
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
      // Stations that several lines only pass through via a shared stretch get a gradient
      // ring in those lines' colours and are NOT treated as interchanges.
      const viaLines = stationLinesAt(props.state, st.id, Infinity);
      const sharedOnly = viaLines.length >= 2 && viaLines.some((x) => x.shared);
      const gradient = sharedOnly
        ? `conic-gradient(from -90deg, ${viaLines.map((x, i) => `${x.line.bg} ${(i / viaLines.length) * 100}% ${((i + 1) / viaLines.length) * 100}%`).join(', ')})`
        : '';
      const dot = m.getElement()?.firstElementChild as HTMLElement | undefined;
      if (dot) {
        dot.className = 'sdot' + (hasXfer && !sharedOnly ? ' xfer' : '') + (sharedOnly ? ' shared-ring' : '') + (sel ? ' sel' : '') + (inClosure ? ' closure-sel' : picking ? ' closure-pick' : '');
        if (inClosure) dot.style.borderColor = '';
        else if (sharedOnly) {
          dot.style.border = 'none';
          (dot.style as CSSStyleDeclaration & { background: string }).background = gradient;
        } else dot.style.borderColor = hasXfer ? '' : lines[lids[0]]?.bg || '#888';
      }
      if (draggedMarker.current !== m) {
        if (!m.getLatLng().equals(st.latlng)) m.setLatLng(st.latlng);
        const offset = inClosure ? 700 : sel ? 600 : 200;
        if (m.options.zIndexOffset !== offset) m.setZIndexOffset(offset);
      }
      const latest = stationNameAt(st);
      const name = latest !== st.name ? `${st.name} → ${latest}` : st.name;
      if (picking) m.setTooltipContent(`${name} · ${inClosure ? 'Selected for closure (click to unselect)' : 'Click to select station for closure'}`);
      else m.setTooltipContent(name + (st.openDate ? ' · ' + st.openDate : ' · no date'));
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
  }, [props.state, props.selectedStationId, props.closureSelection]);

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
        const dot = m.getElement()?.firstElementChild as HTMLElement | undefined;
        if (dot) {
          dot.className = 'wpt' + (moved ? ' wpt-moved' : '') + (sel ? ' sel' : '');
          dot.style.borderColor = moved ? line.bg : '#777';
        }
        if (draggedMarker.current !== m && !m.getLatLng().equals(n.latlng)) m.setLatLng(n.latlng);
        m.setTooltipContent(moved ? `Waypoint · ${n.events.length - 1} route change${n.events.length > 2 ? 's' : ''} (click to edit)` : 'Waypoint (drag to move, click for route history)');
        if (sel && moved) {
          wpHistoryLayer.current = L.polyline(n.events.map((ev) => ev.latlng), { color: line.bg, weight: 3, opacity: 0.75, dashArray: '5 5', interactive: false }).addTo(map);
        }
      });
    }
    Array.from(wpMarkers.current.entries()).forEach(([id, m]) => {
      if (!seen.has(id)) { map.removeLayer(m); wpMarkers.current.delete(id); }
    });
  }, [props.state, props.activeLineId, props.selectedWaypointId, props.closureSelection]);

  return <div ref={divRef} className="absolute inset-0" />;
}
