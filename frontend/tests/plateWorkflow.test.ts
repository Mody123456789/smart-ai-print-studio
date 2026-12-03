import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import * as THREE from 'three';
import {createObjectManifest} from '../src/utils/printFindings.ts';

const source = readFileSync(new URL('../src/components/ThreeCanvas.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ThreeCanvas.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findNode(predicate: (node: ts.Node) => boolean) {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (!found && predicate(node)) found = node;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, 'Expected an actual canvas callback');
  return found;
}

function evaluate(node: ts.Node, context: Record<string, unknown>) {
  const js = ts.transpileModule(`const extracted = ${node.getText(ast)}; extracted;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(js, { interactionLockedRef: { current: false }, findingHighlightRef: {current: null}, createObjectManifest, ...context });
}

function callback(name: string, context: Record<string, unknown>) {
  const node = findNode((node) => ts.isVariableDeclaration(node) && node.name.getText(ast) === name) as ts.VariableDeclaration;
  assert.ok(node.initializer && ts.isCallExpression(node.initializer));
  return evaluate(node.initializer.arguments[0], context);
}

function plate(id: number, overrides: Record<string, unknown> = {}) {
  return { id, name: `Plate ${id}`, locked: false, bedType: 'Smooth High Temp Plate',
    printSequence: 'Default', firstLayerFilamentSeq: 'Auto', firstLayerCustomOrder: '1,2,3,4',
    otherLayersFilamentSeq: 'Auto', otherLayersStartLayer: 2, otherLayersEndLayer: 999,
    spiralVase: 'Default', skirtStartAngle: 0, ...overrides };
}

async function utilityContext() {
  // Import lazily so the original callbacks still reproduce their regressions before the helper exists.
  try { return { ...await import('../src/utils/plateSettings.ts'), ...await import('../src/utils/buildVolume.ts'), setWorldDimensions() {} }; }
  catch (error: any) { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; }
}

test('removing the only plate never clears its models', () => {
  let deletes = 0;
  let plates = [plate(1)];
  callback('handleRemovePlate', {
    plates, activePlateId: 1, activePlateRef: { current: 1 }, isPlateLockedRef: { current: false },
    handleDeleteAllOnPlate: () => { deletes++; },
    setPlates: (update: any) => { plates = update(plates); },
    setActivePlateId() {}, showStatusToast() {},
  })();
  assert.equal(deletes, 0, 'Remove Plate must not become a destructive clear action');
  assert.deepEqual(plates.map((p) => p.id), [1]);
});

test('new plates never reuse the ID of a deleted plate', async () => {
  let plates = [plate(1), plate(2)];
  let selected = 1;
  callback('handleAddPlate', {
    ...await utilityContext(), nextPlateIdRef: { current: 4 }, effectiveBedType: 'Textured PEI Plate',
    setPlates: (update: any) => { plates = update(plates); },
    setActivePlateId: (id: number) => { selected = id; }, showStatusToast() {},
  })();
  assert.equal(selected, 4);
  assert.deepEqual(Array.from(plates, (p) => p.id), [1, 2, 4]);
  assert.equal(plates[2].name, 'Plate 4');
});

test('settings drafts update their own plate without duplicating IDs after selection changes', async () => {
  let plates = [plate(1), plate(2, { name: 'Second plate' })];
  const draft = plate(1, { name: 'First edited', printSequence: 'By object' });
  const button = findNode((node) => ts.isJsxElement(node)
    && node.openingElement.tagName.getText(ast) === 'button'
    && node.children.some((child) => ts.isJsxText(child) && child.text.trim() === 'Apply')
    && node.openingElement.getText(ast).includes('plateSettingsDraft')) as ts.JsxElement;
  const attribute = button.openingElement.attributes.properties.find((item) => ts.isJsxAttribute(item) && item.name.getText(ast) === 'onClick') as ts.JsxAttribute;
  const expression = attribute.initializer as ts.JsxExpression;
  evaluate(expression.expression!, {
    ...await utilityContext(), plateSettingsDraft: draft, activePlateId: 2,
    plates, platesRef: { current: plates }, isPlateLockedRef: { current: false },
    setPlates: (update: any) => { plates = update(plates); },
    onPlateTypeChange() { assert.fail('Plate settings must not overwrite the global bed preset'); },
    onPrintSequenceChange() { assert.fail('Plate settings must not overwrite the global print sequence'); },
    onSpiralVaseChange() { assert.fail('Plate settings must not overwrite global vase mode'); },
    setShowPlateSettings() {}, setPlateSettingsDraft() {}, notifyScene() {}, showStatusToast() {},
  })();
  assert.deepEqual(plates.map((p) => p.id), [1, 2]);
  assert.equal(plates[0].name, 'First edited');
  assert.equal(plates[1].name, 'Second plate');
});

test('plate export carries independent canonical slicer overrides and excludes empty plates', async () => {
  const plates = [plate(1, { printSequence: 'By object', spiralVase: 'Enable' }), plate(2),
    plate(3, { bedType: 'Textured PEI Plate', printSequence: 'By layer', spiralVase: 'Disable' })];
  const meshes = [1, 3].map((id) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
    mesh.position.set(10, 2.5, 10);
    mesh.userData = { plateId: id, printable: true };
    return mesh;
  });
  const excluded = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
  excluded.userData = { plateId: 2, printable: false };
  meshes.push(excluded);
  const node = findNode((node) => ts.isPropertyAssignment(node) && node.name.getText(ast) === 'exportPlates') as ts.PropertyAssignment;
  const exportPlates = evaluate(node.initializer, {
    ...await utilityContext(), plates, sceneMeshesRef: { current: meshes }, activePlateRef: { current: 3 },
    exportMeshesAsStl: () => new ArrayBuffer(84), File, bedX: 250, bedY: 210, bedZ: 210,
    bedDimensionsRef: { current: { x: 250, y: 210, z: 210 } },
  });
  const all = exportPlates('all');
  assert.deepEqual(Array.from(all, (p: any) => p.id), [1, 3]);
  assert.equal(all[0].settings?.print_sequence, 'by_object');
  assert.equal(all[0].settings?.spiral_vase, true);
  assert.equal(all[1].settings?.bed_type, 'Textured PEI Plate');
  assert.equal(all[1].settings?.print_sequence, 'by_layer');
  assert.equal(all[1].settings?.spiral_vase, false);
  assert.equal(all[0].object_manifest[0].id, meshes[0].uuid);
  assert.equal(all[0].object_manifest[0].triangle_count, 12);
  assert.equal(all[1].object_manifest[0].id, meshes[1].uuid);
  assert.deepEqual(Array.from(exportPlates('plate'), (p: any) => p.id), [3]);
});

test('scene snapshots include plate names, locks and model counts', async () => {
  let snapshot: any;
  const plates = [plate(1), plate(2, { name: 'Second', locked: true })];
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5));
  mesh.position.set(10, 2.5, 10);
  mesh.userData = { plateId: 2 };
  callback('notifyScene', {
    ...await utilityContext(), bedDimensionsRef: { current: { x: 250, y: 210, z: 210 } },
    lastNotifiedMatricesRef: { current: new Map() },
    platesRef: { current: plates }, sceneMeshesRef: { current: [mesh] }, sceneRevisionRef: { current: 0 },
    sceneChangeRef: { current: (value: any) => { snapshot = value; } },
    activePlateRef: { current: 2 }, modelMeshRef: { current: mesh }, needsRenderRef: { current: false }, window: {},
  })(false);
  assert.equal(snapshot.revision, 0, 'Selection and metadata reads must not dirty printable geometry');
  assert.equal(snapshot.plates?.[1]?.name, 'Second');
  assert.equal(snapshot.plates?.[1]?.locked, true);
  assert.equal(snapshot.plates?.[1]?.objectCount, 1);
});

test('plate defaults inherit global print order and vase mode; explicit overrides remain independent', async () => {
  const { getPlateSliceSettings } = await import('../src/utils/plateSettings.ts');
  const first = plate(1);
  const second = plate(2, { printSequence: 'By object', spiralVase: 'Enable' });
  assert.deepEqual(getPlateSliceSettings(first as any), { bed_type: 'Smooth High Temp Plate' });
  assert.deepEqual(getPlateSliceSettings(second as any), {
    bed_type: 'Smooth High Temp Plate', print_sequence: 'by_object', spiral_vase: true,
  });
  assert.equal(first.printSequence, 'Default');
  assert.equal(first.spiralVase, 'Default');
});

test('saving an obsolete or locked plate draft cannot recreate a deleted plate or unlock one', async () => {
  const { updatePlateSettings } = await import('../src/utils/plateSettings.ts');
  const current = plate(2, { locked: true });
  assert.deepEqual(updatePlateSettings([current] as any, plate(1) as any), [current]);
  assert.deepEqual(updatePlateSettings([current] as any, plate(2, { locked: false, name: 'Changed' }) as any), [current]);
});

test('moving an object preserves its identity and transforms and leaves unrelated plates alone', () => {
  const moving = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  moving.name = 'Moving'; moving.userData = { plateId: 1, printable: false };
  moving.position.set(25, 6, 30); moving.scale.set(2, 1, 3); moving.rotation.y = Math.PI / 3;
  moving.updateMatrixWorld(true);
  const original = moving.matrixWorld.clone();
  const remaining = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5)); remaining.userData = { plateId: 1 };
  const other = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5)); other.userData = { plateId: 3 }; other.visible = false;
  let selection: THREE.Mesh | null = null;
  let revisions = 0;
  callback('handleMoveSelectedToPlate', {
    modelMeshRef: { current: moving }, sceneMeshesRef: { current: [moving, remaining, other] },
    platesRef: { current: [plate(1), plate(2), plate(3)] }, activePlateRef: { current: 1 },
    selectMesh: (mesh: THREE.Mesh | null) => { selection = mesh; },
    notifyScene: () => { revisions++; }, showStatusToast() {}, window: {},
  })(2);
  assert.equal(moving.userData.plateId, 2);
  assert.equal(moving.userData.printable, false);
  assert.equal(moving.visible, false);
  assert.ok(moving.matrixWorld.equals(original));
  assert.equal(selection, remaining);
  assert.equal(other.userData.plateId, 3);
  assert.equal(revisions, 1);
});

for (const lockedPlateId of [1, 2]) {
  test(`object transfer rejects a locked ${lockedPlateId === 1 ? 'source' : 'target'} plate`, () => {
    const moving = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5)); moving.userData = { plateId: 1 };
    let revisions = 0;
    callback('handleMoveSelectedToPlate', {
      modelMeshRef: { current: moving }, sceneMeshesRef: { current: [moving] },
      platesRef: { current: [plate(1, { locked: lockedPlateId === 1 }), plate(2, { locked: lockedPlateId === 2 })] },
      activePlateRef: { current: 1 }, selectMesh() {}, notifyScene: () => { revisions++; },
      showStatusToast() {}, window: {},
    })(2);
    assert.equal(moving.userData.plateId, 1);
    assert.equal(moving.visible, true);
    assert.equal(revisions, 0);
  });
}

test('a locked populated plate cannot be removed', () => {
  let deletes = 0;
  callback('handleRemovePlate', {
    plates: [plate(1), plate(2, { locked: true })], activePlateId: 2,
    isPlateLockedRef: { current: true }, handleDeleteAllOnPlate: () => { deletes++; },
    setPlates() { assert.fail('A locked plate must not be removed'); }, setActivePlateId() {}, showStatusToast() {},
  })();
  assert.equal(deletes, 0);
});

test('locks and empty plate creation preserve sliced results while settings and names invalidate them', async () => {
  const utilities = await import('../src/utils/plateSettings.ts');
  const effect = findNode((node) => ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
    && !!node.arguments[0]?.getText(ast).includes('previousPlatesRef')) as ts.CallExpression;
  for (const [next, expected] of [
    [[plate(1), plate(2)], false],
    [[plate(1, { locked: true })], false],
    [[plate(1, { printSequence: 'By object' })], true],
    [[plate(1, { name: 'Renamed' })], true],
  ] as const) {
    const calls: boolean[] = [];
    evaluate(effect.arguments[0], {
      ...utilities, previousPlatesRef: { current: [plate(1)] }, plates: next,
      notifyScene: (changed: boolean) => { calls.push(changed); },
    })();
    assert.deepEqual(calls, [expected]);
  }
});

for (const interaction of ['gizmo', 'direct drag', 'selection'] as const) {
  test(`${interaction} transform synchronization compares the last snapshot rather than an already-mutated mesh`, async () => {
    const utilities = await utilityContext() as any;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
    mesh.userData = { plateId: 1 };
    const initial = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 100, y: 100, z: 100 } };
    const apply = callback('applyTransformToMesh', {
      ...utilities, THREE, bedCenterX: 125, bedCenterY: 105, groundedOffsetRef: { current: 0 },
      computeMeshWorldBox: utilities.getMeshWorldBounds, updateSelectionBrackets() {}, structuredClone,
    });
    apply(mesh, initial);
    const sceneRevisionRef = { current: 0 };
    const snapshots: any[] = [];
    const sharedContext = {
      ...utilities, lastNotifiedMatricesRef: { current: new Map() },
      bedDimensionsRef: { current: { x: 250, y: 210, z: 210 } }, platesRef: { current: [plate(1)] },
      sceneMeshesRef: { current: [mesh] }, sceneRevisionRef,
      sceneChangeRef: { current: (snapshot: any) => { snapshots.push(snapshot); } },
      modelMeshRef: { current: mesh }, activePlateRef: { current: 1 }, needsRenderRef: { current: false }, window: {},
    };
    const notifyScene = callback('notifyScene', sharedContext);
    notifyScene(false);
    const next = structuredClone(initial);
    if (interaction !== 'selection') {
      // Both pointer handlers and TransformControls edit the mesh before React receives the new prop.
      mesh.position.x += 10;
      mesh.updateWorldMatrix(true, false);
      next.position.x = 10;
      // Gizmo/pointerup handlers also write this early; it is not a reliable dirty-state baseline.
      mesh.userData.modelTransform = structuredClone(next);
    }
    const effect = findNode((node) => ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && !!node.arguments[0]?.getText(ast).includes('applyTransformToMesh(mesh, transform);')
      && !!node.arguments[0]?.getText(ast).includes('reprojectWorldFeature')) as ts.CallExpression;
    evaluate(effect.arguments[0], {
      ...sharedContext, notifyScene, applyTransformToMesh: apply, transform: next,
      rendererRef: { current: null }, activeToolRef: { current: 'move' },
    })();
    assert.equal(sceneRevisionRef.current, interaction === 'selection' ? 0 : 1);
    assert.equal(snapshots.at(-1).revision, interaction === 'selection' ? 0 : 1);
    notifyScene(false);
    assert.equal(sceneRevisionRef.current, interaction === 'selection' ? 0 : 1, 'An unchanged snapshot must not invalidate results twice');
  });
}
