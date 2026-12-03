/** Geometry adapter for the actual moves emitted by Orca/Prusa.
 * Per-move width/height and joined paths mirror libvgcode's input semantics.
 * This CPU mesh is a browser preview, not the native libvgcode renderer.
 */
export const FEATURES = ['outer', 'inner', 'infill', 'solid', 'brim', 'support', 'overhang',
  'bridge', 'internalBridge', 'supportInterface', 'gap', 'top', 'bottom', 'ironing', 'other'] as const;
export type FeatureKey = typeof FEATURES[number];
export const FEATURE_PRESENTATION: Record<FeatureKey, { label: string; color: string }> = {
  outer: { label: 'Outer wall', color: '#f97316' },
  inner: { label: 'Inner wall', color: '#f59e0b' },
  infill: { label: 'Infill', color: '#ef4444' },
  solid: { label: 'Solid infill', color: '#fde047' },
  brim: { label: 'Brim / skirt', color: '#06b6d4' },
  support: { label: 'Support', color: '#22c55e' },
  overhang: { label: 'Overhang', color: '#3b82f6' },
  bridge: { label: 'Bridge', color: '#60a5fa' },
  internalBridge: { label: 'Internal bridge', color: '#818cf8' },
  supportInterface: { label: 'Support interface', color: '#86efac' },
  gap: { label: 'Gap fill', color: '#f472b6' },
  top: { label: 'Top surface', color: '#facc15' },
  bottom: { label: 'Bottom surface', color: '#fb923c' },
  ironing: { label: 'Ironing', color: '#67e8f9' },
  other: { label: 'Other', color: '#94a3b8' },
};

export function countFeatureSegments(layers: any[] = []): Record<FeatureKey, number> {
  const counts = Object.fromEntries(FEATURES.map(feature => [feature, 0])) as Record<FeatureKey, number>;
  for (const layer of layers) {
    const paths = layer?.paths || { outer: layer?.contours || [] };
    for (const feature of FEATURES) {
      if (Array.isArray(paths[feature])) counts[feature] += paths[feature].length;
    }
  }
  return counts;
}
export type Segment = [number, number, number, number];
export interface BeadSegment {
  points: Segment;
  feature: FeatureKey;
  width: number;
  height: number;
  zStart: number;
  zEnd: number;
  sequence: number;
  sourceRole?: string;
}

export function collectLayerSegments(meta: any, defaultWidth = 0.45, defaultHeight = 0.2): BeadSegment[] {
  const segments: BeadSegment[] = [];
  const paths = meta?.paths || { outer: meta?.contours || [] };
  let legacySequence = 0;
  for (const feature of FEATURES) {
    const path = paths[feature];
    if (!Array.isArray(path)) continue;
    for (let i = 0; i < path.length; i++) {
      const points = path[i];
      if (!Array.isArray(points) || points.length < 4 || !points.slice(0, 4).every(Number.isFinite)) continue;
      const m = meta?.path_metadata?.[feature]?.[i];
      const z = meta.z_height ?? meta.z ?? defaultHeight;
      const height = m?.[1] ?? meta.layer_height ?? defaultHeight;
      const width = m?.[0] ?? meta.line_width ?? defaultWidth;
      const zStart = m?.[2] ?? z, zEnd = m?.[3] ?? z;
      if (![width, height, zStart, zEnd].every(Number.isFinite) || width <= 0 || height <= 0) continue;
      if (Math.hypot(points[2] - points[0], points[3] - points[1], zEnd - zStart) < 1e-6) continue;
      segments.push({ points: points as Segment, feature, width, height, zStart, zEnd,
        sequence: m?.[4] ?? legacySequence++, ...(typeof m?.[8] === 'string' ? { sourceRole: m[8] } : {}) });
    }
  }
  segments.sort((a, b) => a.sequence - b.sequence);
  return segments;
}

