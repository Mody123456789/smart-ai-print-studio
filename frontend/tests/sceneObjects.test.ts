import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { splitConnectedGeometry, groundMesh, exportMeshesAsStl } from '../src/utils/sceneObjects.ts';

function combined(...geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const values: number[] = [];
  for (const source of geometries) {
    const geometry = source.index ? source.toNonIndexed() : source;
    values.push(...geometry.getAttribute('position').array);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(values, 3));
  return geometry;
}

test('three disconnected shells become independent grounded objects with original XY positions', () => {
  const geometry = combined(
    new THREE.BoxGeometry(10, 10, 10).translate(-20, 20, 0),
    new THREE.BoxGeometry(10, 20, 10).translate(0, 35, 0),
    new THREE.BoxGeometry(10, 10, 10).translate(20, 50, 0));
  const parts = splitConnectedGeometry(geometry);
  assert.equal(parts.length, 3);
  const meshes = parts.map((part) => new THREE.Mesh(part));
  meshes.forEach(groundMesh);
  for (const mesh of meshes) assert.ok(Math.abs(new THREE.Box3().setFromObject(mesh).min.y) < 1e-6);
  assert.deepEqual(meshes.map((mesh) => new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).x), [-20, 0, 20]);
  meshes[0].position.x += 7;
  assert.equal(meshes[1].position.x, 0);
});

test('shells touching at only a vertex remain independently splittable', () => {
  const parts = splitConnectedGeometry(combined(new THREE.BoxGeometry(10, 10, 10),
    new THREE.BoxGeometry(10, 10, 10).translate(10, 10, 10)));
  assert.equal(parts.length, 2);
});

test('STL export preserves every object, exact transforms, printer coordinates and triangle count', () => {
  const a = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30));
  a.position.set(50, 60, 70); a.rotation.z = Math.PI / 2; a.scale.set(2, 1, 1);
  groundMesh(a);
  const b = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
  b.position.set(100, 30, 100); groundMesh(b);
  const output = exportMeshesAsStl([a, b], 220);
  assert.equal(new DataView(output).getUint32(80, true), 24);
  const parsed = new STLLoader().parse(output);
  parsed.computeBoundingBox();
  assert.ok(Math.abs(parsed.boundingBox!.min.z) < 1e-6);
  const original = new THREE.Box3().setFromObject(a).union(new THREE.Box3().setFromObject(b));
  const bounds = parsed.boundingBox!;
  assert.equal(bounds.min.x, original.min.x);
  assert.equal(bounds.max.x, original.max.x);
  assert.equal(bounds.min.y, 220 - original.max.z);
  assert.equal(bounds.max.y, 220 - original.min.z);
  assert.ok(Math.abs(bounds.max.z - original.max.y) < 1e-5);
});

test('empty plates and invalid coordinates do not produce printable files', () => {
  assert.throws(() => exportMeshesAsStl([], 220), /no printable triangles/);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  mesh.position.x = NaN;
  assert.throws(() => exportMeshesAsStl([mesh], 220), /invalid coordinates/);
});
