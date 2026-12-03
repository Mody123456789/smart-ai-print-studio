import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import * as THREE from 'three';
import * as volume from '../src/utils/buildVolume.ts';

const source = readFileSync(new URL('../src/components/ThreeCanvas.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ThreeCanvas.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name: string, context: Record<string, unknown>) {
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name && node.initializer && ts.isCallExpression(node.initializer)) {
      expression = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression);
  const js = ts.transpileModule(`(${expression.getText(ast)})`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  return vm.runInNewContext(js, { interactionLockedRef: { current: false }, ...context });
}

function fit(mesh: THREE.Mesh, bed: {x: number; y: number; z: number}) {
  const rotation = { x: THREE.MathUtils.radToDeg(mesh.rotation.x), y: THREE.MathUtils.radToDeg(mesh.rotation.y), z: THREE.MathUtils.radToDeg(mesh.rotation.z) };
  const transform = { position: {x: 0, y: 0, z: 0}, rotation, scale: volume.readPrinterScale(mesh) };
  let committed: typeof transform | null = null;
  const apply = callback('applyTransformToMesh', { ...volume, THREE, bedCenterX: bed.x / 2, bedCenterY: bed.y / 2,
    computeMeshWorldBox: volume.getMeshWorldBounds, groundedOffsetRef: {current: 0}, updateSelectionBrackets() {}, structuredClone });
  callback('handleScaleToFitBed', { ...volume, THREE, bedX: bed.x, bedY: bed.y, bedZ: bed.z,
    modelMeshRef: {current: mesh}, modelStats: {width: mesh.geometry.parameters.width, depth: mesh.geometry.parameters.depth, height: mesh.geometry.parameters.height},
    isPlateLockedRef: {current: false}, transformRef: {current: transform},
    commitTransform(next: typeof transform) { committed = next; apply(mesh, next); }, showStatusToast() {},
  })();
  assert.ok(committed);
  return { transform: committed as typeof transform, rotation };
}

test('Scale to Fit uses rotated physical extents and preserves nonuniform proportions', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(190, 20, 190));
  mesh.rotation.y = Math.PI / 4;
  mesh.scale.set(1.5, .8, .7);
  const before = mesh.scale.clone();
  const { transform, rotation } = fit(mesh, {x: 250, y: 210, z: 210});
  assert.deepEqual(volume.getBuildVolumeIssues([mesh], {x: 250, y: 210, z: 210}), []);
  const size = volume.getMeshDimensions(mesh);
  assert.ok(size.width <= 230.001 && size.depth <= 190.001 && size.height <= 200.001);
  assert.ok(Math.abs(mesh.scale.x / before.x - mesh.scale.z / before.z) < 1e-8, 'Shape proportions must be retained');
  assert.deepEqual(transform.rotation, rotation);
});

test('Scale to Fit can shrink a very large model below five percent', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10000, 10000, 10000));
  const { transform } = fit(mesh, {x: 100, y: 100, z: 100});
  assert.ok(transform.scale.x < 5);
  assert.deepEqual(volume.getBuildVolumeIssues([mesh], {x: 100, y: 100, z: 100}), []);
});
