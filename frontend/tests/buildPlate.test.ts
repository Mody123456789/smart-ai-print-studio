import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { alignOrcaBedGeometry, drawBuildPlateTexture, fetchBuildPlateAssets, loadBuildPlatePresentation } from '../src/utils/buildPlate.ts';

test('official STL keeps its native millimetres and authored center rather than fitting its bounding box', () => {
  const bytes = readFileSync(new URL('../../.vendor/OrcaSlicer/resources/profiles/Prusa/mk3_bed.stl', import.meta.url));
  const original = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  original.computeBoundingBox();
  const originalBounds = original.boundingBox!.clone();
  const geometry = original.clone();
  const first = new THREE.Vector3().fromBufferAttribute(original.getAttribute('position'), 0);
  alignOrcaBedGeometry(geometry, 250, 210);
  const mapped = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('position'), 0);
  assert.ok(Math.abs(mapped.x - (first.x + 125)) < 0.001);
  assert.ok(Math.abs(mapped.y - (first.z - 0.45)) < 0.001);
  assert.ok(Math.abs(mapped.z - (105 - first.y)) < 0.001);
  assert.ok(Math.abs(geometry.boundingBox!.getSize(new THREE.Vector3()).x - originalBounds.getSize(new THREE.Vector3()).x) < 0.001);
  assert.ok(geometry.boundingBox!.min.x < 0 && geometry.boundingBox!.max.x > 250);
  assert.equal(geometry.getAttribute('position').count, original.getAttribute('position').count);
});

test('Bambu corner-origin STL maps to its printable bed instead of receiving a second center offset', () => {
  const bytes = readFileSync(new URL('../../.vendor/OrcaSlicer/resources/profiles/BBL/bbl-3dp-X1.stl', import.meta.url));
  const geometry = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const first = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('position'), 0);
  alignOrcaBedGeometry(geometry, 256, 256, -.45, [0, 0]);
  const mapped = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('position'), 0);
  assert.ok(Math.abs(mapped.x - first.x) < .001);
  assert.ok(Math.abs(mapped.z - (256 - first.y)) < .001);
  assert.ok(Math.abs(geometry.boundingBox!.min.x + 1) < .001);
  assert.ok(Math.abs(geometry.boundingBox!.max.x - 257) < .001);
});

test('custom drawing has a true 10 mm grid, one footprint boundary and SmartPrint branding', () => {
  const calls: Array<[string, ...any[]]> = [];
  const ctx = new Proxy({}, {
    get: (_target, property) => (...args: any[]) => calls.push([String(property), ...args]),
    set: () => true,
  }) as CanvasRenderingContext2D;
  drawBuildPlateTexture(ctx, 2500, 2100, 250, 210, 'Smooth High Temp Plate');
  assert.ok(calls.some(c => c[0] === 'moveTo' && c[1] === 100));
  assert.ok(calls.some(c => c[0] === 'moveTo' && c[1] === 500));
  assert.ok(calls.some(c => c[0] === 'fillText' && c[1] === 'SmartPrint'));
  assert.ok(!calls.some(c => c[0] === 'fillText' && /prusa|creality|prime|original/i.test(c[1])));
  assert.ok(!calls.some(c => c[0] === 'lineTo' && (c[1] < 0 || c[1] > 2500 || c[2] < 0 || c[2] > 2100)));
});

test('asset request includes exact printer identity and active footprint', async () => {
  const oldFetch = globalThis.fetch;
  let requested = '';
  globalThis.fetch = (async (input: any) => {
    requested = String(input);
    return new Response(JSON.stringify({ available: false, source: 'custom', model_url: null, texture_url: null }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const assets = await fetchBuildPlateAssets('Prusa', 'Prusa MK3S 0.4 nozzle', 250, 210);
    const url = new URL(requested, 'http://localhost');
    assert.equal(url.searchParams.get('printer'), 'Prusa MK3S 0.4 nozzle');
    assert.equal(url.searchParams.get('bed_x'), '250');
    assert.equal(url.searchParams.get('bed_y'), '210');
    assert.equal(assets.available, false);
  } finally { globalThis.fetch = oldFetch; }
});

test('cleanup cancels late asset installation and restores caller-owned meshes and texture', async () => {
  const oldFetch = globalThis.fetch;
  const oldDocument = globalThis.document;
  let resolveModel: (response: Response) => void = () => {};
  let requestedModel = false;
  const context = new Proxy({}, { get: () => () => {}, set: () => true });
  globalThis.document = { createElement: () => ({ getContext: () => context }) } as any;
  globalThis.fetch = (async (input: any) => {
    if (String(input).includes('bed_assets')) return new Response(JSON.stringify({
      available: true, source: 'orca', model_url: '/bed.stl', texture_url: null,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    requestedModel = true;
    return new Promise<Response>(resolve => { resolveModel = resolve; });
  }) as typeof fetch;
  const group = new THREE.Group();
  const originalTexture = new THREE.Texture();
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(250, 210), new THREE.MeshBasicMaterial({ map: originalTexture }));
  const fallback = new THREE.Mesh(new THREE.BoxGeometry(250, 3.5, 210), new THREE.MeshBasicMaterial());
  fallback.visible = false;
  group.add(surface, fallback);
  let changes = 0;
  try {
    const cleanup = loadBuildPlatePresentation({ group, surface, fallback, width: 250, depth: 210, onChange: () => changes++ });
    assert.notEqual(surface.material.map, originalTexture);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requestedModel, true);
    cleanup();
    const changesAtCleanup = changes;
    const bytes = readFileSync(new URL('../../.vendor/OrcaSlicer/resources/profiles/Prusa/mk3_bed.stl', import.meta.url));
    resolveModel(new Response(bytes, { status: 200 }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(group.children, [surface, fallback]);
    assert.equal(surface.material.map, originalTexture);
    assert.equal(fallback.visible, false);
    assert.equal(changes, changesAtCleanup);
  } finally { globalThis.fetch = oldFetch; globalThis.document = oldDocument; }
});
