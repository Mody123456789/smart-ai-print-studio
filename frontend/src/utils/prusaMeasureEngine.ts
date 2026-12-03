import * as THREE from 'three';

export type PrusaFeatureType = 'point' | 'edge' | 'circle' | 'plane';
export type PrusaMeasureFilter = 'auto' | 'point' | 'edge' | 'circle' | 'plane';

export interface PrusaPlaneRegion {
  id: number;
  normal: THREE.Vector3;         // local space unit normal
  origin: THREE.Vector3;         // local space centroid
  area: number;
  triangleIndices: number[];
  positions: Float32Array;       // local space triangles for solid plane fill
  boundaryLoops: THREE.Vector3[][];
}

export interface PrusaCircleFeature {
  id: number;
  center: THREE.Vector3;         // local space
  normal: THREE.Vector3;         // local space unit normal
  radius: number;                // local space
  loopPoints: THREE.Vector3[];   // ordered loop vertices in local space
  planeId: number | null;
}

export interface PrusaEdgeFeature {
  id: number;
  start: THREE.Vector3;          // local space
  end: THREE.Vector3;            // local space
  length: number;
  dir: THREE.Vector3;
}

export interface PrusaCylinderPair {
  top: PrusaCircleFeature;
  bottom: PrusaCircleFeature;
  axis: THREE.Vector3;
  height: number;
}

export interface PrusaMeasureCache {
  planes: PrusaPlaneRegion[];
  triToPlaneId: Int32Array;
  circles: PrusaCircleFeature[];
  edges: PrusaEdgeFeature[];
  cornerPoints: THREE.Vector3[];
  cylinderPairs: PrusaCylinderPair[];
}

export interface WorldMeasuredFeature {
  uid: string;                   // stable ID to detect clicking same feature to unselect
  type: PrusaFeatureType;
  point: THREE.Vector3;          // primary anchor (world space): vertex, edge midpoint, circle center, plane centroid/hit
  endPoint?: THREE.Vector3;      // edge end (world space)
  startPoint?: THREE.Vector3;    // edge start (world space)
  normal?: THREE.Vector3;        // world unit normal (plane or circle)
  radius?: number;               // world circle radius
  diameter?: number;             // world circle diameter (2 * radius)
  length?: number;               // world edge length
  circlePoints?: THREE.Vector3[]; // world ordered ring points for smooth 3D tube
  planePositions?: Float32Array;  // local positions (transformed by mesh.matrixWorld when rendering)
  label: string;
  isCircleCenter?: boolean;
  // Local-space anchors so features stay accurate after edit-to-scale / transform updates
  localPoint?: THREE.Vector3;
  localStartPoint?: THREE.Vector3;
  localEndPoint?: THREE.Vector3;
  localNormal?: THREE.Vector3;
  localCirclePoints?: THREE.Vector3[];
}

export interface PrusaMeasurementResult {
  directDistance: number;
  perpendicularDistance: number | null;
  angleDeg: number | null;
  dx: number; // Slicer X (Three.js X)
  dy: number; // Slicer Y depth (Three.js Z)
  dz: number; // Slicer Z height (Three.js Y)
  anchorA: THREE.Vector3;
  anchorB: THREE.Vector3;
}

const geometryMeasureCache = new WeakMap<THREE.BufferGeometry, PrusaMeasureCache>();

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return Math.max(16, p);
}

