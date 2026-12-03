import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name: string, context: Record<string, unknown>) {
  let node: ts.Expression | undefined;
  const visit = (item: ts.Node) => {
    if (ts.isVariableDeclaration(item) && item.name.getText(ast) === name && item.initializer && ts.isCallExpression(item.initializer)) node = item.initializer.arguments[0];
    if (!node) ts.forEachChild(item, visit);
  };
  visit(ast); assert.ok(node);
  const js = ts.transpileModule(`(${node.getText(ast)})`, {compilerOptions: {target: ts.ScriptTarget.ES2020}}).outputText;
  return vm.runInNewContext(js, context);
}

test('Prusa compatibility export validates first and downloads a distinct file', async () => {
  const requests: string[] = [], downloads: any[] = [];
  let error: any = 'old';
  let notice: any = null;
  await callback('handleExportPrusaGcode', {
    encodeURIComponent,
    fetch: async (url: string) => { requests.push(url); return {ok: true, json: async () => ({success: true, filename: 'part_prusa_compatible.gcode', warnings: ['Prusa recalculates time estimates.']})}; },
    setAppError: (value: any) => {error = value;},
    setExportNotice: (value: any) => {notice = value;},
    document: {createElement: () => {const link = {href: '', download: '', click() {downloads.push({...this});}}; return link;}},
  })('part.gcode');
  assert.deepEqual(requests, ['/api/files/prusa-compatibility/part.gcode']);
  assert.equal(downloads[0].href, '/api/files/download/part.gcode?format=prusa');
  assert.equal(downloads[0].download, 'part_prusa_compatible.gcode');
  assert.equal(error, null);
  assert.match(notice, /Motion and extrusion commands are unchanged/);
  assert.match(notice, /Prusa recalculates time estimates/);
});

test('unsupported compatibility metadata is shown as an error and never downloaded', async () => {
  let error = '', downloads = 0;
  await callback('handleExportPrusaGcode', {
    encodeURIComponent,
    fetch: async () => ({ok: false, json: async () => ({detail: 'Insufficient source-backed metadata'})}),
    setAppError: (value: string) => {error = value;},
    setExportNotice() {},
    document: {createElement: () => {downloads++; throw new Error('No download allowed');}},
  })('unknown.gcode');
  assert.match(error, /Insufficient source-backed/);
  assert.equal(downloads, 0);
});

test('export-triggered slicing retains the chosen compatibility format through success', () => {
  const pending = {current: false}, mode = {current: 'native'};
  const imported = {current: 0}, sliceGeneration = {current: 0};
  const exports: string[] = [];
  let requests = 0;
  const context = {
    isSlicingRef: {current: false}, importGenerationRef: imported, sliceImportGenerationRef: sliceGeneration,
    exportAfterSliceRef: pending, exportFormatRef: mode, selectedOutput: null,
    setSliceScope() {}, setSliceRequest() {requests++;}, setPreviewPlate() {}, setSliceResult() {},
    handleExportPrusaGcode: (name: string) => {exports.push(name);},
  };
  callback('handleExportGcode', context)('prusa');
  assert.equal(pending.current, true); assert.equal(mode.current, 'prusa'); assert.equal(requests, 1);
  sliceGeneration.current = imported.current;
  callback('handleSliceSuccess', context)({filename: 'new.gcode'});
  assert.deepEqual(exports, ['new.gcode']); assert.equal(pending.current, false);
});

test('ordinary cached export requests viewer metadata without a special menu choice', () => {
  const exports: any[] = [];
  callback('handleExportGcode', {
    isSlicingRef: {current: false}, importGenerationRef: {current: 0},
    exportAfterSliceRef: {current: false}, exportFormatRef: {current: 'native'},
    selectedOutput: {filename: 'ordinary.gcode'},
    handleExportPrusaGcode: (name: string, format: string) => exports.push([name, format]),
    document: {createElement() {throw new Error('Ordinary export bypassed metadata preparation');}},
  })();
  assert.deepEqual(exports, [['ordinary.gcode', 'portable']]);
});

test('ordinary slice-then-export retains the viewer-aware default', () => {
  const mode = {current: 'native'}, pending = {current: false}, exports: any[] = [];
  const context = {
    isSlicingRef: {current: false}, importGenerationRef: {current: 0}, sliceImportGenerationRef: {current: 0},
    exportAfterSliceRef: pending, exportFormatRef: mode, selectedOutput: null,
    setSliceScope() {}, setSliceRequest() {}, setPreviewPlate() {}, setSliceResult() {},
    handleExportPrusaGcode: (name: string, format: string) => exports.push([name, format]),
    document: {createElement() {throw new Error('Default export lost metadata after slicing');}},
  };
  callback('handleExportGcode', context)();
  assert.equal(mode.current, 'portable');
  context.sliceImportGenerationRef.current = context.importGenerationRef.current; // Actual slicing captures this generation when its edit lock begins.
  callback('handleSliceSuccess', context)({filename: 'new.gcode'});
  assert.deepEqual(exports, [['new.gcode', 'portable']]);
  assert.equal(pending.current, false);
});

test('portable export preflights the normal filename and reports viewer limitations', async () => {
  const requests: string[] = [], downloads: any[] = [];
  let notice = '';
  await callback('handleExportPrusaGcode', {
    encodeURIComponent,
    fetch: async (url: string) => {requests.push(url);return {ok:true,json:async()=>({success:true,filename:'ordinary.gcode',warnings:['Viewer estimates can differ.']})};},
    setExportNotice(value: string) {notice=value;},setAppError() {},
    document:{createElement(){const link={href:'',download:'',click(){downloads.push({...this});}};return link;}},
  })('ordinary.gcode','portable');
  assert.deepEqual(requests,['/api/files/export-info/ordinary.gcode?format=portable']);
  assert.equal(downloads[0].href,'/api/files/download/ordinary.gcode?format=portable');
  assert.equal(downloads[0].download,'ordinary.gcode');
  assert.match(notice,/G-code exported with viewer metadata/);assert.match(notice,/Viewer estimates can differ/);
});

test('raw export is explicit and one-off; the next ordinary export returns to portable mode', () => {
  const downloads: any[] = [], metadata: any[] = [];
  const context = {
    isSlicingRef:{current:false},importGenerationRef:{current:0},exportAfterSliceRef:{current:false},exportFormatRef:{current:'portable'},
    selectedOutput:{filename:'ordinary.gcode'},handleExportPrusaGcode:(name:string,format:string)=>metadata.push([name,format]),
    document:{createElement(){const link={href:'',download:'',click(){downloads.push({...this});}};return link;}},
  };
  const exportGcode=callback('handleExportGcode',context);
  exportGcode('native');assert.equal(downloads[0].href,'/api/files/download/ordinary.gcode?format=native');assert.deepEqual(metadata,[]);
  exportGcode();assert.deepEqual(metadata,[['ordinary.gcode','portable']]);
});

test('Navbar makes ordinary exports portable and exposes an explicit original raw action', () => {
  const navbar=readFileSync(new URL('../src/components/Navbar.tsx',import.meta.url),'utf8');
  assert.match(navbar,/onExportGcode\('portable'\)/);
  assert.match(navbar,/Export original G-code \(raw\)/);
  assert.match(navbar,/onExportGcode\?\.\('native'\)/);
  assert.doesNotMatch(navbar,/Export for Prusa viewer/);
});
