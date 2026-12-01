import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { AppState, LatLng, Line } from '../types';
import { linePath, wrapLatLng } from '../geo';

export type TilesKey = 'osm' | 'esri-dark' | 'esri';

const TILE_PROVIDERS: Record<TilesKey, { url: string; opts: L.TileLayerOptions }> = {
  osm: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    opts: { attribution: '&copy; OSM', maxZoom: 19 },
  },
  'esri-dark': {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    opts: { attribution: '&copy; Esri &copy; OSM', maxZoom: 18 },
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
  editMode: 'station' | 'waypoint';
  tilesKey: TilesKey;
  dark: boolean;
  onMapReady: (map: L.Map) => void;
  onSelectStation: (id: string | null) => void;
  onSelectWaypoint: (id: string | null) => void;
  onAddStation: (latlng: LatLng, insertAfter: number) => void;
  onAddWaypoint: (latlng: LatLng, insertAfter: number) => void;
  onDragStation: (id: string, latlng: LatLng) => void;
  onMoveWaypoint: (
    lineId: string,
    wpId: string,
    latlng: LatLng,
    commit: boolean,
    from?: LatLng | null,
  ) => void;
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
  const qLL = map.unproject(L.point(a.x + t * dx, a.y + t * dy), z);
  return { t, dist: L.latLng(P[0], P[1]).distanceTo(qLL) };
}

