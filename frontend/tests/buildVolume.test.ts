import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { getBuildVolumeIssues, getMeshDimensions, applyPrinterScale, readPrinterScale } from '../src/utils/buildVolume.ts';

test('nonuniform printer XYZ scale changes width, depth, height on the matching physical axes', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(60, 48, 31));
  applyPrinterScale(mesh, { x: 100, y: 200, z: 300 });
  assert.deepEqual(getMeshDimensions(mesh), { width: 60, depth: 62, height: 144 });
  assert.deepEqual(readPrinterScale(mesh), { x: 100, y: 200, z: 300 });
});

test('physical dimensions reflect instance scale and rotation without changing geometry', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(60, 48, 31));
  mesh.scale.set(2, 1, .5);
  mesh.rotation.y = Math.PI / 2;
  const dimensions = getMeshDimensions(mesh);
  assert.ok(Math.abs(dimensions.width - 15.5) < .001);
  assert.ok(Math.abs(dimensions.depth - 120) < .001);
  assert.ok(Math.abs(dimensions.height - 48) < .001);
  assert.equal(mesh.geometry.parameters.width, 60);
});

test('190 mm object fits 250 by 210 bed at true millimetre size', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(190, 20, 190));
  mesh.position.set(125, 10, 105);
  assert.deepEqual(getBuildVolumeIssues([mesh], { x: 250, y: 210, z: 210 }), []);
  assert.equal(getMeshDimensions(mesh).width, 190);
});

test('reports oversize, off-plate and below-bed geometry instead of auto-shrinking', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(260, 20, 190));
  mesh.name = 'large.stl'; mesh.position.set(125, 10, 105);
  assert.match(getBuildVolumeIssues([mesh], { x: 250, y: 210, z: 210 })[0].reason, /outside|exceeds/i);
  mesh.scale.x = .5; mesh.position.y = -1;
  assert.match(getBuildVolumeIssues([mesh], { x: 250, y: 210, z: 210 })[0].reason, /below/i);
  assert.equal(mesh.geometry.parameters.width, 260);
});

test('decorative children do not change printable dimensions or bounds', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
  mesh.position.set(125, 10, 105);
  mesh.add(new THREE.Mesh(new THREE.BoxGeometry(2000, 2000, 2000)));
  assert.equal(getMeshDimensions(mesh).width, 20);
  assert.deepEqual(getBuildVolumeIssues([mesh], { x: 250, y: 210, z: 210 }), []);
});

test('nonfinite transforms and invalid build volumes never pass validation', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  mesh.position.x = NaN;
  assert.ok(getBuildVolumeIssues([mesh], { x: 250, y: 210, z: 210 }).length);
  mesh.position.set(125, 5, 105);
  assert.ok(getBuildVolumeIssues([mesh], { x: 0, y: 210, z: 210 }).length);
});
