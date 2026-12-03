import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/components/SlicerWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('SlicerWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function callback(name: string, context: Record<string, unknown>) {
  let initializer: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) initializer = node.initializer;
    if (!initializer) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(initializer, `Missing actual workspace callback ${name}`);
  const js = ts.transpileModule(`const extracted = ${initializer.getText(ast)}; extracted;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(js, {
    canvasRef: { current: { setInteractionLocked() {} } },
    editingSurfaceRef: { current: { inert: false } },
    setIsSlicing() {},
    stabilityCheckGenerationRef: {current: 0}, setIsCheckingStability() {},
    ...context,
  });
}

test('uploads preserve the plate ID, name and slicer overrides for every exported file', async () => {
  const exported = [
    { id: 1, name: 'First', settings: { bed_type: 'Cool Plate', print_sequence: 'by_object' }, file: new File(['first'], 'first.stl') },
    { id: 4, name: 'Fourth', settings: { bed_type: 'Textured PEI Plate', spiral_vase: false }, file: new File(['fourth'], 'fourth.stl') },
  ];
  const uploadedNames: string[] = [];
  const uploaded = await callback('uploadPlateFiles', {
    canvasRef: { current: { exportPlates: (scope: string) => { assert.equal(scope, 'all'); return exported; } } },
    FormData,
    fetch: async (url: string, request: any) => {
      assert.equal(url, '/api/files/upload');
      const file = request.body.get('file');
      uploadedNames.push(file.name);
      return { ok: true, json: async () => ({ filename: `stored_${file.name}` }) };
    },
  })('all');
  assert.deepEqual(uploadedNames, ['first.stl', 'fourth.stl']);
  assert.deepEqual(Array.from(uploaded, (plate: any) => ({ id: plate.id, name: plate.name, filename: plate.filename, settings: plate.settings })), [
    { id: 1, name: 'First', filename: 'stored_first.stl', settings: exported[0].settings },
    { id: 4, name: 'Fourth', filename: 'stored_fourth.stl', settings: exported[1].settings },
  ]);
});

test('Slice All sends each plate its own overrides and selects the active result by stable ID', async () => {
  const config = { layer_height: .2, print_sequence: 'by_layer', spiral_vase: true, bed_type: 'Smooth High Temp Plate' };
  const filamentSlots = [{ id: 1, type: 'PLA' }];
  const sliceConfig = callback('sliceConfig', { config, filamentSlots });
  const plates = [
    { id: 1, name: 'First', filename: 'first.stl', settings: { bed_type: 'Cool Plate', print_sequence: 'by_object', spiral_vase: false } },
    { id: 4, name: 'Fourth', filename: 'fourth.stl', settings: { bed_type: 'Textured PEI Plate' } },
  ];
  const requests: any[] = [];
  let result: any;
  let navigated = false;
  const scene = { activePlateId: 4, revision: 7 };
  const errors: string[] = [];
  await callback('handleSlice', {
    slicingRef: { current: false }, sliceScope: 'all', scene, lastRevisionRef: { current: 7 },
    latestConfigRef: { current: config }, latestFilamentSlotsRef: { current: filamentSlots },
    sceneRef: { current: scene }, sceneSnapshotRef: { current: scene }, sliceConfig,
    selectedBrand: 'Prusa',
    setSliceErrorToast: (message: string | null) => { if (message) errors.push(message); },
    onSlicingStateChange() {},
    uploadPlateFiles: async (scope: string) => { assert.equal(scope, 'all'); return plates; },
    fetch: async (url: string, request: any) => {
      assert.equal(url, '/api/slicer/advanced_slice');
      requests.push(JSON.parse(request.body));
      return { ok: true, json: async () => ({ success: true, filename: `${requests.length}.gcode` }) };
    },
    onSliceSuccess: (value: any) => { result = value; },
    onNavigateToPreview: () => { navigated = true; },
  })();
  assert.deepEqual(errors, []);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].filenames, ['first.stl']);
  assert.equal(requests[0].config.print_sequence, 'by_object');
  assert.equal(requests[0].config.spiral_vase, false);
  assert.equal(requests[1].config.print_sequence, 'by_layer');
  assert.equal(requests[1].config.spiral_vase, true);
  assert.equal(requests[1].config.bed_type, 'Textured PEI Plate');
  assert.ok(requests.every((request) => request.config.preserve_placement === true));
  assert.equal(config.print_sequence, 'by_layer', 'Per-plate overrides must not mutate the global preset');
  assert.equal(result.plate_id, 4);
  assert.equal(result.printer_brand, 'Prusa');
  assert.ok(result.plate_results.every((plate: any) => plate.printer_brand === 'Prusa'));
  assert.equal(result.filename, '2.gcode');
  assert.equal(result.plate_results.length, 2);
  assert.equal(navigated, true);
});

for (const edit of ['models', 'configuration', 'filaments'] as const) {
  test(`slicing discards stale results when ${edit} change while the API is running`, async () => {
    const config = { layer_height: .2 };
    const slots = [{ id: 1, type: 'PLA' }];
    const lastRevisionRef = { current: 7 };
    const latestConfigRef = { current: config };
    const latestFilamentSlotsRef = { current: slots };
    const slicingRef = { current: false };
    const errors: string[] = [];
    let published = false;
    let navigated = false;
    await callback('handleSlice', {
      slicingRef, sliceScope: 'plate', scene: { activePlateId: 1, revision: 7 },
      lastRevisionRef, latestConfigRef, latestFilamentSlotsRef,
      sliceConfig: () => config, setSliceErrorToast: (message: string | null) => { if (message) errors.push(message); },
      onSlicingStateChange() {},
      uploadPlateFiles: async () => [{ id: 1, name: 'First', filename: 'first.stl', settings: {} }],
      fetch: async () => {
        if (edit === 'models') lastRevisionRef.current++;
        if (edit === 'configuration') latestConfigRef.current = { layer_height: .3 };
        if (edit === 'filaments') latestFilamentSlotsRef.current = [{ id: 1, type: 'PETG' }];
        return { ok: true, json: async () => ({ success: true, filename: 'stale.gcode' }) };
      },
      onSliceSuccess: () => { published = true; }, onNavigateToPreview: () => { navigated = true; },
    })();
    assert.equal(published, false, 'A completed request must not publish obsolete G-code');
    assert.equal(navigated, false);
    assert.ok(errors.some((message) => /changed during slicing/i.test(message)));
    assert.equal(slicingRef.current, false, 'The user must be able to slice again');
  });
}

test('edits during upload stop Slice All before sending obsolete geometry to the slicer', async () => {
  const config = { layer_height: .2 };
  const latestConfigRef = { current: config };
  let requests = 0;
  let published = false;
  await callback('handleSlice', {
    slicingRef: { current: false }, sliceScope: 'all', scene: { activePlateId: 1, revision: 7 },
    lastRevisionRef: { current: 7 }, latestConfigRef, latestFilamentSlotsRef: { current: [] },
    sliceConfig: () => config, setSliceErrorToast() {}, onSlicingStateChange() {},
    uploadPlateFiles: async () => {
      latestConfigRef.current = { layer_height: .3 };
      return [{ id: 1, name: 'First', filename: 'first.stl', settings: {} }];
    },
    fetch: async () => { requests++; return { ok: true, json: async () => ({ success: true, filename: 'old.gcode' }) }; },
    onSliceSuccess: () => { published = true; }, onNavigateToPreview() {},
  })();
  assert.equal(requests, 0);
  assert.equal(published, false);
});

test('the transfer selector dispatches a destination plate without treating its placeholder as a move', () => {
  let select: ts.JsxOpeningElement | undefined;
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'select'
      && node.attributes.getText(ast).includes('aria-label="Move selected object to plate"')) select = node;
    if (!select) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(select, 'Objects view must expose an accessible transfer selector');
  const attribute = select.attributes.properties.find((node) => ts.isJsxAttribute(node) && node.name.getText(ast) === 'onChange') as ts.JsxAttribute;
  const expression = attribute.initializer as ts.JsxExpression;
  const js = ts.transpileModule(`const handler = ${expression.expression!.getText(ast)}; handler;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const moves: number[] = [];
  const handler = vm.runInNewContext(js, { canvasRef: { current: { moveSelectedToPlate: (id: number) => { moves.push(id); } } } });
  handler({ target: { value: '' } });
  handler({ target: { value: '4' } });
  assert.deepEqual(moves, [4]);
});