/** Index in line.nodes AFTER which a new node should be inserted (-1 = before start). */
export function findInsertion(map: L.Map, state: AppState, line: Line, P: LatLng): number {
  const valid: { idx: number; pt: LatLng }[] = [];
  line.nodes.forEach((n, i) => {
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
    const a = valid[i];
    const b = valid[(i + 1) % valid.length];
    const r = segProject(map, a.pt, b.pt, P);
    if (r.dist < best) {
      best = r.dist;
      bestSeg = i;
      bestT = r.t;
    }
  }
  if (!line.circular) {
    const pl = L.latLng(P[0], P[1]);
    const dFirst = pl.distanceTo(L.latLng(valid[0].pt[0], valid[0].pt[1]));
    const dLast = pl.distanceTo(
      L.latLng(valid[valid.length - 1].pt[0], valid[valid.length - 1].pt[1]),
    );
    if (bestSeg === 0 && bestT < 0.15 && dFirst <= dLast) return -1;
    if (bestSeg === valid.length - 2 && bestT > 0.85 && dLast < dFirst) {
      return valid[valid.length - 1].idx;
    }
    const th = best * 0.7;
    if (dFirst < th && dFirst <= dLast) return -1;
    if (dLast < th && dLast < dFirst) return valid[valid.length - 1].idx;
  }
  return valid[bestSeg].idx;
}

/** True while the marker's native Leaflet drag is in progress. */
const isDragging = (m: L.Marker) => {
  const d = (m as unknown as { _draggable?: { moving?: () => boolean } })._draggable;
  return Boolean(d && typeof d.moving === 'function' && d.moving());
};

export default function MapView(props: MapViewProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const lineLayers = useRef(new Map<string, { glow: L.Polyline; main: L.Polyline }>());
  const transferLayers = useRef<L.Polyline[]>([]);
  const wpHistoryLayer = useRef<L.Polyline | null>(null);
  const stMarkers = useRef(new Map<string, L.Marker>());
  const wpMarkers = useRef(new Map<string, L.Marker>());
  const previewRef = useRef<L.Polyline | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const clearPreview = () => {
    if (previewRef.current && mapRef.current) {
      mapRef.current.removeLayer(previewRef.current);
    }
    previewRef.current = null;
  };

  // ---- init / dispose ----
  useEffect(() => {
    const map = L.map(divRef.current!, {
      center: [48, 12],
      zoom: 4,
      zoomControl: true,
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      worldCopyJump: true,
    });
    mapRef.current = map;

    map.on('click', (e: L.LeafletMouseEvent) => {
      const p = propsRef.current;
      p.onSelectStation(null);
      p.onSelectWaypoint(null);
      if (!p.activeLineId) return;
      const line = p.state.lines[p.activeLineId];
      if (!line) return;
      const wrapped = e.latlng.wrap();
      const ll: LatLng = wrapLatLng([wrapped.lat, wrapped.lng]);
      const idx = findInsertion(map, p.state, line, ll);
      if (p.editMode === 'station') p.onAddStation(ll, idx);
      else p.onAddWaypoint(ll, idx);
    });

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      const p = propsRef.current;
      const line = p.activeLineId ? p.state.lines[p.activeLineId] : null;
      if (!line) {
        clearPreview();
        return;
      }
      const pts = linePath(line, p.state);
      if (pts.length < 2) {
        clearPreview();
        return;
      }
      const wrapped = e.latlng.wrap();
      const P: LatLng = wrapLatLng([wrapped.lat, wrapped.lng]);
      const idx = findInsertion(map, p.state, line, P);
      const valid: { idx: number; pt: LatLng }[] = [];
      line.nodes.forEach((n, i) => {
        const pt = n.type === 'station' ? p.state.stations[n.id]?.latlng ?? null : n.latlng;
        if (pt) valid.push({ idx: i, pt });
      });
      let seg = -1;
      for (let i = 0; i < valid.length; i++) if (valid[i].idx === idx) seg = i;
      const prevPt = seg >= 0 ? valid[seg].pt : null;
      const nextPt =
        seg >= 0
          ? line.circular
            ? valid[(seg + 1) % valid.length].pt
            : valid[seg + 1]?.pt ?? null
          : valid[0]?.pt ?? null;
      const segPts: LatLng[] = [];
      if (prevPt) segPts.push(prevPt);
      segPts.push(P);
      if (nextPt) segPts.push(nextPt);
      if (segPts.length < 2) {
        clearPreview();
        return;
      }
      if (!previewRef.current) {
        previewRef.current = L.polyline(segPts, {
          color: line.bg,
          weight: 4,
          opacity: 0.6,
          dashArray: '7 5',
          lineJoin: 'round',
          lineCap: 'round',
          interactive: false,
        }).addTo(map);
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
      transferLayers.current = [];
      wpHistoryLayer.current = null;
      stMarkers.current.clear();
      wpMarkers.current.clear();
      previewRef.current = null;
    };
  }, []);

  // ---- cursor ----
  useEffect(() => {
    const div = divRef.current;
    if (div) div.style.cursor = props.activeLineId ? 'crosshair' : '';
  }, [props.activeLineId]);

  // ---- tiles ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileRef.current) {
      map.removeLayer(tileRef.current);
      tileRef.current = null;
    }
    const p = TILE_PROVIDERS[props.tilesKey];
    tileRef.current = L.tileLayer(p.url, p.opts).addTo(map);
  }, [props.tilesKey]);

  // ---- line polylines & transfers ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    Object.values(props.state.lines).forEach((line) => {
      seen.add(line.id);
      const pts = linePath(line, props.state);
      const isActive = line.id === props.activeLineId;
      let entry = lineLayers.current.get(line.id);
      if (pts.length < 2) {
        if (entry) {
          map.removeLayer(entry.glow);
          map.removeLayer(entry.main);
          lineLayers.current.delete(line.id);
        }
        return;
      }
      if (!entry) {
        const glow = L.polyline(pts, {
          color: line.bg,
          weight: 12,
          opacity: 0.15,
          lineJoin: 'round',
          lineCap: 'round',
          interactive: false,
        }).addTo(map);
        const main = L.polyline(pts, {
          color: line.bg,
          weight: isActive ? 7 : 5,
          opacity: isActive ? 1 : 0.85,
          lineJoin: 'round',
          lineCap: 'round',
          interactive: false,
        }).addTo(map);
        lineLayers.current.set(line.id, { glow, main });
      } else {
        entry.glow.setLatLngs(pts);
        entry.glow.setStyle({ color: line.bg });
        entry.main.setLatLngs(pts);
        entry.main.setStyle({
          color: line.bg,
          weight: isActive ? 7 : 5,
          opacity: isActive ? 1 : 0.85,
        });
      }
    });
    Array.from(lineLayers.current.entries()).forEach(([id, e]) => {
      if (!seen.has(id)) {
        map.removeLayer(e.glow);
        map.removeLayer(e.main);
        lineLayers.current.delete(id);
      }
    });

    // Transfers
    transferLayers.current.forEach((pl) => map.removeLayer(pl));
    transferLayers.current = [];
    if (props.state.transfers) {
      const col = props.dark ? '#ffffff' : '#111111';
      Object.values(props.state.transfers).forEach((t) => {
        const s1 = props.state.stations[t.a];
        const s2 = props.state.stations[t.b];
        if (!s1 || !s2) return;
        const pl = L.polyline([s1.latlng, s2.latlng], {
          color: col,
          weight: 4,
          opacity: 0.9,
          lineCap: 'round',
          interactive: false,
        }).addTo(map);
        transferLayers.current.push(pl);
      });
    }
  }, [props.state, props.activeLineId, props.dark]);

  // ---- station markers ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const { stations, lines, transfers } = props.state;
    const lineOf: Record<string, string[]> = {};
    Object.values(lines).forEach((l) =>
      l.nodes.forEach((n) => {
        if (n.type === 'station') (lineOf[n.id] ||= []).push(l.id);
      }),
    );
    const seen = new Set<string>();
    Object.values(stations).forEach((st) => {
      seen.add(st.id);
      const lids = lineOf[st.id] || [];
      const hasXfer =
        lids.length > 1 ||
        Boolean(transfers && Object.values(transfers).some((t) => t.a === st.id || t.b === st.id));
      const sel = st.id === props.selectedStationId;
      let m = stMarkers.current.get(st.id);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'sdot';
        const icon = L.divIcon({
          html: el,
          className: '',
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        });
        m = L.marker(st.latlng, { icon, draggable: true, zIndexOffset: 200 });
        m.addTo(map);
        stMarkers.current.set(st.id, m);
        m.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          propsRef.current.onSelectWaypoint(null);
          propsRef.current.onSelectStation(st.id);
        });
        m.on('drag', (ev) => {
          const ll = (ev.target as L.Marker).getLatLng().wrap();
          propsRef.current.onDragStation(st.id, wrapLatLng([ll.lat, ll.lng]));
        });
        m.bindTooltip('', { direction: 'top', offset: [0, -10], opacity: 0.92 });
      }
      const wrap = m.getElement();
      const dot = wrap?.firstElementChild as HTMLElement | undefined;
      if (dot) {
        dot.className = 'sdot' + (hasXfer ? ' xfer' : '') + (sel ? ' sel' : '');
        dot.style.borderColor = hasXfer ? '' : lines[lids[0]]?.bg || '#888';
      }
      if (!isDragging(m)) m.setLatLng(st.latlng);
      m.setZIndexOffset(sel ? 600 : 200);
      m.setTooltipContent(st.name + (st.openDate ? ' · ' + st.openDate : ' · no date'));
    });
    Array.from(stMarkers.current.entries()).forEach(([id, m]) => {
      if (!seen.has(id)) {
        map.removeLayer(m);
        stMarkers.current.delete(id);
      }
    });
  }, [props.state, props.selectedStationId]);

  // ---- waypoint markers (active line only) & history trail ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (wpHistoryLayer.current) {
      map.removeLayer(wpHistoryLayer.current);
      wpHistoryLayer.current = null;
    }

    const seen = new Set<string>();
    const activeId = props.activeLineId;
    const line = activeId ? props.state.lines[activeId] : null;
    if (activeId && line) {
      line.nodes.forEach((n) => {
        if (n.type !== 'waypoint') return;
        seen.add(n.id);
        const sel = n.id === props.selectedWaypointId;
        const hasMoves = Array.isArray(n.events) && n.events.length > 1;
        let m = wpMarkers.current.get(n.id);
        if (!m) {
          const el = document.createElement('div');
          el.className = 'wpt';
          const icon = L.divIcon({
            html: el,
            className: '',
            iconSize: [14, 14],
            iconAnchor: [7, 7],
          });
          let dragFrom: LatLng | null = null;
          m = L.marker(n.latlng, { icon, draggable: true, zIndexOffset: 250 });
          m.on('dragstart', () => {
            dragFrom = n.latlng;
          });
          m.on('drag', (ev) => {
            const ll = (ev.target as L.Marker).getLatLng().wrap();
            propsRef.current.onMoveWaypoint(activeId, n.id, wrapLatLng([ll.lat, ll.lng]), false);
          });
          m.on('dragend', (ev) => {
            const ll = (ev.target as L.Marker).getLatLng().wrap();
            propsRef.current.onMoveWaypoint(
              activeId,
              n.id,
              wrapLatLng([ll.lat, ll.lng]),
              true,
              dragFrom,
            );
            dragFrom = null;
            propsRef.current.onSelectStation(null);
            propsRef.current.onSelectWaypoint(n.id);
          });
          m.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            propsRef.current.onSelectStation(null);
            propsRef.current.onSelectWaypoint(n.id);
          });
          m.bindTooltip('', { direction: 'top', offset: [0, -8], opacity: 0.9 });
          m.addTo(map);
          wpMarkers.current.set(n.id, m);
        }
        const wrap = m.getElement();
        const dot = wrap?.firstElementChild as HTMLElement | undefined;
        if (dot) {
          dot.className =
            'wpt' + (hasMoves ? ' wpt-moved' : '') + (sel ? ' sel' : '');
          dot.style.borderColor = hasMoves ? line.bg : '#777';
        }
        if (!isDragging(m)) m.setLatLng(n.latlng);
        const movesCount = Math.max(0, (n.events?.length ?? 1) - 1);
        m.setTooltipContent(
          movesCount > 0
            ? `Waypoint · ${movesCount} route change${movesCount > 1 ? 's' : ''} (click to edit)`
            : 'Waypoint (drag on a new Event date to log a route change)',
        );

        if (sel && hasMoves) {
          const trailPts = n.events.map((ev) => ev.latlng);
          wpHistoryLayer.current = L.polyline(trailPts, {
            color: line.bg,
            weight: 3,
            opacity: 0.75,
            dashArray: '5 5',
            interactive: false,
          }).addTo(map);
        }
      });
    }
    Array.from(wpMarkers.current.entries()).forEach(([id, m]) => {
      if (!seen.has(id)) {
        map.removeLayer(m);
        wpMarkers.current.delete(id);
      }
    });
  }, [props.state, props.activeLineId, props.selectedWaypointId]);

  return <div ref={divRef} className="absolute inset-0" />;
}
