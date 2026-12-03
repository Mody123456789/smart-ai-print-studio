import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import * as THREE from 'three';

const workspaceSource = readFileSync(new URL('../src/components/SlicerWorkspace.tsx', import.meta.url), 'utf8');
const workspaceAst = ts.createSourceFile('SlicerWorkspace.tsx', workspaceSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const canvasSource = readFileSync(new URL('../src/components/ThreeCanvas.tsx', import.meta.url), 'utf8');
const canvasAst = ts.createSourceFile('ThreeCanvas.tsx', canvasSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function evaluate(node: ts.Node, ast: ts.SourceFile, context: Record<string, unknown>) {
  const javascript = ts.transpileModule(`const extracted = ${node.getText(ast)}; extracted;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(javascript, context);
}

function callback(name: string, context: Record<string, unknown>) {
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(workspaceAst) === name) expression = node.initializer;
    if (!expression) ts.forEachChild(node, visit);
  }
  visit(workspaceAst);
  assert.ok(expression, `Missing actual workspace callback ${name}`);
  return evaluate(expression, workspaceAst, context);
}

function canvasCallback(name: string, context: Record<string, unknown>) {
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(canvasAst) === name && node.initializer) {
      expression = ts.isCallExpression(node.initializer) ? node.initializer.arguments[0] : node.initializer;
    }
    if (!expression) ts.forEachChild(node, visit);
  }
  visit(canvasAst);
  assert.ok(expression, `Missing actual canvas callback ${name}`);
  return evaluate(expression, canvasAst, context);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

function workspaceHarness(outcome: 'success' | 'upload' | 'api' | 'network' = 'success') {
  const events: string[] = [];
  const state = { locked: false, busy: false, published: false, navigated: false, error: null as string | null };
  const config = { layer_height: .2 };
  const slots = [{ id: 1, type: 'PLA' }];
  const slicingRef = { current: false };
  const editingSurfaceRef = { current: { inert: false } };
  const uploadGate = deferred<void>();
  const context = {
    slicingRef, editingSurfaceRef, sliceScope: 'plate', scene: { activePlateId: 1, revision: 7 },
    stabilityCheckGenerationRef: {current: 0}, setIsCheckingStability() {},
    lastRevisionRef: { current: 7 }, latestConfigRef: { current: config }, latestFilamentSlotsRef: { current: slots },
    canvasRef: { current: { setInteractionLocked(locked: boolean) { state.locked = locked; events.push(`lock:${locked}`); } } },
    setIsSlicing(busy: boolean) { state.busy = busy; events.push(`busy:${busy}`); },
    setSliceErrorToast(message: string | null) { state.error = message; },
    onSlicingStateChange(slicing: boolean) {
      if (slicing) assert.equal(state.locked, true, 'App must capture its generation after settling the live gesture');
    },
    selectedBrand: 'Generic', sliceConfig: () => config,
    uploadPlateFiles: async () => {
      events.push('export/upload');
      assert.equal(state.locked, true, 'Canvas must already be locked before exporting its geometry');
      await uploadGate.promise;
      if (outcome === 'upload') throw new Error('Upload failed');
      return [{ id: 1, name: 'Plate 1', filename: 'plate.stl', settings: {} }];
    },
    fetch: async () => {
      events.push('slice API');
      assert.equal(state.locked, true, 'Canvas must stay locked while the API runs');
      if (outcome === 'network') throw new Error('Network unavailable');
      return { ok: outcome !== 'api', json: async () => outcome === 'api'
        ? { success: false, detail: 'Slice failed' }
        : { success: true, filename: 'plate.gcode' } };
    },
    onSliceSuccess() { assert.equal(state.locked, true); state.published = true; events.push('publish'); },
    onNavigateToPreview() { state.navigated = true; events.push('preview'); },
  };
  return { context, events, state, uploadGate, slicingRef, editingSurfaceRef, slice: callback('handleSlice', context) };
}

test('Slice locks edits synchronously before geometry export and retains the lock until success', async () => {
  const h = workspaceHarness();
  const pending = h.slice();
  try {
    assert.equal(h.state.locked, true, 'The first click must lock the live canvas before any await');
    assert.equal(h.state.busy, true, 'Prepare controls must immediately reflect the slicing state');
    assert.equal(h.editingSurfaceRef.current.inert, true, 'Sidebar and numeric fields must reject edits during slicing');
    assert.equal(h.slicingRef.current, true);
    assert.ok(h.events.indexOf('lock:true') < h.events.indexOf('export/upload'));
    assert.equal(h.state.published, false);
  } finally {
    h.uploadGate.resolve();
    await pending;
  }
  assert.equal(h.state.error, null);
  assert.equal(h.state.published, true);
  assert.equal(h.state.navigated, true);
  assert.equal(h.state.locked, false);
  assert.equal(h.state.busy, false);
  assert.equal(h.editingSurfaceRef.current.inert, false);
  assert.equal(h.slicingRef.current, false);
  assert.ok(h.events.indexOf('publish') < h.events.indexOf('lock:false'));
});

for (const failure of ['upload', 'api', 'network'] as const) {
  test(`Slice releases the edit lock after ${failure} failure and leaves the model available to retry`, async () => {
    const h = workspaceHarness(failure);
    const pending = h.slice();
    try { assert.equal(h.state.locked, true); }
    finally { h.uploadGate.resolve(); await pending; }
    assert.equal(h.state.locked, false);
    assert.equal(h.state.busy, false);
    assert.equal(h.editingSurfaceRef.current.inert, false);
    assert.equal(h.slicingRef.current, false);
    assert.equal(h.state.published, false);
    assert.equal(h.state.navigated, false);
    assert.match(h.state.error || '', failure === 'upload' ? /Upload failed/ : failure === 'api' ? /Slice failed/ : /Network unavailable/);
  });
}

test('another Slice click cannot unlock the request that is already in flight', async () => {
  const h = workspaceHarness();
  const pending = h.slice();
  try {
    await h.slice();
    assert.equal(h.state.locked, true);
    assert.equal(h.state.busy, true);
    assert.equal(h.events.filter((event) => event === 'export/upload').length, 1);
    assert.equal(h.events.filter((event) => event === 'lock:false').length, 0);
  } finally { h.uploadGate.resolve(); await pending; }
  assert.equal(h.state.locked, false);
});

test('an active gesture is settled before capturing the stale-input baseline', async () => {
  const h = workspaceHarness();
  const lockCanvas = h.context.canvasRef.current.setInteractionLocked;
  h.context.canvasRef.current.setInteractionLocked = (locked: boolean) => {
    lockCanvas(locked);
    if (locked) h.context.lastRevisionRef.current++;
  };
  const pending = h.slice();
  h.uploadGate.resolve();
  await pending;
  assert.equal(h.state.error, null, 'Settling a gesture at Slice click is part of the requested input, not a later edit');
  assert.equal(h.state.published, true);
  assert.equal(h.state.locked, false);
});

test('ThreeCanvas exposes a temporary interaction lock separately from persisted plate locks', () => {
  let handle: ts.InterfaceDeclaration | undefined;
  function visit(node: ts.Node) {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'ThreeCanvasHandle') handle = node;
    if (!handle) ts.forEachChild(node, visit);
  }
  visit(canvasAst);
  assert.ok(handle);
  const method = handle.members.find((member) => member.name?.getText(canvasAst) === 'setInteractionLocked');
  assert.ok(method && ts.isMethodSignature(method), 'The workspace needs an imperative lock before React can render');
  assert.equal(method.parameters.length, 1);
  assert.equal(method.parameters[0].type?.getText(canvasAst), 'boolean');
  assert.match(canvasSource, /interactionLockedRef/, 'Temporary slicing lock must not rewrite plate.locked');
});

for (const name of ['commitTransform', 'handleUndo', 'handleRedo'] as const) {
  test(`temporary slicing lock blocks ${name} even when the persistent plate is unlocked`, () => {
    let mutations = 0;
    const transform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 100, y: 100, z: 100 } };
    const context = {
      interactionLockedRef: { current: true }, isPlateLockedRef: { current: false },
      transformRef: { current: transform },
      setUndoStack: () => { mutations++; }, setRedoStack: () => { mutations++; },
      onTransformChangeRef: { current: () => { mutations++; } }, showStatusToast() {},
    };
    canvasCallback(name, context)({ ...transform, position: { x: 20, y: 0, z: 0 } });
    assert.equal(mutations, 0, 'No transform or undo/redo history may change while slicing');
    assert.equal(context.isPlateLockedRef.current, false, 'Slicing must not alter the saved plate lock');
  });
}

test('temporary slicing lock rejects import before reading a model file or changing loading state', async () => {
  let reads = 0;
  let changes = 0;
  const importModels = canvasCallback('importFiles', {
    interactionLockedRef: { current: true }, isPlateLockedRef: { current: false }, activePlateRef: { current: 1 },
    setLoadErrorToast: () => { changes++; }, setIsLoadingModel: () => { changes++; }, notifyScene: () => { changes++; },
    needsRenderRef: { current: false }, rendererRef: { current: null },
  });
  await assert.rejects(() => importModels([{ name: 'new.stl', arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }]), /slic|lock|busy/i);
  assert.equal(reads, 0);
  assert.equal(changes, 0);
});

test('the imperative lock disables the gizmo immediately and restores only an unlocked plate', () => {
  const interactionLockedRef = { current: false };
  const isPlateLockedRef = { current: false };
  const controls = { enabled: true };
  let cancellations = 0;
  const lock = canvasCallback('setInteractionLocked', {
    interactionLockedRef, isPlateLockedRef,
    transformControlsRef: { current: controls }, needsRenderRef: { current: false },
    cancelInteractionRef: { current: () => {
      assert.equal(interactionLockedRef.current, true, 'Input guards must close before settling the live gesture');
      cancellations++;
    } },
  });
  lock(true);
  assert.equal(controls.enabled, false);
  assert.equal(cancellations, 1);
  lock(true);
  assert.equal(cancellations, 1, 'Repeated busy notifications must not recommit a gesture');
  lock(false);
  assert.equal(controls.enabled, true);
  assert.equal(isPlateLockedRef.current, false);
  isPlateLockedRef.current = true;
  lock(true);
  lock(false);
  assert.equal(controls.enabled, false, 'Finishing slicing must preserve a user-locked plate');
  assert.equal(isPlateLockedRef.current, true);
});

test('locking an active gesture cancels deferred movement and snapshots its current placement once', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  mesh.position.set(137, 5, 103);
  const previous = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 100, y: 100, z: 100 } };
  const cancelled: number[] = [];
  const transforms: any[] = [];
  const notifications: boolean[] = [];
  const context = {
    isDraggingModel: true, isPainting: true, lastPaintWorldPt: new THREE.Vector3(),
    toolDownPos: { x: 10, y: 20 }, rightDownPos: { x: 30, y: 40 }, pendingTransformRaf: 73 as number | null,
    cancelAnimationFrame: (id: number) => cancelled.push(id),
    tControls: { dragging: true, axis: 'X' as string | null, getMode: () => 'translate' },
    orbit: { enabled: false }, renderer: { domElement: { style: { cursor: 'move' } } },
    transformBeforeDragRef: { current: previous as any }, transformRef: { current: previous },
    modelMeshRef: { current: mesh }, groundedOffsetRef: { current: 5 }, bedCenterX: 125, bedCenterY: 105,
    THREE, readPrinterScale: () => ({ x: 100, y: 100, z: 100 }),
    setUndoStack() {}, setRedoStack() {}, applyTransformToMesh() {},
    onTransformChangeRef: { current: (next: any) => transforms.push(next) },
    notifyScene: (dirty: boolean) => notifications.push(dirty), needsRenderRef: { current: false },
    window: {} as any,
  };
  const settle = canvasCallback('cancelInteraction', context);
  settle();
  assert.deepEqual(cancelled, [73]);
  assert.equal(context.pendingTransformRaf, null);
  assert.equal(context.isDraggingModel, false);
  assert.equal(context.isPainting, false);
  assert.equal(context.toolDownPos, null);
  assert.equal(context.rightDownPos, null);
  assert.equal(context.tControls.dragging, false);
  assert.equal(context.tControls.axis, null);
  assert.equal(context.orbit.enabled, true);
  assert.equal(context.renderer.domElement.style.cursor, 'default');
  assert.deepEqual({ ...context.transformRef.current.position }, { x: 12, y: -2, z: 0 });
  assert.equal(transforms.length, 1);
  assert.deepEqual(notifications, [false], 'Settling synchronizes the scene without a synthetic dirty edit');
  settle();
  assert.equal(transforms.length, 1, 'The same gesture must not settle twice');
});

for (const name of ['handlePointerDown', 'handlePointerMove', 'handlePointerUp', 'onKeyDown'] as const) {
  test(`locked ${name} ignores late input before accessing or changing canvas state`, () => {
    assert.doesNotThrow(() => canvasCallback(name, { interactionLockedRef: { current: true } })({ key: 'Delete', button: 0 }));
  });
}