test('active plate notifications are keyed to selection changes rather than every scene snapshot', () => {
  let effect: ts.CallExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && node.arguments[0]?.getText(ast).includes('activePlateCallbackRef.current')) effect = node;
    if (!effect) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(effect);
  assert.equal(effect.arguments[1].getText(ast), '[scene.activePlateId]');
});

function completedSliceInvalidation(context: Record<string, unknown>) {
  let effect: ts.CallExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && node.arguments[0]?.getText(ast).includes('sceneRevisionCallbackRef.current')) effect = node;
    if (!effect) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(effect, 'Completed slice results need an input-change invalidation effect');
  const js = ts.transpileModule(`const extracted = ${effect.arguments[0].getText(ast)}; extracted;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(js, context);
}

for (const edit of ['configuration', 'filaments'] as const) {
  test(`completed G-code is invalidated when ${edit} actually change after slicing`, () => {
    let result: any = null;
    let invalidations = 0;
    const context = {
      config: { layer_height: .2, nozzle_temp_other: 210 },
      filamentSlots: [{ id: 1, type: 'PLA', color: '#009688' }],
      sliceInputFingerprintRef: { current: null as string | null },
      sceneRevisionCallbackRef: { current: () => { result = null; invalidations++; } },
    };
    const invalidate = completedSliceInvalidation(context);
    invalidate();
    invalidations = 0;
    result = { filename: 'completed.gcode' };
    if (edit === 'configuration') context.config = { ...context.config, nozzle_temp_other: 230 };
    else context.filamentSlots = [{ id: 1, type: 'PETG', color: '#009688' }];
    invalidate();
    assert.equal(result, null, 'Export must not retain G-code made for old print settings');
    assert.equal(invalidations, 1);
  });
}

test('initial render and semantic no-op hydration preserve an imported G-code result', () => {
  const imported = { filename: 'original-import.gcode' };
  let result: any = imported;
  let invalidations = 0;
  const context = {
    config: { layer_height: .2, motion: { speed: 60, acceleration: 1000 } },
    filamentSlots: [{ id: 1, type: 'PLA', color: '#009688' }],
    sliceInputFingerprintRef: { current: null as string | null },
    sceneRevisionCallbackRef: { current: () => { result = null; invalidations++; } },
  };
  const invalidate = completedSliceInvalidation(context);
  invalidate();
  assert.equal(result, imported, 'Mounting Prepare must not clear a separately imported G-code file');
  assert.equal(invalidations, 0);
  // Settings hydration may clone data or change object key order without editing it.
  context.config = { motion: { acceleration: 1000, speed: 60 }, layer_height: .2 };
  context.filamentSlots = [{ color: '#009688', type: 'PLA', id: 1 }];
  invalidate();
  invalidate();
  assert.equal(result, imported);
  assert.equal(invalidations, 0);
});