function buildOrthonormalBasis(normal: THREE.Vector3): { u: THREE.Vector3; v: THREE.Vector3 } {
  const n = normal.clone().normalize();
  const ref = Math.abs(n.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(ref, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { u, v };
}

/**
 * Solve 3x3 linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solveLinear3x3(A: number[][], b: number[]): [number, number, number] | null {
  const m = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(m[col][col]);
    for (let row = col + 1; row < 3; row++) {
      const v = Math.abs(m[row][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = row;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }
    const diag = m[col][col];
    for (let j = col; j < 4; j++) m[col][j] /= diag;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      for (let j = col; j < 4; j++) {
        m[row][j] -= factor * m[col][j];
      }
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

interface FittedCircle2D {
  cx: number;
  cy: number;
  radius: number;
}

function fitCircleKasa2D(px: Float64Array, py: Float64Array, count: number): FittedCircle2D | null {
  if (count < 8) return null;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < count; i++) {
    meanX += px[i];
    meanY += py[i];
  }
  meanX /= count;
  meanY /= count;

  let sxx = 0, sxy = 0, syy = 0;
  let sxz = 0, syz = 0, szz = 0;
  let sx = 0, sy = 0;

  for (let i = 0; i < count; i++) {
    const dx = px[i] - meanX;
    const dy = py[i] - meanY;
    const z = dx * dx + dy * dy;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxz += dx * z;
    syz += dy * z;
    szz += z;
    sx += dx;
    sy += dy;
  }

  const sol = solveLinear3x3(
    [
      [sxx, sxy, sx],
      [sxy, syy, sy],
      [sx, sy, count],
    ],
    [-sxz, -syz, -szz]
  );
  if (!sol) return null;

  const [A, B, C] = sol;
  const disc = (A * A + B * B) * 0.25 - C;
  if (!isFinite(disc) || disc <= 0) return null;
  const r = Math.sqrt(disc);
  if (r <= 0.25) return null;

  const cx = meanX - A * 0.5;
  const cy = meanY - B * 0.5;

  const tol = Math.max(0.08, 0.03 * r);
  let inliers = 0;
  const angles = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const dx = px[i] - cx;
    const dy = py[i] - cy;
    const dist = Math.hypot(dx, dy);
    if (Math.abs(dist - r) <= tol) {
      inliers++;
    }
    angles[i] = Math.atan2(dy, dx);
  }
  if (inliers / count < 0.9) return null;

  angles.sort();
  let maxGap = 0;
  for (let i = 1; i < count; i++) {
    const gap = angles[i] - angles[i - 1];
    if (gap > maxGap) maxGap = gap;
  }
  const wrapGap = Math.PI * 2 - angles[count - 1] + angles[0];
  if (wrapGap > maxGap) maxGap = wrapGap;

  const angularSpan = Math.PI * 2 - maxGap;
  if (angularSpan < Math.PI) return null;

  return { cx, cy, radius: r };
}

/**
 * Build (and WeakMap-cache) topological planes, circles, merged edges, corner vertices,
 * and coaxial cylinder pairs for a BufferGeometry.
 */
export function buildPrusaMeasureCache(geometry: THREE.BufferGeometry): PrusaMeasureCache {
  const existing = geometryMeasureCache.get(geometry);
  if (existing) return existing;

  const empty: PrusaMeasureCache = {
    planes: [],
    triToPlaneId: new Int32Array(0),
    circles: [],
    edges: [],
    cornerPoints: [],
    cylinderPairs: [],
  };

  const posAttr = geometry.attributes?.position;
  if (!posAttr || posAttr.count < 3) {
    geometryMeasureCache.set(geometry, empty);
    return empty;
  }

  const indexAttr = geometry.getIndex();
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (triCount <= 0) {
    geometryMeasureCache.set(geometry, empty);
    return empty;
  }

  // 1. Quantize vertices to 1e-3 mm and weld via open-addressing hash table
  const maxVerts = triCount * 3;
  const vertCap = nextPow2(Math.min(maxVerts * 2, triCount * 2 + 256));
  const vertMask = vertCap - 1;
  const vertSlot = new Int32Array(vertCap).fill(-1);

  const vertIx = new Int32Array(maxVerts);
  const vertIy = new Int32Array(maxVerts);
  const vertIz = new Int32Array(maxVerts);
  const vertX = new Float64Array(maxVerts);
  const vertY = new Float64Array(maxVerts);
  const vertZ = new Float64Array(maxVerts);
  let vertCount = 0;

  const internVertex = (x: number, y: number, z: number): number => {
    const ix = Math.round(x * 1000);
    const iy = Math.round(y * 1000);
    const iz = Math.round(z * 1000);
    let h = ((Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0) & vertMask;
    while (true) {
      const existingId = vertSlot[h];
      if (existingId === -1) {
        const id = vertCount++;
        vertIx[id] = ix;
        vertIy[id] = iy;
        vertIz[id] = iz;
        vertX[id] = x;
        vertY[id] = y;
        vertZ[id] = z;
        vertSlot[h] = id;
        return id;
      }
      if (vertIx[existingId] === ix && vertIy[existingId] === iy && vertIz[existingId] === iz) {
        return existingId;
      }
      h = (h + 1) & vertMask;
    }
  };

  const triVerts = new Int32Array(triCount * 3);
  const triNx = new Float32Array(triCount);
  const triNy = new Float32Array(triCount);
  const triNz = new Float32Array(triCount);
  const triArea = new Float32Array(triCount);
  const triValid = new Uint8Array(triCount);
  const minDoubleArea = triCount > 120000 ? 1e-4 : 1e-6;

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

    const x0 = posAttr.getX(i0), y0 = posAttr.getY(i0), z0 = posAttr.getZ(i0);
    const x1 = posAttr.getX(i1), y1 = posAttr.getY(i1), z1 = posAttr.getZ(i1);
    const x2 = posAttr.getX(i2), y2 = posAttr.getY(i2), z2 = posAttr.getZ(i2);

    const v0 = internVertex(x0, y0, z0);
    const v1 = internVertex(x1, y1, z1);
    const v2 = internVertex(x2, y2, z2);
    triVerts[t * 3] = v0;
    triVerts[t * 3 + 1] = v1;
    triVerts[t * 3 + 2] = v2;

    if (v0 === v1 || v1 === v2 || v2 === v0) continue;

    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const dblArea = Math.hypot(cx, cy, cz);
    if (dblArea < minDoubleArea || !isFinite(dblArea)) continue;

    const inv = 1 / dblArea;
    triNx[t] = cx * inv;
    triNy[t] = cy * inv;
    triNz[t] = cz * inv;
    triArea[t] = dblArea * 0.5;
    triValid[t] = 1;
  }

  // 2. Build edge adjacency hash table
  const maxEdges = triCount * 3;
  const edgeCap = nextPow2(maxEdges * 2);
  const edgeMask = edgeCap - 1;
  const edgeSlot = new Int32Array(edgeCap).fill(-1);
  const edgeU = new Int32Array(maxEdges);
  const edgeV = new Int32Array(maxEdges);
  const edgeTri0 = new Int32Array(maxEdges).fill(-1);
  const edgeTri1 = new Int32Array(maxEdges).fill(-1);
  const triEdgeIds = new Int32Array(triCount * 3).fill(-1);
  const edgeExtraTris = new Map<number, number[]>();
  let edgeCount = 0;

  const insertHalfEdge = (a: number, b: number, t: number, slotIdx: number) => {
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    let h = ((Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) >>> 0) & edgeMask;
    while (true) {
      const eId = edgeSlot[h];
      if (eId === -1) {
        const id = edgeCount++;
        edgeU[id] = u;
        edgeV[id] = v;
        edgeTri0[id] = t;
        edgeSlot[h] = id;
        triEdgeIds[t * 3 + slotIdx] = id;
        return;
      }
      if (edgeU[eId] === u && edgeV[eId] === v) {
        if (edgeTri1[eId] === -1) {
          edgeTri1[eId] = t;
        } else {
          let list = edgeExtraTris.get(eId);
          if (!list) {
            list = [];
            edgeExtraTris.set(eId, list);
          }
          list.push(t);
        }
        triEdgeIds[t * 3 + slotIdx] = eId;
        return;
      }
      h = (h + 1) & edgeMask;
    }
  };

  for (let t = 0; t < triCount; t++) {
    if (!triValid[t]) continue;
    const v0 = triVerts[t * 3];
    const v1 = triVerts[t * 3 + 1];
    const v2 = triVerts[t * 3 + 2];
    insertHalfEdge(v0, v1, t, 0);
    insertHalfEdge(v1, v2, t, 1);
    insertHalfEdge(v2, v0, t, 2);
  }

  // 3. Step A — Flood-fill coplanar planar regions
  const triToPlaneId = new Int32Array(triCount).fill(-1);
  const planes: PrusaPlaneRegion[] = [];
  const planeLoopVertLists: number[][][] = [];
  const bfsQueue = new Int32Array(triCount);

  for (let seed = 0; seed < triCount; seed++) {
    if (!triValid[seed] || triToPlaneId[seed] !== -1) continue;

    const planeId = planes.length;
    const snx = triNx[seed];
    const sny = triNy[seed];
    const snz = triNz[seed];
    const sv0 = triVerts[seed * 3];
    const spx = vertX[sv0];
    const spy = vertY[sv0];
    const spz = vertZ[sv0];

    let qHead = 0;
    let qTail = 0;
    bfsQueue[qTail++] = seed;
    triToPlaneId[seed] = planeId;

    const regionTris: number[] = [];
    let sumArea = 0;
    let sumNx = 0, sumNy = 0, sumNz = 0;
    let sumCx = 0, sumCy = 0, sumCz = 0;

    while (qHead < qTail) {
      const t = bfsQueue[qHead++];
      regionTris.push(t);

      const a = triArea[t];
      sumArea += a;
      sumNx += triNx[t] * a;
      sumNy += triNy[t] * a;
      sumNz += triNz[t] * a;

      const tv0 = triVerts[t * 3];
      const tv1 = triVerts[t * 3 + 1];
      const tv2 = triVerts[t * 3 + 2];
      const cx = (vertX[tv0] + vertX[tv1] + vertX[tv2]) / 3;
      const cy = (vertY[tv0] + vertY[tv1] + vertY[tv2]) / 3;
      const cz = (vertZ[tv0] + vertZ[tv1] + vertZ[tv2]) / 3;
      sumCx += cx * a;
      sumCy += cy * a;
      sumCz += cz * a;

      for (let k = 0; k < 3; k++) {
        const eId = triEdgeIds[t * 3 + k];
        if (eId === -1) continue;
        const t0 = edgeTri0[eId];
        const t1 = edgeTri1[eId];
        const extra = edgeExtraTris.get(eId);

        const tryNeighbor = (nb: number) => {
          if (nb === -1 || nb === t || !triValid[nb] || triToPlaneId[nb] !== -1) return;
          const dot = triNx[nb] * snx + triNy[nb] * sny + triNz[nb] * snz;
          if (dot < 0.9985) return;
          for (let c = 0; c < 3; c++) {
            const nv = triVerts[nb * 3 + c];
            const dist = Math.abs(
              (vertX[nv] - spx) * snx + (vertY[nv] - spy) * sny + (vertZ[nv] - spz) * snz
            );
            if (dist > 0.08) return;
          }
          triToPlaneId[nb] = planeId;
          bfsQueue[qTail++] = nb;
        };

        tryNeighbor(t0);
        tryNeighbor(t1);
        if (extra) {
          for (let m = 0; m < extra.length; m++) tryNeighbor(extra[m]);
        }
      }
    }

    const nLen = Math.hypot(sumNx, sumNy, sumNz) || 1;
    const normal = new THREE.Vector3(sumNx / nLen, sumNy / nLen, sumNz / nLen);
    const origin =
      sumArea > 0
        ? new THREE.Vector3(sumCx / sumArea, sumCy / sumArea, sumCz / sumArea)
        : new THREE.Vector3(spx, spy, spz);

    const positions = new Float32Array(regionTris.length * 9);
    for (let i = 0; i < regionTris.length; i++) {
      const t = regionTris[i];
      const tv0 = triVerts[t * 3];
      const tv1 = triVerts[t * 3 + 1];
      const tv2 = triVerts[t * 3 + 2];
      const base = i * 9;
      positions[base] = vertX[tv0];
      positions[base + 1] = vertY[tv0];
      positions[base + 2] = vertZ[tv0];
      positions[base + 3] = vertX[tv1];
      positions[base + 4] = vertY[tv1];
      positions[base + 5] = vertZ[tv1];
      positions[base + 6] = vertX[tv2];
      positions[base + 7] = vertY[tv2];
      positions[base + 8] = vertZ[tv2];
    }

    // Trace boundary loops for this planar region
    const adjOut = new Map<number, number[]>();
    for (let i = 0; i < regionTris.length; i++) {
      const t = regionTris[i];
      for (let k = 0; k < 3; k++) {
        const eId = triEdgeIds[t * 3 + k];
        if (eId === -1) continue;
        const t0 = edgeTri0[eId];
        const t1 = edgeTri1[eId];
        const extra = edgeExtraTris.get(eId);
        let hasSamePlaneNeighbor = false;
        if (t0 !== -1 && t0 !== t && triToPlaneId[t0] === planeId) hasSamePlaneNeighbor = true;
        if (t1 !== -1 && t1 !== t && triToPlaneId[t1] === planeId) hasSamePlaneNeighbor = true;
        if (extra) {
          for (let m = 0; m < extra.length; m++) {
            if (extra[m] !== t && triToPlaneId[extra[m]] === planeId) {
              hasSamePlaneNeighbor = true;
              break;
            }
          }
        }
        if (!hasSamePlaneNeighbor) {
          const a = triVerts[t * 3 + k];
          const b = triVerts[t * 3 + ((k + 1) % 3)];
          let arr = adjOut.get(a);
          if (!arr) {
            arr = [];
            adjOut.set(a, arr);
          }
          arr.push(b);
        }
      }
    }

    const vertLoops: number[][] = [];
    const vecLoops: THREE.Vector3[][] = [];
    for (const [startV, nexts] of adjOut.entries()) {
      while (nexts.length > 0) {
        const firstNext = nexts.pop()!;
        const loop: number[] = [startV];
        let curr = firstNext;
        let guard = 0;
        const maxSteps = regionTris.length * 3 + 16;
        while (curr !== startV && guard++ < maxSteps) {
          loop.push(curr);
          const outList = adjOut.get(curr);
          if (!outList || outList.length === 0) break;
          curr = outList.pop()!;
        }
        if (curr === startV && loop.length >= 3) {
          vertLoops.push(loop);
          vecLoops.push(loop.map((vid) => new THREE.Vector3(vertX[vid], vertY[vid], vertZ[vid])));
        }
      }
    }

    planes.push({
      id: planeId,
      normal,
      origin,
      area: sumArea,
      triangleIndices: regionTris,
      positions,
      boundaryLoops: vecLoops,
    });
    planeLoopVertLists.push(vertLoops);
  }

  // Helper to lookup edgeId between two welded vertex IDs
  const findEdgeId = (a: number, b: number): number => {
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    let h = ((Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) >>> 0) & edgeMask;
    while (true) {
      const eId = edgeSlot[h];
      if (eId === -1) return -1;
      if (edgeU[eId] === u && edgeV[eId] === v) return eId;
      h = (h + 1) & edgeMask;
    }
  };

  // 4. Step B — Exact Circle Detection from plane boundary loops
  const circles: PrusaCircleFeature[] = [];
  const circleOwnedEdges = new Uint8Array(edgeCount);

  for (let pIdx = 0; pIdx < planes.length; pIdx++) {
    const plane = planes[pIdx];
    const vertLoops = planeLoopVertLists[pIdx];
    const { u: basisU, v: basisV } = buildOrthonormalBasis(plane.normal);

    for (let lIdx = 0; lIdx < vertLoops.length; lIdx++) {
      const vLoop = vertLoops[lIdx];
      const n = vLoop.length;
      if (n < 8) continue;

      const ox = vertX[vLoop[0]];
      const oy = vertY[vLoop[0]];
      const oz = vertZ[vLoop[0]];
      const px = new Float64Array(n);
      const py = new Float64Array(n);

      for (let i = 0; i < n; i++) {
        const vid = vLoop[i];
        const dx = vertX[vid] - ox;
        const dy = vertY[vid] - oy;
        const dz = vertZ[vid] - oz;
        px[i] = dx * basisU.x + dy * basisU.y + dz * basisU.z;
        py[i] = dx * basisV.x + dy * basisV.y + dz * basisV.z;
      }

      const fitted = fitCircleKasa2D(px, py, n);
      if (!fitted) continue;

      const center = new THREE.Vector3(
        ox + basisU.x * fitted.cx + basisV.x * fitted.cy,
        oy + basisU.y * fitted.cx + basisV.y * fitted.cy,
        oz + basisU.z * fitted.cx + basisV.z * fitted.cy
      );

      circles.push({
        id: circles.length,
        center,
        normal: plane.normal.clone(),
        radius: fitted.radius,
        loopPoints: plane.boundaryLoops[lIdx].map((pt) => pt.clone()),
        planeId: plane.id,
      });

      for (let i = 0; i < n; i++) {
        const eId = findEdgeId(vLoop[i], vLoop[(i + 1) % n]);
        if (eId !== -1) circleOwnedEdges[eId] = 1;
      }
    }
  }

  // Detect coaxial parallel circle pairs (cylinder walls)
  const cylinderPairs: PrusaCylinderPair[] = [];
  for (let i = 0; i < circles.length; i++) {
    const c1 = circles[i];
    for (let j = i + 1; j < circles.length; j++) {
      const c2 = circles[j];
      if (Math.abs(c1.normal.dot(c2.normal)) <= 0.998) continue;
      if (Math.abs(c1.radius - c2.radius) >= 0.25) continue;
      const diff = new THREE.Vector3().subVectors(c2.center, c1.center);
      const axis = c1.normal.clone().normalize();
      if (diff.dot(axis) < 0) axis.negate();
      const height = diff.dot(axis);
      if (height <= 0.5) continue;
      const lateral = diff.clone().addScaledVector(axis, -height);
      if (lateral.length() >= 0.25) continue;
      cylinderPairs.push({
        top: c2.center.dot(axis) >= c1.center.dot(axis) ? c2 : c1,
        bottom: c2.center.dot(axis) >= c1.center.dot(axis) ? c1 : c2,
        axis,
        height,
      });
    }
  }

  // 5. Step C — Real Merged Feature Edges (zero coplanar diagonals & zero cylinder-wall seams)
  const dihedralCosThreshold = Math.cos(THREE.MathUtils.degToRad(15)); // ~0.9659
  interface RawSegment {
    u: number;
    v: number;
    dx: number;
    dy: number;
    dz: number;
  }
  const rawSegments: RawSegment[] = [];

  for (let eId = 0; eId < edgeCount; eId++) {
    if (circleOwnedEdges[eId]) continue;
    const t0 = edgeTri0[eId];
    const t1 = edgeTri1[eId];
    if (t0 === -1 || !triValid[t0]) continue;

    let keep = false;
    if (t1 === -1 || !triValid[t1]) {
      keep = true;
    } else {
      const p0 = triToPlaneId[t0];
      const p1 = triToPlaneId[t1];
      if (p0 !== p1 || p0 === -1) {
        const dot = triNx[t0] * triNx[t1] + triNy[t0] * triNy[t1] + triNz[t0] * triNz[t1];
        if (dot < dihedralCosThreshold) {
          keep = true;
        }
      }
    }
    if (!keep) continue;

    const u = edgeU[eId];
    const v = edgeV[eId];
    const dx = vertX[v] - vertX[u];
    const dy = vertY[v] - vertY[u];
    const dz = vertZ[v] - vertZ[u];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) continue;

    // Suppress discrete vertical facet seams on smooth detected cylinders
    let isCylSeam = false;
    if (cylinderPairs.length > 0) {
      const ux = vertX[u], uy = vertY[u], uz = vertZ[u];
      const vx = vertX[v], vy = vertY[v], vz = vertZ[v];
      const ndx = dx / len, ndy = dy / len, ndz = dz / len;
      for (let c = 0; c < cylinderPairs.length; c++) {
        const pair = cylinderPairs[c];
        const axisDot = Math.abs(ndx * pair.axis.x + ndy * pair.axis.y + ndz * pair.axis.z);
        if (axisDot < 0.995) continue;
        const duX = ux - pair.bottom.center.x;
        const duY = uy - pair.bottom.center.y;
        const duZ = uz - pair.bottom.center.z;
        const hU = duX * pair.axis.x + duY * pair.axis.y + duZ * pair.axis.z;
        const rU = Math.hypot(
          duX - pair.axis.x * hU,
          duY - pair.axis.y * hU,
          duZ - pair.axis.z * hU
        );
        const dvX = vx - pair.bottom.center.x;
        const dvY = vy - pair.bottom.center.y;
        const dvZ = vz - pair.bottom.center.z;
        const hV = dvX * pair.axis.x + dvY * pair.axis.y + dvZ * pair.axis.z;
        const rV = Math.hypot(
          dvX - pair.axis.x * hV,
          dvY - pair.axis.y * hV,
          dvZ - pair.axis.z * hV
        );
        if (
          Math.abs(rU - pair.bottom.radius) < 0.25 &&
          Math.abs(rV - pair.bottom.radius) < 0.25 &&
          Math.min(hU, hV) >= -0.25 &&
          Math.max(hU, hV) <= pair.height + 0.25
        ) {
          isCylSeam = true;
          break;
        }
      }
    }
    if (isCylSeam) continue;

    rawSegments.push({ u, v, dx: dx / len, dy: dy / len, dz: dz / len });
  }

  // Merge collinear consecutive segments sharing degree-2 vertices
  const vertToSegs = new Map<number, number[]>();
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    let l1 = vertToSegs.get(seg.u);
    if (!l1) { l1 = []; vertToSegs.set(seg.u, l1); }
    l1.push(i);
    let l2 = vertToSegs.get(seg.v);
    if (!l2) { l2 = []; vertToSegs.set(seg.v, l2); }
    l2.push(i);
  }

  const segUsed = new Uint8Array(rawSegments.length);
  const edges: PrusaEdgeFeature[] = [];
  const mergedVertIds = new Set<number>();

  const otherEnd = (segIdx: number, vid: number) => {
    const s = rawSegments[segIdx];
    return s.u === vid ? s.v : s.u;
  };

  const segDirFrom = (segIdx: number, fromVid: number): [number, number, number] => {
    const s = rawSegments[segIdx];
    return s.u === fromVid ? [s.dx, s.dy, s.dz] : [-s.dx, -s.dy, -s.dz];
  };

  const walkChain = (startVid: number, firstSegIdx: number): { endVid: number } => {
    let currVid = startVid;
    let currSeg = firstSegIdx;
    while (true) {
      segUsed[currSeg] = 1;
      const nextVid = otherEnd(currSeg, currVid);
      const [dirX, dirY, dirZ] = segDirFrom(currSeg, currVid);
      const inc = vertToSegs.get(nextVid);
      if (!inc || inc.length !== 2) {
        return { endVid: nextVid };
      }
      const nextSeg = inc[0] === currSeg ? inc[1] : inc[0];
      if (segUsed[nextSeg]) {
        return { endVid: nextVid };
      }
      const [nDirX, nDirY, nDirZ] = segDirFrom(nextSeg, nextVid);
      const dot = dirX * nDirX + dirY * nDirY + dirZ * nDirZ;
      if (dot <= 0.999) {
        return { endVid: nextVid };
      }
      currVid = nextVid;
      currSeg = nextSeg;
    }
  };

  for (let i = 0; i < rawSegments.length; i++) {
    if (segUsed[i]) continue;
    const seg = rawSegments[i];
    // Walk backward from seg.u and forward from seg.v
    segUsed[i] = 1;

    let startVid = seg.u;
    const incU = vertToSegs.get(seg.u);
    if (incU && incU.length === 2) {
      const prevSeg = incU[0] === i ? incU[1] : incU[0];
      if (!segUsed[prevSeg]) {
        const [pDirX, pDirY, pDirZ] = segDirFrom(prevSeg, seg.u);
        const dot = pDirX * -seg.dx + pDirY * -seg.dy + pDirZ * -seg.dz;
        if (dot > 0.999) {
          startVid = walkChain(seg.u, prevSeg).endVid;
        }
      }
    }

    let endVid = seg.v;
    const incV = vertToSegs.get(seg.v);
    if (incV && incV.length === 2) {
      const nextSeg = incV[0] === i ? incV[1] : incV[0];
      if (!segUsed[nextSeg]) {
        const [nDirX, nDirY, nDirZ] = segDirFrom(nextSeg, seg.v);
        const dot = nDirX * seg.dx + nDirY * seg.dy + nDirZ * seg.dz;
        if (dot > 0.999) {
          endVid = walkChain(seg.v, nextSeg).endVid;
        }
      }
    }

    const startPt = new THREE.Vector3(vertX[startVid], vertY[startVid], vertZ[startVid]);
    const endPt = new THREE.Vector3(vertX[endVid], vertY[endVid], vertZ[endVid]);
    const length = startPt.distanceTo(endPt);
    if (length < 1e-4) continue;

    edges.push({
      id: edges.length,
      start: startPt,
      end: endPt,
      length,
      dir: new THREE.Vector3().subVectors(endPt, startPt).divideScalar(length),
    });
    mergedVertIds.add(startVid);
    mergedVertIds.add(endVid);
  }

  // 6. Step D — Corner Vertices
  const cornerPoints: THREE.Vector3[] = [];
  for (const vid of mergedVertIds) {
    cornerPoints.push(new THREE.Vector3(vertX[vid], vertY[vid], vertZ[vid]));
  }

  const cache: PrusaMeasureCache = {
    planes,
    triToPlaneId,
    circles,
    edges,
    cornerPoints,
    cylinderPairs,
  };
  geometryMeasureCache.set(geometry, cache);
  return cache;
}

