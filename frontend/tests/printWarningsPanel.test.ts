import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const source = readFileSync(new URL('../src/components/PrintWarningsPanel.tsx', import.meta.url), 'utf8');
const javascript = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020, esModuleInterop: true}}).outputText;
const exported: any = {};
vm.runInNewContext(javascript, {exports: exported, require: createRequire(import.meta.url)});
const Panel = exported.PrintWarningsPanel;
const report = {status:'ready', plate_id:2, scene_revision:7, mesh_sha256:'abc', config_sha256:'cfg', reasons:[], coverage:{geometry:true, toolpath:false}, summary:{errors:0,warnings:1,infos:0}, findings:[
  {id:'thin', code:'SLENDER_COMPONENT', source:'geometry', severity:'warning', title:'Thin upright component', explanation:'Narrow contact on an upright part', suggested_action:'Review orientation', object_id:'frame', object_name:'Glasses frame', component_id:'component-1', evidence:[{name:'Contact width',value:1,unit:'mm'}], affected_layers:{start:3,end:5}},
]};

test('warning cards show the actual component, units and source without a success probability', () => {
  const html = renderToStaticMarkup(React.createElement(Panel, {report, onLocate(){}}));
  assert.match(html, /data-finding-code="SLENDER_COMPONENT"/);
  assert.match(html, /Glasses frame/); assert.match(html, /component-1/);
  assert.match(html, /Contact width/); assert.match(html, />1 mm</);
  assert.match(html, /Geometry/); assert.match(html, /Layers 3–5/);
  assert.doesNotMatch(html, /100%|success probability|safe to print/);
});

test('stale reports retain their explanation but disable locating and ask for a recheck', () => {
  const html = renderToStaticMarkup(React.createElement(Panel, {report, status:'stale', onLocate(){}, onCheck(){}}));
  assert.match(html, /data-status="stale"/);
  assert.match(html, /Stale · recheck/);
  assert.match(html, /disabled=""[^>]*aria-label="Locate Glasses frame"/);
  assert.match(html, /Recheck/);
});

test('unknown and genuinely checked empty findings remain visibly different', () => {
  const unknown = renderToStaticMarkup(React.createElement(Panel, {report:null, onCheck(){}}));
  const empty = renderToStaticMarkup(React.createElement(Panel, {report:{...report, findings:[]}}));
  assert.match(unknown, /Not checked \/ unavailable/);
  assert.doesNotMatch(unknown, /No findings/);
  assert.match(empty, /No findings/);
  assert.match(empty, /not a print-success guarantee/);
});

test('partial unknown analysis keeps measured locations inspectable without claiming the check was complete', () => {
  const html = renderToStaticMarkup(React.createElement(Panel, {report:{...report,status:'unknown',reasons:['Some toolpaths could not be analyzed']},onLocate(){}}));
  assert.match(html,/Not checked \/ unavailable/);
  assert.match(html,/Some toolpaths could not be analyzed/);
  assert.doesNotMatch(html,/disabled=""[^>]*aria-label="Locate Glasses frame"/);
});