const RING = 8;
type Vec = [number, number, number];
const unit = (v: Vec): Vec => { const n = Math.hypot(...v) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const tangent = (s: BeadSegment): Vec => unit([s.points[2] - s.points[0], s.zEnd - s.zStart, s.points[3] - s.points[1]]);
function joined(a: BeadSegment | undefined, b: BeadSegment | undefined) {
  return !!a && !!b && a.feature === b.feature &&
    Math.hypot(a.points[2] - b.points[0], a.points[3] - b.points[1], a.zEnd - b.zStart) < 0.0001 &&
    Math.abs(a.height - b.height) < 0.0001 && dot(tangent(a), tangent(b)) > -0.95;
}

interface Vertex { p: Vec; n: Vec }
interface ClipPlane { p: Vec; inward: Vec }
const subtract = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Clip the convex bead, including its cap, at a native-style joint plane.
 * Extending/cutting a prism avoids the inverted quads a mitred ring sweep
 * creates when a tiny Arachne segment is shorter than its extrusion width.
 */
function clipBead(faces: Vertex[][], plane: ClipPlane): Vertex[][] {
  const cut: Vec[] = [];
  const result: Vertex[][] = [];
  const distance = (p: Vec) => dot(subtract(p, plane.p), plane.inward);
  for (const face of faces) {
    const polygon: Vertex[] = [];
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      const da = distance(a.p), db = distance(b.p);
      if (da >= -1e-9) polygon.push(a);
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db);
        const p: Vec = [a.p[0] + t * (b.p[0] - a.p[0]), a.p[1] + t * (b.p[1] - a.p[1]), a.p[2] + t * (b.p[2] - a.p[2])];
        const n = unit([a.n[0] + t * (b.n[0] - a.n[0]), a.n[1] + t * (b.n[1] - a.n[1]), a.n[2] + t * (b.n[2] - a.n[2])]);
        polygon.push({ p, n }); cut.push(p);
      } else if (Math.abs(da) <= 1e-9) cut.push(a.p);
    }
    if (polygon.length >= 3) result.push(polygon);
  }
  const unique = new Map<string, Vec>();
  for (const p of cut) unique.set(p.map(v => v.toFixed(8)).join(','), p);
  if (unique.size >= 3) {
    const points = [...unique.values()];
    const center = points.reduce((a, p) => [a[0] + p[0] / points.length, a[1] + p[1] / points.length, a[2] + p[2] / points.length] as Vec, [0, 0, 0] as Vec);
    const outward: Vec = [-plane.inward[0], -plane.inward[1], -plane.inward[2]];
    const u = unit(cross(outward, Math.abs(outward[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(outward, u);
    const angle = (p: Vec) => Math.atan2(dot(subtract(p, center), v), dot(subtract(p, center), u));
    points.sort((a, b) => angle(a) - angle(b));
    result.push(points.map(p => ({ p, n: outward })));
  }
  return result;
}

export function buildBeadGeometry(segments: BeadSegment[]) {
  const positions: number[] = [], normals: number[] = [], features: number[] = [], indices: number[] = [];
  const segmentIndexEnds = new Uint32Array(segments.length);
  const previous = new Int32Array(segments.length).fill(-1);
  const following = new Int32Array(segments.length).fill(-1);
  let runStart = 0;
  for (let i = 0; i < segments.length; i++) {
    if (joined(segments[i], segments[i + 1])) {
      following[i] = i + 1; previous[i + 1] = i;
    } else {
      if (i > runStart && joined(segments[i], segments[runStart])) {
        following[i] = runStart; previous[runStart] = i;
      }
      runStart = i + 1;
    }
  }
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i], dir = tangent(s);
    const prev = previous[i] >= 0 ? segments[previous[i]] : undefined;
    const next = following[i] >= 0 ? segments[following[i]] : undefined;
    const right = unit(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const up = unit(cross(right, dir));
    const start: Vec = [s.points[0], s.zStart - s.height / 2, s.points[1]];
    const end: Vec = [s.points[2], s.zEnd - s.height / 2, s.points[3]];
    const miterRing = (atEnd: boolean, neighbour: BeadSegment | undefined): Vertex[] => {
      let side = right, vertical = up, multiplier = 1, width = s.width;
      if (neighbour) {
        const otherDir = tangent(neighbour);
        const nr = unit(cross(otherDir, Math.abs(otherDir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
        side = unit([right[0] + nr[0], right[1] + nr[1], right[2] + nr[2]]);
        multiplier = Math.min(4, 1 / Math.max(0.25, dot(side, right)));
        vertical = unit(cross(side, unit([dir[0] + otherDir[0], dir[1] + otherDir[1], dir[2] + otherDir[2]])));
        width = (s.width + neighbour.width) / 2;
      }
      const center = atEnd ? end : start;
      return Array.from({ length: RING }, (_, k): Vertex => {
        const angle = k * Math.PI * 2 / RING, c = Math.cos(angle), sn = Math.sin(angle);
        return { p: [Math.fround(center[0] + side[0] * c * width / 2 * multiplier + vertical[0] * sn * s.height / 2),
          Math.fround(center[1] + side[1] * c * width / 2 * multiplier + vertical[1] * sn * s.height / 2),
          Math.fround(center[2] + side[2] * c * width / 2 * multiplier + vertical[2] * sn * s.height / 2)],
          n: unit([side[0] * c / width + vertical[0] * sn / s.height,
            side[1] * c / width + vertical[1] * sn / s.height,
            side[2] * c / width + vertical[2] * sn / s.height]) };
      });
    };
    const ringA = miterRing(false, prev), ringB = miterRing(true, next);
    let faces: Vertex[][] = [];
    for (let k = 0; k < RING; k++) {
      const nk = (k + 1) % RING;
      faces.push([ringA[k], ringB[k], ringB[nk], ringA[nk]]);
    }
    const isFolded = faces.some(face => [1, 2].some(k => {
      const a = face[0], b = face[k], c = face[k + 1];
      const n: Vec = [a.n[0] + b.n[0] + c.n[0], a.n[1] + b.n[1] + c.n[1], a.n[2] + b.n[2] + c.n[2]];
      return dot(cross(subtract(b.p, a.p), subtract(c.p, a.p)), n) <= 1e-9;
    }));
    if (!isFolded) {
      // Share the side vertices on the common path. The clipped fallback
      // below owns separate polygon vertices only where a fold requires it.
      const first = positions.length / 3;
      for (const vertex of [...ringA, ...ringB]) {
        positions.push(...vertex.p); normals.push(...vertex.n); features.push(FEATURES.indexOf(s.feature));
      }
      for (let k = 0; k < RING; k++) {
        const nk = (k + 1) % RING;
        indices.push(first + k, first + RING + k, first + RING + nk,
          first + k, first + RING + nk, first + nk);
      }
      for (const atEnd of [false, true]) {
        const center = atEnd ? end : start, sign = atEnd ? 1 : -1;
        const centerIndex = positions.length / 3;
        positions.push(...center); normals.push(dir[0] * sign, dir[1] * sign, dir[2] * sign); features.push(FEATURES.indexOf(s.feature));
        const ring = first + (atEnd ? RING : 0);
        for (let k = 0; k < RING; k++) {
          const nk = (k + 1) % RING;
          indices.push(centerIndex, ring + (atEnd ? nk : k), ring + (atEnd ? k : nk));
        }
      }
      segmentIndexEnds[i] = indices.length;
      continue;
    } else {
      // Only tiny/folded segments need general convex clipping. Ordinary native
      // mitred beads retain the fast path, so loading a complete plate stays usable.
      const extension = Math.max(s.width, s.height) * 4;
      const rings = [start, end].map((center, endIndex) => {
        const along = endIndex ? extension : -extension;
        return Array.from({ length: RING }, (_, k): Vertex => {
          const a = k * Math.PI * 2 / RING, c = Math.cos(a), sn = Math.sin(a);
          const radial = [right[0] * c * s.width / 2 + up[0] * sn * s.height / 2,
            right[1] * c * s.width / 2 + up[1] * sn * s.height / 2,
            right[2] * c * s.width / 2 + up[2] * sn * s.height / 2];
          return { p: [center[0] + dir[0] * along + radial[0], center[1] + dir[1] * along + radial[1], center[2] + dir[2] * along + radial[2]],
            n: unit([right[0] * c / s.width + up[0] * sn / s.height,
              right[1] * c / s.width + up[1] * sn / s.height,
              right[2] * c / s.width + up[2] * sn / s.height]) };
        });
      });
      faces = [];
      for (let k = 0; k < RING; k++) {
        const nk = (k + 1) % RING;
        faces.push([rings[0][k], rings[1][k], rings[1][nk], rings[0][nk]]);
      }
      // Native libvgcode clips each segment at the direction bisector of its
      // joins. Keep each clipped solid closed, including width discontinuities.
      const startNormal = prev ? unit([dir[0] + tangent(prev)[0], dir[1] + tangent(prev)[1], dir[2] + tangent(prev)[2]]) : dir;
      const endNormal = next ? unit([dir[0] + tangent(next)[0], dir[1] + tangent(next)[1], dir[2] + tangent(next)[2]]) : dir;
      faces = clipBead(faces, { p: start, inward: startNormal });
      faces = clipBead(faces, { p: end, inward: [-endNormal[0], -endNormal[1], -endNormal[2]] });
    }
    for (const face of faces) {
      const first = positions.length / 3;
      for (const vertex of face) {
        positions.push(...vertex.p); normals.push(...vertex.n); features.push(FEATURES.indexOf(s.feature));
      }
      for (let k = 1; k < face.length - 1; k++) {
        const a = face[0].p, b = face[k].p, c = face[k + 1].p;
        if (Math.hypot(...cross(subtract(b, a), subtract(c, a))) > 1e-12)
          indices.push(first, first + k, first + k + 1);
      }
    }
    segmentIndexEnds[i] = indices.length;
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals),
    features: new Uint8Array(features), indices: new Uint32Array(indices), segmentIndexEnds, segmentCount: segments.length };
}