const _mvp = new THREE.Matrix4();
const _normalMat = new THREE.Matrix3();
const _vTmp1 = new THREE.Vector3();
const _vTmp2 = new THREE.Vector3();
const _vTmp3 = new THREE.Vector3();

function projectLocalToScreen(
  lx: number,
  ly: number,
  lz: number,
  mvp: THREE.Matrix4,
  halfW: number,
  halfH: number
): { sx: number; sy: number; ndcZ: number } {
  const e = mvp.elements;
  const cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
  const cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
  const cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
  const cw = e[3] * lx + e[7] * ly + e[11] * lz + e[15];
  if (Math.abs(cw) < 1e-7) return { sx: 1e9, sy: 1e9, ndcZ: 2 };
  const invW = 1 / cw;
  return {
    sx: (cx * invW + 1) * halfW,
    sy: (-cy * invW + 1) * halfH,
    ndcZ: cz * invW,
  };
}

function pointToSegmentDist2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function transformNormal(localNormal: THREE.Vector3, matrixWorld: THREE.Matrix4): THREE.Vector3 {
  _normalMat.getNormalMatrix(matrixWorld);
  return localNormal.clone().applyMatrix3(_normalMat).normalize();
}

function buildWorldCircleFeature(
  circle: PrusaCircleFeature,
  matrixWorld: THREE.Matrix4,
  asCenterPoint: boolean
): WorldMeasuredFeature {
  const worldCenter = circle.center.clone().applyMatrix4(matrixWorld);
  const worldNormal = transformNormal(circle.normal, matrixWorld);

  if (asCenterPoint) {
    return {
      uid: `circle-center-${circle.id}`,
      type: 'point',
      point: worldCenter,
      normal: worldNormal,
      label: 'Point (Circle Center)',
      isCircleCenter: true,
      localPoint: circle.center.clone(),
      localNormal: circle.normal.clone(),
    };
  }

  const worldLoop = circle.loopPoints.map((p) => p.clone().applyMatrix4(matrixWorld));
  let rSum = 0;
  for (let i = 0; i < worldLoop.length; i++) {
    rSum += worldLoop[i].distanceTo(worldCenter);
  }
  const worldRadius = worldLoop.length > 0 ? rSum / worldLoop.length : circle.radius;
  const worldDiameter = worldRadius * 2;

  return {
    uid: `circle-${circle.id}`,
    type: 'circle',
    point: worldCenter,
    normal: worldNormal,
    radius: worldRadius,
    diameter: worldDiameter,
    circlePoints: worldLoop,
    label: `Circle (Diameter: ${worldDiameter.toFixed(3)} mm)`,
    localPoint: circle.center.clone(),
    localNormal: circle.normal.clone(),
    localCirclePoints: circle.loopPoints.map((p) => p.clone()),
  };
}

