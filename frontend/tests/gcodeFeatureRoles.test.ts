import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, FEATURE_PRESENTATION, collectLayerSegments, countFeatureSegments, buildBeadGeometry } from '../src/utils/gcodeGeometry.ts';

test('native extrusion subtypes retain their role, dimensions, ordering and geometry once', () => {
  const roles = ['overhang', 'bridge', 'internalBridge', 'supportInterface', 'gap', 'top', 'bottom', 'ironing', 'other'];
  const paths = Object.fromEntries(roles.map((role, i) => [role, [[i, 10, i+1, 10]]]));
  const metadata = Object.fromEntries(roles.map((role, i) => [role, [[.4 + i/100, .2, .2, .2, roles.length-i, 30+i, 1200+i, .5, ...(role === 'other' ? ['Vendor role'] : [])]]]));
  const layer = { z: .2, paths, path_metadata: metadata };
  const segments = collectLayerSegments(layer);
  assert.equal(segments.length, roles.length);
  assert.deepEqual(segments.map(segment => segment.feature), [...roles].reverse());
  assert.equal(segments[0].sourceRole, 'Vendor role');
  assert.equal(segments.at(-1)!.width, .4);
  assert.equal(segments.at(-1)!.height, .2);
  const geometry = buildBeadGeometry(segments);
  assert.equal(geometry.segmentCount, roles.length);
  assert.deepEqual([...new Set(geometry.features)].sort((a,b) => a-b), roles.map(role => FEATURES.indexOf(role as any)).sort((a,b)=>a-b));
  const counts = countFeatureSegments([layer]);
  assert.equal(Object.values(counts).reduce((sum, count) => sum+count, 0), roles.length);
  assert.ok(roles.every(role => counts[role] === 1));
});

test('preview colors distinguish requested infill, overhang and support roles', () => {
  assert.equal(FEATURE_PRESENTATION.infill.color, '#ef4444');
  assert.equal(FEATURE_PRESENTATION.overhang.color, '#3b82f6');
  assert.equal(FEATURE_PRESENTATION.support.color, '#22c55e');
  assert.notEqual(FEATURE_PRESENTATION.supportInterface.color, FEATURE_PRESENTATION.support.color);
  assert.ok(FEATURES.every(feature => FEATURE_PRESENTATION[feature].label && FEATURE_PRESENTATION[feature].color));
});

test('legacy six-role and contour-only previews remain accepted without duplication', () => {
  const paths = { outer: [[0, 0, 1, 0]], infill: [[1, 0, 2, 0]], support: [[2, 0, 3, 0]] };
  const layer = { z: .2, paths, contours: paths.outer };
  assert.equal(collectLayerSegments(layer).length, 3);
  assert.equal(Object.values(countFeatureSegments([layer])).reduce((sum, count) => sum+count, 0), 3);
  assert.equal(collectLayerSegments({ z: .2, contours: [[0, 0, 1, 0]] }).length, 1);
  assert.equal(countFeatureSegments([{ contours: [[0, 0, 1, 0]] }]).outer, 1);
});
