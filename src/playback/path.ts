import { projectLL } from '../geo';
import type { LatLng } from '../types';

export const PATH_REF_ZOOM = 10;

export interface PathPoint {
  x: number;
  y: number;
}

export interface MeasuredPath {
  points: PathPoint[];
  distances: number[];
  length: number;
}

export function measurePath(points: PathPoint[]): MeasuredPath {
  const distances = points.length ? [0] : [];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    distances.push(length);
  }
  return { points, distances, length };
}

export const projectPath = (path: LatLng[]): PathPoint[] => path.map((point) => projectLL(point, PATH_REF_ZOOM));

/** Convert a travelled distance to a fractional vertex, skipping coincident points. */
export function vertexAtDistance(distances: readonly number[], distance: number): number {
  const last = distances.length - 1;
  if (last < 1 || distance <= 0) return 0;
  if (distance >= distances[last]) return last;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (distances[mid] <= distance) lo = mid;
    else hi = mid;
  }
  return lo + (distance - distances[lo]) / (distances[hi] - distances[lo]);
}

function pointAtVertex(points: PathPoint[], vertex: number): PathPoint {
  const i = Math.floor(vertex);
  const start = points[i];
  const end = points[i + 1];
  const t = vertex - i;
  return t && end ? { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t } : start;
}

export function slicePath(points: PathPoint[], start: number, end: number): PathPoint[] {
  const from = Math.max(0, start);
  const to = Math.min(points.length - 1, end);
  if (to <= from) return [];
  const result = [pointAtVertex(points, from)];
  for (let i = Math.floor(from) + 1; i <= to; i++) result.push(points[i]);
  if (to % 1) result.push(pointAtVertex(points, to));
  return result;
}

export interface IntegratedPath extends MeasuredPath {
  integral: PathPoint[];
}

/** Prefix integrals of projected coordinates relative to the start of the path. */
export function integratePath(path: MeasuredPath): IntegratedPath {
  const origin = path.points[0];
  const integral = [{ x: 0, y: 0 }];
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1];
    const b = path.points[i];
    const halfSpan = (path.distances[i] - path.distances[i - 1]) / 2;
    const prev = integral[i - 1];
    integral.push({ x: prev.x + (a.x - origin.x + b.x - origin.x) * halfSpan,
      y: prev.y + (a.y - origin.y + b.y - origin.y) * halfSpan });
  }
  return { ...path, integral };
}

function integralAt(path: IntegratedPath, distance: number): PathPoint {
  if (distance <= 0) return path.integral[0];
  const vertex = vertexAtDistance(path.distances, distance);
  const i = Math.floor(vertex);
  const a = path.points[i];
  const b = pointAtVertex(path.points, vertex);
  const origin = path.points[0];
  const halfSpan = (distance - path.distances[i]) / 2;
  return { x: path.integral[i].x + (a.x - origin.x + b.x - origin.x) * halfSpan,
    y: path.integral[i].y + (a.y - origin.y + b.y - origin.y) * halfSpan };
}

/** Averaging the same constant-speed motion rounds turns without any catch-up acceleration. */
export function trailingPoint(path: IntegratedPath, distance: number, window: number): PathPoint {
  const origin = path.points[0];
  if (distance <= 0) return origin;
  if (distance >= path.length + window) return path.points[path.points.length - 1];
  const a = integralAt(path, distance - window);
  const b = integralAt(path, distance);
  return { x: origin.x + (b.x - a.x) / window, y: origin.y + (b.y - a.y) / window };
}