function buildWorldEdgeFeature(
  uid: string,
  localStart: THREE.Vector3,
  localEnd: THREE.Vector3,
  matrixWorld: THREE.Matrix4
): WorldMeasuredFeature {
  const worldStart = localStart.clone().applyMatrix4(matrixWorld);
  const worldEnd = localEnd.clone().applyMatrix4(matrixWorld);
  const worldMid = worldStart.clone().add(worldEnd).multiplyScalar(0.5);
  const length = worldStart.distanceTo(worldEnd);
  return {
    uid,
    type: 'edge',
    point: worldMid,
    startPoint: worldStart,
    endPoint: worldEnd,
    length,
    label: `Edge (Length: ${length.toFixed(3)} mm)`,
    localPoint: localStart.clone().add(localEnd).multiplyScalar(0.5),
    localStartPoint: localStart.clone(),
    localEndPoint: localEnd.clone(),
  };
}

/**
 * Re-project an existing WorldMeasuredFeature after model transform/scale changes.
 */
export function reprojectWorldFeature(
  feat: WorldMeasuredFeature,
  matrixWorld: THREE.Matrix4
): WorldMeasuredFeature {
  if (feat.type === 'point' && feat.localPoint) {
    return {
      ...feat,
      point: feat.localPoint.clone().applyMatrix4(matrixWorld),
      normal: feat.localNormal ? transformNormal(feat.localNormal, matrixWorld) : feat.normal,
    };
  }
  if (feat.type === 'edge' && feat.localStartPoint && feat.localEndPoint) {
    return buildWorldEdgeFeature(feat.uid, feat.localStartPoint, feat.localEndPoint, matrixWorld);
  }
  if (feat.type === 'circle' && feat.localPoint && feat.localCirclePoints) {
    const worldCenter = feat.localPoint.clone().applyMatrix4(matrixWorld);
    const worldNormal = feat.localNormal ? transformNormal(feat.localNormal, matrixWorld) : feat.normal;
    const worldLoop = feat.localCirclePoints.map((p) => p.clone().applyMatrix4(matrixWorld));
    let rSum = 0;
    for (let i = 0; i < worldLoop.length; i++) rSum += worldLoop[i].distanceTo(worldCenter);
    const worldRadius = worldLoop.length > 0 ? rSum / worldLoop.length : feat.radius || 0;
    const worldDiameter = worldRadius * 2;
    return {
      ...feat,
      point: worldCenter,
      normal: worldNormal,
      radius: worldRadius,
      diameter: worldDiameter,
      circlePoints: worldLoop,
      label: `Circle (Diameter: ${worldDiameter.toFixed(3)} mm)`,
    };
  }
  if (feat.type === 'plane' && feat.localPoint && feat.localNormal) {
    return {
      ...feat,
      point: feat.localPoint.clone().applyMatrix4(matrixWorld),
      normal: transformNormal(feat.localNormal, matrixWorld),
    };
  }
  return feat;
}

