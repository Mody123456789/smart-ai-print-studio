import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectLayerSegments, buildBeadGeometry } from '../src/utils/gcodeGeometry.ts';

function jointVertices(geometry: ReturnType<typeof buildBeadGeometry>, segment: number, plane: (x: number, y: number, z: number) => number) {
  const result = new Set<string>();
  const from = segment ? geometry.segmentIndexEnds[segment - 1] : 0;
  for (let i = from; i < geometry.segmentIndexEnds[segment]; i++) {
    const p = geometry.indices[i] * 3;
    const xyz = Array.from(geometry.positions.slice(p, p + 3));
    if (Math.abs(plane(xyz[0], xyz[1], xyz[2])) < 0.00001)
      result.add(xyz.map(v => Math.abs(v) < 0.000001 ? '0.00000' : v.toFixed(5)).join(','));
  }
  return [...result].sort();
}

function assertOutwardFaces(geometry: ReturnType<typeof buildBeadGeometry>) {
  const { positions: p, normals: n, indices } = geometry;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ab = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const ac = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const d = cross.reduce((sum, v, j) => sum + v * (n[a + j] + n[b + j] + n[c + j]), 0);
    assert.ok(d >= -1e-8, `inward face ${i / 3}, dot=${d}`);
  }
}

test('segments retain native widths, heights, supports and execution order', () => {
  const layer = {
    z: 0.4,
    paths: { outer: [[10, 20, 20, 20]], support: [[0, 0, 10, 0]] },
    path_metadata: { outer: [[0.31, 0.12, 0.4, 0.4, 5]], support: [[0.6, 0.3, 0.4, 0.4, 2]] },
  };
  const segments = collectLayerSegments(layer, 0.45, 0.2);
  assert.deepEqual(segments.map(s => s.feature), ['support', 'outer']);
  assert.equal(segments[1].width, 0.31);
  assert.equal(segments[1].height, 0.12);
});

test('beads retain physical dimensions and outward winding on upper faces', () => {
  const segments = collectLayerSegments({
    z: 0.2, paths: { solid: [[1, 2, 11, 2]] },
    path_metadata: { solid: [[0.6, 0.2, 0.2, 0.2, 0]] },
  });
  const geometry = buildBeadGeometry(segments);
  const p = geometry.positions;
  const ys = Array.from(p).filter((_, i) => i % 3 === 1);
  const zs = Array.from(p).filter((_, i) => i % 3 === 2);
  assert.ok(Math.abs(Math.max(...ys) - 0.2) < 1e-6);
  assert.ok(Math.abs(Math.min(...ys)) < 1e-6);
  assert.ok(Math.abs(Math.max(...zs) - Math.min(...zs) - 0.6) < 1e-6);
  let checkedTop = false;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const a = geometry.indices[i] * 3, b = geometry.indices[i + 1] * 3, c = geometry.indices[i + 2] * 3;
    const ab = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const ac = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const n = geometry.normals;
    const dot = cross.reduce((s, v, j) => s + v * (n[a + j] + n[b + j] + n[c + j]), 0);
    assert.ok(dot > 0, 'triangle and lighting normal must agree');
    if (cross[1] > 0) checkedTop = true;
  }
  assert.ok(checkedTop);
});

test('connected paths share the same cut plane without top gaps', () => {
  const segments = collectLayerSegments({ z: 0.2, paths: { outer: [[0, 0, 10, 0], [10, 0, 10, 10]] } });
  const geometry = buildBeadGeometry(segments);
  const first = jointVertices(geometry, 0, (x, _, z) => x + z - 10);
  const second = jointVertices(geometry, 1, (x, _, z) => x + z - 10);
  assert.ok(first.length >= 8);
  assert.deepEqual(first, second);
});

test('closed perimeters meet at the same seam plane', () => {
  const segments = collectLayerSegments({ z: 0.2, paths: { outer: [
    [0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0],
  ] } });
  const geometry = buildBeadGeometry(segments);
  assert.deepEqual(jointVertices(geometry, 0, (x, _, z) => x - z), jointVertices(geometry, 3, (x, _, z) => x - z));
  assertOutwardFaces(geometry);
});

test('actual short Benchy brim turns and changing Arachne widths have no folded upper faces', () => {
  // Reduced from layer 1 of uploads/3DBenchy_orca_sliced.gcode. The middle
  // .213mm move is shorter than its .5mm bead and turns about 95 degrees.
  // Independent mitred rings inverted upper triangles on this real path.
  const paths = [
    [107.878, 103.701, 107.812, 103.288], [107.812, 103.288, 107.789, 102.835],
    [107.789, 102.835, 107.796, 101.999], [107.796, 101.999, 107.777, 101.787],
    [107.777, 101.787, 108.327, 101.802], [108.327, 101.802, 111.96, 101.807],
  ];
  for (const widths of [[0.5, 0.5, 0.5, 0.5, 0.5, 0.5], [0.5, 0.61, 0.36, 0.77, 0.35, 0.45]]) {
    const segments = collectLayerSegments({ z: 0.24, paths: { brim: paths },
      path_metadata: { brim: widths.map((w, i) => [w, 0.24, 0.24, 0.24, i]) } });
    const geometry = buildBeadGeometry(segments);
    assert.equal(geometry.segmentCount, paths.length);
    assertOutwardFaces(geometry);
  }
});

test('helical moves retain Z endpoints and variable extrusion height', () => {
  const segments = collectLayerSegments({ z: 0.3, paths: { outer: [[0, 0, 10, 0]] },
    path_metadata: { outer: [[0.4, 0.12, 0.3, 0.4, 0]] } });
  assert.equal(segments[0].zStart, 0.3);
  assert.equal(segments[0].zEnd, 0.4);
  assert.equal(segments[0].height, 0.12);
});

test('large inputs preserve every layer and every segment', () => {
  const segments = collectLayerSegments({ z: 0.2, paths: { infill: Array.from({ length: 150001 }, (_, i) => [i, 0, i + 1, 0]) } });
  assert.equal(segments.length, 150001);
  const geometry = buildBeadGeometry(segments.slice(0, 1000));
  assert.equal(geometry.segmentCount, 1000);
});
