import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function evaluate(expression: ts.Node, context: Record<string, unknown>) {
  const js = ts.transpileModule(`const extracted = ${expression.getText(ast)}; extracted;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(js, { isSlicingRef: { current: false }, ...context });
}

function callback(name: string, context: Record<string, unknown>) {
  let initializer: ts.CallExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) initializer = node.initializer as ts.CallExpression;
    if (!initializer) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(initializer, `Missing actual application callback ${name}`);
  return evaluate(initializer.arguments[0], context);
}

function slicingCallback(context: Record<string, unknown>) {
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(ast) === 'onSlicingStateChange') {
      expression = (node.initializer as ts.JsxExpression).expression;
    }
    if (!expression) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression);
  return ts.isIdentifier(expression) ? callback(expression.text, context) : evaluate(expression, context);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function appContext() {
  const state = { tab: 'slicer', result: null as any, error: null as any, downloads: [] as string[], events: [] as any[], request: 0 };
  const context = {
    exportAfterSliceRef: { current: false }, exportFormatRef: { current: 'portable' }, isSlicingRef: { current: false }, importGenerationRef: { current: 0 }, sliceImportGenerationRef: { current: 0 },
    handleExportPrusaGcode: (name: string) => { state.downloads.push(name); },
    selectedOutput: null, FormData, CustomEvent,
    setActiveTab: (tab: string) => { state.tab = tab; },
    setSliceResult: (result: any) => { state.result = result; }, setPreviewPlate() {},
    setAppError: (error: any) => { state.error = error; }, setIsSlicing() {}, setSliceScope() {},
    setSliceRequest: (update: any) => { state.request = update(state.request); },
    window: { dispatchEvent: (event: any) => { state.events.push(event); } },
    document: { createElement: () => {
      const link = { href: '', download: '', click: () => { state.downloads.push(link.download); } };
      return link;
    } },
  };
  return { state, context };
}

test('imports cannot replace model or G-code state while slicing is busy', async () => {
  for (const filename of ['replacement.stl', 'replacement.gcode']) {
    const { state, context } = appContext();
    const original = { filename: 'existing.gcode' };
    state.result = original;
    const importFiles = callback('handleImportFiles', {
      ...context, isSlicingRef: { current: true },
      fetch: () => { throw new Error('Busy imports must not upload'); },
    });
    await importFiles([new File(['replacement'], filename)]);
    assert.equal(state.result, original);
    assert.equal(context.importGenerationRef.current, 0);
    assert.deepEqual(state.events, []);
    assert.equal(state.tab, 'slicer');
  }
});

test('a library model cannot replace the active scene while slicing is busy', () => {
  const { state, context } = appContext();
  callback('handleLoadModel', { ...context, isSlicingRef: { current: true } })('OrcaCube_v2.stl');
  assert.equal(context.importGenerationRef.current, 0);
  assert.deepEqual(state.events, []);
  assert.equal(state.tab, 'slicer');
});

for (const newer of ['G-code', 'model'] as const) {
  test(`a pending G-code preview cannot overwrite a newer ${newer} import`, async () => {
    const { state, context } = appContext();
    const started = deferred<void>();
    const oldPreview = deferred<any>();
    const handleImport = callback('handleImportFiles', {
      ...context,
      fetch: async (url: string, request?: any) => {
        if (url === '/api/files/upload') return { ok: true, json: async () => ({ filename: request.body.get('file').name }) };
        if (url.endsWith('old.gcode')) { started.resolve(); return oldPreview.promise; }
        return { ok: true, json: async () => ({ success: true, filename: 'new.gcode' }) };
      },
    });
    const old = handleImport([new File(['old'], 'old.gcode')]);
    await started.promise;
    await handleImport([new File(['new'], newer === 'model' ? 'new.stl' : 'new.gcode')]);
    oldPreview.resolve({ ok: true, json: async () => ({ success: true, filename: 'old.gcode' }) });
    await old;
    if (newer === 'G-code') {
      assert.equal(state.result?.filename, 'new.gcode');
      assert.equal(state.tab, 'preview');
    } else {
      assert.equal(state.result, null);
      assert.equal(state.tab, 'slicer');
      assert.equal(state.events.at(-1)?.type, 'smartprint:import-files');
    }
  });
}

test('an obsolete import failure cannot replace the status of a newer successful preview', async () => {
  const { state, context } = appContext();
  const started = deferred<void>();
  const oldPreview = deferred<any>();
  const handleImport = callback('handleImportFiles', {
    ...context,
    fetch: async (url: string, request?: any) => {
      if (url === '/api/files/upload') return { ok: true, json: async () => ({ filename: request.body.get('file').name }) };
      if (url.endsWith('old.gcode')) { started.resolve(); return oldPreview.promise; }
      return { ok: true, json: async () => ({ success: true, filename: 'new.gcode' }) };
    },
  });
  const old = handleImport([new File(['old'], 'old.gcode')]);
  await started.promise;
  await handleImport([new File(['new'], 'new.gcode')]);
  oldPreview.reject(new Error('Old preview failed'));
  await old;
  assert.equal(state.result?.filename, 'new.gcode');
  assert.equal(state.error, null);
});

test('a failed export-triggered slice cannot download an unrelated later manual slice', () => {
  const { state, context } = appContext();
  callback('handleExportGcode', context)();
  assert.equal(context.exportAfterSliceRef.current, true);
  slicingCallback(context)(false, 'Slicing failed');
  assert.equal(context.exportAfterSliceRef.current, false, 'Failure must clear the pending download intent');
  callback('handleSliceAll', context)();
  slicingCallback(context)(true);
  callback('handleSliceSuccess', context)({ filename: 'later.gcode', plate_id: 2 });
  assert.deepEqual(state.downloads, []);
});

for (const action of ['handleSlicePlate', 'handleSliceAll', 'handleSceneRevision'] as const) {
  test(`${action} clears a previous pending export intent`, () => {
    const { context } = appContext();
    context.exportAfterSliceRef.current = true;
    callback(action, context)();
    assert.equal(context.exportAfterSliceRef.current, false);
  });
}

test('new model imports clear a previous pending export intent', async () => {
  const { context } = appContext();
  context.exportAfterSliceRef.current = true;
  await callback('handleImportFiles', context)([new File(['model'], 'model.stl')]);
  assert.equal(context.exportAfterSliceRef.current, false);
});

test('a successful export-triggered slice downloads exactly once before completion clears pending state', () => {
  const { state, context } = appContext();
  callback('handleExportGcode', context)();
  slicingCallback(context)(true);
  callback('handleSliceSuccess', context)({ filename: 'requested.gcode', plate_id: 1 });
  slicingCallback(context)(false, null);
  assert.deepEqual(state.downloads, ['requested.gcode']);
  assert.equal(context.exportAfterSliceRef.current, false);
});

test('an obsolete upload completion does not launch another preview request', async () => {
  const { state, context } = appContext();
  const started = deferred<void>();
  const oldUpload = deferred<any>();
  const previews: string[] = [];
  const handleImport = callback('handleImportFiles', {
    ...context,
    fetch: async (url: string, request?: any) => {
      if (url === '/api/files/upload') {
        const filename = request.body.get('file').name;
        if (filename === 'old.gcode') { started.resolve(); return oldUpload.promise; }
        return { ok: true, json: async () => ({ filename }) };
      }
      previews.push(url);
      return { ok: true, json: async () => ({ success: true, filename: 'new.gcode' }) };
    },
  });
  const old = handleImport([new File(['old'], 'old.gcode')]);
  await started.promise;
  await handleImport([new File(['new'], 'new.gcode')]);
  oldUpload.resolve({ ok: true, json: async () => ({ filename: 'old.gcode' }) });
  await old;
  assert.equal(state.result?.filename, 'new.gcode');
  assert.deepEqual(previews, ['/api/files/preview/new.gcode']);
});

test('loading a recent model cancels an older pending G-code preview', async () => {
  const { state, context } = appContext();
  const started = deferred<void>();
  const oldPreview = deferred<any>();
  const handleImport = callback('handleImportFiles', {
    ...context,
    fetch: async (url: string) => {
      if (url === '/api/files/upload') return { ok: true, json: async () => ({ filename: 'old.gcode' }) };
      started.resolve(); return oldPreview.promise;
    },
  });
  const old = handleImport([new File(['old'], 'old.gcode')]);
  await started.promise;
  callback('handleLoadModel', context)('recent.stl');
  oldPreview.resolve({ ok: true, json: async () => ({ success: true, filename: 'old.gcode' }) });
  await old;
  assert.equal(state.tab, 'slicer');
  assert.equal(state.result, null);
  assert.equal(state.events.at(-1)?.type, 'smartprint:load-model');
});

test('a superseded slice cannot replace a newly imported G-code preview', async () => {
  const { state, context } = appContext();
  slicingCallback(context)(true);
  slicingCallback(context)(false); // A delayed completion may arrive after editing was released.
  await callback('handleImportFiles', {
    ...context,
    fetch: async (url: string) => ({ ok: true, json: async () => url === '/api/files/upload'
      ? { filename: 'new.gcode' } : { success: true, filename: 'new.gcode' } }),
  })([new File(['new'], 'new.gcode')]);
  callback('handleSliceSuccess', context)({ filename: 'obsolete_slice.gcode', plate_id: 1 });
  callback('handleNavigateToPreview', context)();
  assert.equal(state.result?.filename, 'new.gcode');
  assert.deepEqual(state.downloads, []);
});

test('a superseded slice cannot navigate away from a newer model import', async () => {
  const { state, context } = appContext();
  slicingCallback(context)(true);
  slicingCallback(context)(false); // Imports are deliberately blocked until the edit lock is released.
  await callback('handleImportFiles', context)([new File(['model'], 'model.stl')]);
  callback('handleSliceSuccess', context)({ filename: 'obsolete_slice.gcode', plate_id: 1 });
  callback('handleNavigateToPreview', context)();
  assert.equal(state.tab, 'slicer');
  assert.equal(state.result, null);
});

test('save controls explicitly identify active-plate project scope while preserving the existing shortcut selector', () => {
  const navbar = readFileSync(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');
  assert.match(navbar, /Save active plate project \(/);
  assert.match(navbar, /aria-label="Save active plate project \(Ctrl\+S\)"/);
  assert.match(navbar, /title="Save Project \(Ctrl\+S\)"/);
});