/**
 * PrusaSlicer-parity screen-space + topological feature picker.
 */
export function pickPrusaFeature(
  mesh: THREE.Mesh,
  hit: THREE.Intersection,
  camera: THREE.Camera,
  viewportWidth: number,
  viewportHeight: number,
  filter: PrusaMeasureFilter,
  shiftPointMode: boolean
): WorldMeasuredFeature {
  mesh.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);

  const cache = buildPrusaMeasureCache(mesh.geometry);
  const halfW = viewportWidth * 0.5;
  const halfH = viewportHeight * 0.5;

  // MVP: projectionMatrix * matrixWorldInverse * mesh.matrixWorld
  _mvp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);

  // Project raycast hit point to screen pixels
  const hitWorld = hit.point.clone();
  const localHit = hitWorld.clone().applyMatrix4(mesh.matrixWorld.clone().invert());

  const hitNdc = hitWorld.clone().project(camera);
  const mx = (hitNdc.x + 1) * halfW;
  const my = (-hitNdc.y + 1) * halfH;

  // Helper: find nearest circle center in screen space
  const pickNearestCircleCenter = (maxPx: number): PrusaCircleFeature | null => {
    let best: PrusaCircleFeature | null = null;
    let bestDist = maxPx;
    for (let i = 0; i < cache.circles.length; i++) {
      const c = cache.circles[i];
      const p = projectLocalToScreen(c.center.x, c.center.y, c.center.z, _mvp, halfW, halfH);
      if (p.ndcZ < -1 || p.ndcZ > 1.05) continue;
      const d = Math.hypot(mx - p.sx, my - p.sy);
      if (d < bestDist) {
        bestDist = d;
        best = c;
      }
    }
    return best;
  };

  // Helper: find nearest corner vertex in screen space (only on front/near hit depth)
  const pickNearestCorner = (maxPx: number): { idx: number; pt: THREE.Vector3 } | null => {
    let bestIdx = -1;
    let bestDist = maxPx;
    for (let i = 0; i < cache.cornerPoints.length; i++) {
      const cp = cache.cornerPoints[i];
      const p = projectLocalToScreen(cp.x, cp.y, cp.z, _mvp, halfW, halfH);
      if (p.ndcZ < -1 || p.ndcZ > 1.05) continue;
      if (p.ndcZ > hitNdc.z + 0.025) continue; // avoid snapping through backfaces
      const d = Math.hypot(mx - p.sx, my - p.sy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx !== -1 ? { idx: bestIdx, pt: cache.cornerPoints[bestIdx] } : null;
  };

  // Helper: find nearest circle rim in screen space
  const pickNearestCircleRim = (maxPx: number): PrusaCircleFeature | null => {
    let best: PrusaCircleFeature | null = null;
    let bestDist = maxPx;
    for (let i = 0; i < cache.circles.length; i++) {
      const c = cache.circles[i];
      const pts = c.loopPoints;
      if (pts.length < 3) continue;
      let prev = projectLocalToScreen(pts[pts.length - 1].x, pts[pts.length - 1].y, pts[pts.length - 1].z, _mvp, halfW, halfH);
      for (let k = 0; k < pts.length; k++) {
        const curr = projectLocalToScreen(pts[k].x, pts[k].y, pts[k].z, _mvp, halfW, halfH);
        if (prev.ndcZ <= hitNdc.z + 0.03 && curr.ndcZ <= hitNdc.z + 0.03) {
          const d = pointToSegmentDist2D(mx, my, prev.sx, prev.sy, curr.sx, curr.sy);
          if (d < bestDist) {
            bestDist = d;
            best = c;
          }
        }
        prev = curr;
      }
    }
    return best;
  };

  // Helper: find nearest merged edge in screen space
  const pickNearestEdge = (maxPx: number): PrusaEdgeFeature | null => {
    let best: PrusaEdgeFeature | null = null;
    let bestDist = maxPx;
    for (let i = 0; i < cache.edges.length; i++) {
      const e = cache.edges[i];
      const p0 = projectLocalToScreen(e.start.x, e.start.y, e.start.z, _mvp, halfW, halfH);
      const p1 = projectLocalToScreen(e.end.x, e.end.y, e.end.z, _mvp, halfW, halfH);
      if (p0.ndcZ > hitNdc.z + 0.03 && p1.ndcZ > hitNdc.z + 0.03) continue;
      const d = pointToSegmentDist2D(mx, my, p0.sx, p0.sy, p1.sx, p1.sy);
      if (d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  };

  // Helper: detect cylinder wall generator edge at hit point
  const pickCylinderGeneratorEdge = (): WorldMeasuredFeature | null => {
    if (cache.cylinderPairs.length === 0 || hit.faceIndex == null) return null;
    const hitPlaneId =
      hit.faceIndex < cache.triToPlaneId.length ? cache.triToPlaneId[hit.faceIndex] : -1;
    const localNormal = hit.face ? hit.face.normal : null;

    for (let i = 0; i < cache.cylinderPairs.length; i++) {
      const pair = cache.cylinderPairs[i];
      if (
        hitPlaneId !== -1 &&
        (hitPlaneId === pair.top.planeId || hitPlaneId === pair.bottom.planeId)
      ) {
        continue;
      }
      if (localNormal && Math.abs(localNormal.dot(pair.axis)) > 0.45) continue;

      const rel = _vTmp2.subVectors(localHit, pair.bottom.center);
      const h = rel.dot(pair.axis);
      if (h < -0.2 || h > pair.height + 0.2) continue;

      const radial = _vTmp3.copy(rel).addScaledVector(pair.axis, -h);
      const rLen = radial.length();
      if (Math.abs(rLen - pair.bottom.radius) > Math.max(0.4, pair.bottom.radius * 0.08)) continue;
      if (rLen < 1e-5) continue;
      radial.divideScalar(rLen);

      const { u, v } = buildOrthonormalBasis(pair.axis);
      const thetaDeg = Math.round(
        (Math.atan2(radial.dot(v), radial.dot(u)) * 180) / Math.PI / 4
      ) * 4;
      const localStart = pair.bottom.center.clone().addScaledVector(radial, pair.bottom.radius);
      const localEnd = pair.top.center.clone().addScaledVector(radial, pair.top.radius);

      return buildWorldEdgeFeature(`cyl-gen-${i}-${thetaDeg}`, localStart, localEnd, mesh.matrixWorld);
    }
    return null;
  };

  const makeSurfacePoint = (): WorldMeasuredFeature => {
    const worldNormal = hit.face ? transformNormal(hit.face.normal, mesh.matrixWorld) : undefined;
    return {
      uid: `pt-${Math.round(localHit.x * 10)}-${Math.round(localHit.y * 10)}-${Math.round(localHit.z * 10)}`,
      type: 'point',
      point: hitWorld,
      normal: worldNormal,
      label: 'Point',
      localPoint: localHit.clone(),
      localNormal: hit.face ? hit.face.normal.clone() : undefined,
    };
  };

  const makePlaneFeature = (plane: PrusaPlaneRegion): WorldMeasuredFeature => {
    const worldOrigin = plane.origin.clone().applyMatrix4(mesh.matrixWorld);
    const worldNormal = transformNormal(plane.normal, mesh.matrixWorld);
    return {
      uid: `plane-${plane.id}`,
      type: 'plane',
      point: worldOrigin,
      normal: worldNormal,
      planePositions: plane.positions,
      label: 'Plane',
      localPoint: plane.origin.clone(),
      localNormal: plane.normal.clone(),
    };
  };

  // Point Selection Mode (Shift held OR explicit Point filter)
  if (shiftPointMode || filter === 'point') {
    const cc = pickNearestCircleCenter(14);
    if (cc) return buildWorldCircleFeature(cc, mesh.matrixWorld, true);

    const corner = pickNearestCorner(12);
    if (corner) {
      return {
        uid: `corner-${corner.idx}`,
        type: 'point',
        point: corner.pt.clone().applyMatrix4(mesh.matrixWorld),
        label: 'Point',
        localPoint: corner.pt.clone(),
      };
    }
    return makeSurfacePoint();
  }

  // Explicit filter overrides
  if (filter === 'circle') {
    const rim = pickNearestCircleRim(28) || pickNearestCircleCenter(28);
    if (rim) return buildWorldCircleFeature(rim, mesh.matrixWorld, false);
    if (hit.faceIndex != null && hit.faceIndex < cache.triToPlaneId.length) {
      const pid = cache.triToPlaneId[hit.faceIndex];
      const circleOnPlane = cache.circles.find((c) => c.planeId === pid);
      if (circleOnPlane) return buildWorldCircleFeature(circleOnPlane, mesh.matrixWorld, false);
    }
    return makeSurfacePoint();
  }

  if (filter === 'edge') {
    const edge = pickNearestEdge(24);
    if (edge) return buildWorldEdgeFeature(`edge-${edge.id}`, edge.start, edge.end, mesh.matrixWorld);
    const cylGen = pickCylinderGeneratorEdge();
    if (cylGen) return cylGen;
    return makeSurfacePoint();
  }

  if (filter === 'plane') {
    if (hit.faceIndex != null && hit.faceIndex < cache.triToPlaneId.length) {
      const pid = cache.triToPlaneId[hit.faceIndex];
      if (pid >= 0 && cache.planes[pid]) {
        return makePlaneFeature(cache.planes[pid]);
      }
    }
    return makeSurfacePoint();
  }

  // Filter === 'auto' (PrusaSlicer effortless priority chain)
  // Priority 1: Circle Center dot within 11px
  const cc = pickNearestCircleCenter(11);
  if (cc) return buildWorldCircleFeature(cc, mesh.matrixWorld, true);

  // Priority 2: Corner vertex within 9px
  const corner = pickNearestCorner(9);
  if (corner) {
    return {
      uid: `corner-${corner.idx}`,
      type: 'point',
      point: corner.pt.clone().applyMatrix4(mesh.matrixWorld),
      label: 'Point',
      localPoint: corner.pt.clone(),
    };
  }

  // Priority 3: Circle rim within 13px
  const rim = pickNearestCircleRim(13);
  if (rim) return buildWorldCircleFeature(rim, mesh.matrixWorld, false);

  // Priority 4: Merged feature edge within 11px
  const edge = pickNearestEdge(11);
  if (edge) return buildWorldEdgeFeature(`edge-${edge.id}`, edge.start, edge.end, mesh.matrixWorld);

  // Priority 5: Cylinder wall generator edge (before flat strip plane)
  const cylGen = pickCylinderGeneratorEdge();
  if (cylGen) return cylGen;

  // Priority 6: Coplanar Plane region (area > 0.5 mm^2)
  if (hit.faceIndex != null && hit.faceIndex < cache.triToPlaneId.length) {
    const pid = cache.triToPlaneId[hit.faceIndex];
    if (pid >= 0 && cache.planes[pid] && cache.planes[pid].area > 0.5) {
      return makePlaneFeature(cache.planes[pid]);
    }
  }

  return makeSurfacePoint();
}

function closestPointsBetweenSegments(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3
): { a: THREE.Vector3; b: THREE.Vector3 } {
  const d1 = new THREE.Vector3().subVectors(q1, p1);
  const d2 = new THREE.Vector3().subVectors(q2, p2);
  const r = new THREE.Vector3().subVectors(p1, p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);

  let s = 0;
  let t = 0;
  const EPS = 1e-8;

  if (a <= EPS && e <= EPS) {
    return { a: p1.clone(), b: p2.clone() };
  }
  if (a <= EPS) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      if (denom > EPS) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        // Parallel segments: anchor from midpoint of segment 1
        s = 0.5;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  return {
    a: p1.clone().addScaledVector(d1, s),
    b: p2.clone().addScaledVector(d2, t),
  };
}

function closestPointOnSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 {
  const ab = new THREE.Vector3().subVectors(b, a);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-10) return a.clone();
  const t = Math.max(0, Math.min(1, new THREE.Vector3().subVectors(p, a).dot(ab) / lenSq));
  return a.clone().addScaledVector(ab, t);
}

/**
 * Compute exact mathematical distances, angles, orthogonal deltas, and 3D dimension arrow anchors
 * for any pair of WorldMeasuredFeature selections.
 */
export function computePrusaMeasurement(
  sel1: WorldMeasuredFeature,
  sel2: WorldMeasuredFeature
): PrusaMeasurementResult {
  let anchorA = sel1.point.clone();
  let anchorB = sel2.point.clone();
  let perpendicularDistance: number | null = null;
  let angleDeg: number | null = null;

  const isPlane1 = sel1.type === 'plane' && Boolean(sel1.normal);
  const isPlane2 = sel2.type === 'plane' && Boolean(sel2.normal);
  const isEdge1 = sel1.type === 'edge' && Boolean(sel1.startPoint && sel1.endPoint);
  const isEdge2 = sel2.type === 'edge' && Boolean(sel2.startPoint && sel2.endPoint);
  const isCircle1 = sel1.type === 'circle' && Boolean(sel1.normal);
  const isCircle2 = sel2.type === 'circle' && Boolean(sel2.normal);

  if (isPlane1 && isPlane2) {
    const n1 = sel1.normal!.clone().normalize();
    const n2 = sel2.normal!.clone().normalize();
    const dot = Math.max(-1, Math.min(1, n1.dot(n2)));
    angleDeg = THREE.MathUtils.radToDeg(Math.acos(dot));
    const diff = new THREE.Vector3().subVectors(sel2.point, sel1.point);
    const perp = Math.abs(diff.dot(n1));
    perpendicularDistance = perp;
    if (Math.abs(dot) > 0.998) {
      // Parallel planes: draw crisp perpendicular arrow from sel1.point to plane 2
      anchorA = sel1.point.clone();
      anchorB = sel1.point.clone().addScaledVector(n1, diff.dot(n1));
    }
  } else if ((isPlane1 && !isPlane2 && !isEdge2) || (!isPlane1 && !isEdge1 && isPlane2)) {
    const planeFeat = isPlane1 ? sel1 : sel2;
    const otherFeat = isPlane1 ? sel2 : sel1;
    const n = planeFeat.normal!.clone().normalize();
    const signedDist = new THREE.Vector3().subVectors(otherFeat.point, planeFeat.point).dot(n);
    const foot = otherFeat.point.clone().addScaledVector(n, -signedDist);
    perpendicularDistance = Math.abs(signedDist);
    if (isPlane1) {
      anchorA = foot;
      anchorB = otherFeat.point.clone();
    } else {
      anchorA = otherFeat.point.clone();
      anchorB = foot;
    }
    if (otherFeat.normal) {
      const dot = Math.max(-1, Math.min(1, n.dot(otherFeat.normal.clone().normalize())));
      angleDeg = THREE.MathUtils.radToDeg(Math.acos(dot));
    }
  } else if (isEdge1 && isEdge2) {
    const d1 = new THREE.Vector3().subVectors(sel1.endPoint!, sel1.startPoint!).normalize();
    const d2 = new THREE.Vector3().subVectors(sel2.endPoint!, sel2.startPoint!).normalize();
    const absDot = Math.max(0, Math.min(1, Math.abs(d1.dot(d2))));
    angleDeg = THREE.MathUtils.radToDeg(Math.acos(absDot));
    const cp = closestPointsBetweenSegments(
      sel1.startPoint!,
      sel1.endPoint!,
      sel2.startPoint!,
      sel2.endPoint!
    );
    anchorA = cp.a;
    anchorB = cp.b;
    if (absDot > 0.998) {
      // Parallel lines: exact perpendicular line-to-line distance
      const mid1 = sel1.point.clone();
      const proj = new THREE.Vector3().subVectors(mid1, sel2.startPoint!).dot(d2);
      const foot = sel2.startPoint!.clone().addScaledVector(d2, proj);
      perpendicularDistance = mid1.distanceTo(foot);
      anchorA = mid1;
      anchorB = foot;
    } else {
      perpendicularDistance = anchorA.distanceTo(anchorB);
    }
  } else if ((isEdge1 && isPlane2) || (isPlane1 && isEdge2)) {
    const edgeFeat = isEdge1 ? sel1 : sel2;
    const planeFeat = isEdge1 ? sel2 : sel1;
    const dir = new THREE.Vector3().subVectors(edgeFeat.endPoint!, edgeFeat.startPoint!).normalize();
    const n = planeFeat.normal!.clone().normalize();
    const sinAngle = Math.max(0, Math.min(1, Math.abs(dir.dot(n))));
    angleDeg = THREE.MathUtils.radToDeg(Math.asin(sinAngle));

    // Pick closest endpoint or midpoint projected to plane
    const dStart = Math.abs(new THREE.Vector3().subVectors(edgeFeat.startPoint!, planeFeat.point).dot(n));
    const dEnd = Math.abs(new THREE.Vector3().subVectors(edgeFeat.endPoint!, planeFeat.point).dot(n));
    const chosen = Math.abs(dStart - dEnd) < 0.05 ? edgeFeat.point : dStart < dEnd ? edgeFeat.startPoint! : edgeFeat.endPoint!;
    const signedD = new THREE.Vector3().subVectors(chosen, planeFeat.point).dot(n);
    const foot = chosen.clone().addScaledVector(n, -signedD);
    perpendicularDistance = Math.abs(signedD);
    if (isEdge1) {
      anchorA = chosen.clone();
      anchorB = foot;
    } else {
      anchorA = foot;
      anchorB = chosen.clone();
    }
  } else if ((isEdge1 && !isEdge2 && !isPlane2) || (!isEdge1 && !isPlane1 && isEdge2)) {
    const edgeFeat = isEdge1 ? sel1 : sel2;
    const otherFeat = isEdge1 ? sel2 : sel1;
    const cp = closestPointOnSegment(otherFeat.point, edgeFeat.startPoint!, edgeFeat.endPoint!);
    const dir = new THREE.Vector3().subVectors(edgeFeat.endPoint!, edgeFeat.startPoint!).normalize();
    const toPt = new THREE.Vector3().subVectors(otherFeat.point, edgeFeat.startPoint!);
    const lineFoot = edgeFeat.startPoint!.clone().addScaledVector(dir, toPt.dot(dir));
    perpendicularDistance = otherFeat.point.distanceTo(lineFoot);
    if (isEdge1) {
      anchorA = cp;
      anchorB = otherFeat.point.clone();
    } else {
      anchorA = otherFeat.point.clone();
      anchorB = cp;
    }
  } else if (isCircle1 && isCircle2) {
    const n1 = sel1.normal!.clone().normalize();
    const n2 = sel2.normal!.clone().normalize();
    const dot = Math.max(-1, Math.min(1, n1.dot(n2)));
    angleDeg = THREE.MathUtils.radToDeg(Math.acos(dot));
    if (Math.abs(dot) > 0.998) {
      perpendicularDistance = Math.abs(
        new THREE.Vector3().subVectors(sel2.point, sel1.point).dot(n1)
      );
    }
  } else if (sel1.normal || sel2.normal) {
    const refNorm = (sel1.normal || sel2.normal)!.clone().normalize();
    perpendicularDistance = Math.abs(
      new THREE.Vector3().subVectors(anchorB, anchorA).dot(refNorm)
    );
  }

  const directDistance = anchorA.distanceTo(anchorB);
  return {
    directDistance,
    perpendicularDistance,
    angleDeg,
    dx: Math.abs(anchorB.x - anchorA.x),
    dy: Math.abs(anchorB.z - anchorA.z),
    dz: Math.abs(anchorB.y - anchorA.y),
    anchorA,
    anchorB,
  };
}
