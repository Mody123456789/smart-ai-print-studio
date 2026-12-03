import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import * as THREE from 'three';
import { groundMesh } from '../src/utils/sceneObjects.ts';

const source = (name: string) => readFileSync(new URL(`../src/components/${name}.tsx`, import.meta.url), 'utf8');
const nativeHandoff = /\/api\/app\/native|smartprint:open-native|onOpenNative|openNativeTools|openNativeProjectRef/;

function canvasFunction(name: string, context: Record<string, unknown>) {
  const ast = ts.createSourceFile('ThreeCanvas.tsx', source('ThreeCanvas'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const node = ast.statements.find((item) => ts.isFunctionDeclaration(item) && item.name?.text === name);
  assert.ok(node, `Missing actual canvas helper ${name}`);
  const js = ts.transpileModule(node.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
  return vm.runInNewContext(`${js}; ${name}`, context);
}

test('handoff detector rejects a known native launch control', () => {
  assert.equal(nativeHandoff.test("fetch('/api/app/native', { method: 'POST' })"), true);
});

for (const name of ['Navbar', 'ThreeCanvas', 'SlicerWorkspace']) {
  test(`${name} keeps all actions inside SmartPrint`, () => {
    assert.equal(nativeHandoff.test(source(name)), false, `${name} contains an external handoff`);
    assert.equal(/Open OrcaSlicer|Edit per-object settings in OrcaSlicer/.test(source(name)), false);
  });
}

test('unsupported prepare tools expose disabled controls with explanations', () => {
  const text = source('ThreeCanvas');
  const ast = ts.createSourceFile('ThreeCanvas.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const buttons: ts.JsxOpeningElement[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'button') buttons.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const tool of ['cut', 'variableLayerHeight', 'supportPainting', 'seamPainting', 'colorPainting', 'textShape', 'assembly', 'brimEars', 'meshBoolean', 'splitParts']) {
    const button = buttons.find((node) => node.attributes.getText(ast).includes(`UNSUPPORTED_TOOLS.${tool}`));
    assert.ok(button, `${tool} needs a named limitation in its title`);
    assert.match(button.attributes.getText(ast), /disabled=\{true\}/, `${tool} must not claim an executable operation`);
  }
});

test('slice and project export use actual transformed scene geometry and genuine API success', () => {
  const workspace = source('SlicerWorkspace');
  assert.match(workspace, /canvasRef\.current\?\.exportPlates\(scope\)/);
  assert.match(workspace, /preserve_placement: true/);
  assert.match(workspace, /filenames: \[plate\.filename\], config: sliceConfig\(plate\.settings\)/);
  assert.match(workspace, /!response\.ok \|\| !result\.success/);
  assert.match(workspace, /onSliceSuccess\(/);
  assert.match(workspace, /onNavigateToPreview\(\)/);
  assert.match(workspace, /\/api\/slicer\/export_3mf/);
  assert.match(source('ThreeCanvas'), /splitConnectedGeometry\(mesh\.geometry\)/);
  assert.match(source('ThreeCanvas'), /exportMeshesAsStl\(meshes, bedY\)/);
});

test('support selectors use the automatic types accepted by headless Orca', () => {
  const workspace = source('SlicerWorkspace');
  assert.match(workspace, /value: 'normal\(auto\)', label: 'Normal \(auto\)'/);
  assert.match(workspace, /value: 'tree\(auto\)', label: 'Tree \(auto\)'/);
  assert.doesNotMatch(workspace, /label: 'Normal \(manual\)'/);
  assert.doesNotMatch(workspace, /value: 'tree_organic'/);
});

test('actual canvas arrangement packs transformed objects without overlap and grounds them', () => {
  const arrange = canvasFunction('arrangeMeshesOnBed', { THREE, groundMesh });
  const meshes = Array.from({ length: 4 }, (_, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 6 + i, 10));
    mesh.position.set(50, 20, 40); mesh.rotation.y = Math.PI / 2;
    mesh.scale.set(1.2, 2, .8);
    return mesh;
  });
  arrange(meshes, 70, 70, 4);
  const boxes = meshes.map((mesh) => new THREE.Box3().setFromObject(mesh));
  for (const box of boxes) {
    assert.ok(Math.abs(box.min.y) < 1e-6);
    assert.ok(box.min.x >= 4.999 && box.min.z >= 4.999);
    assert.ok(box.max.x <= 65.001 && box.max.z <= 65.001);
  }
  boxes.forEach((box, i) => boxes.slice(i + 1).forEach((other) => assert.equal(box.intersectsBox(other), false)));
});

test('actual canvas arrangement rejects overflow and negative spacing before moving any object', () => {
  const arrange = canvasFunction('arrangeMeshesOnBed', { THREE, groundMesh });
  const a = new THREE.Mesh(new THREE.BoxGeometry(35, 8, 35));
  const b = a.clone(); a.position.set(1, 2, 3); b.position.set(10, 20, 30);
  const before = [a.position.clone(), b.position.clone()];
  assert.throws(() => arrange([a, b], 50, 50, 5), /do not fit/);
  assert.ok(a.position.equals(before[0])); assert.ok(b.position.equals(before[1]));
  assert.throws(() => arrange([a], 50, 50, -2), /non-negative/);
  assert.throws(() => arrange([a], 30, 30, 5), /larger than the build plate/);
});
