import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createObjectManifest, stabilityInputKey, stabilityDisplayStatus, normalizeFindingReport} from '../src/utils/printFindings.ts';
import {exportMeshesAsStl} from '../src/utils/sceneObjects.ts';

test('object manifest exactly covers the emitted STL triangle order across indexed and nonindexed objects', () => {
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3)); a.name = 'Thin upright frame';
  const empty = new THREE.Mesh(new THREE.BufferGeometry());
  const b = new THREE.Mesh(new THREE.BoxGeometry(5, 1, 60).toNonIndexed()); b.name = 'Lying arm';
  a.position.set(10, 5, 10); a.scale.set(-1, 2, 1); b.position.set(30, .5, 50);
  const meshes = [a, empty, b];
  const manifest = createObjectManifest(meshes);
  assert.deepEqual(manifest, [
    {id: a.uuid, name: a.name, triangle_start: 0, triangle_count: 12},
    {id: b.uuid, name: b.name, triangle_start: 12, triangle_count: 12},
  ]);
  const buffer = exportMeshesAsStl(meshes, 210);
  assert.equal(manifest.reduce((sum, item) => sum + item.triangle_count, 0), new DataView(buffer).getUint32(80, true));
  assert.equal(manifest[1].triangle_start, manifest[0].triangle_count);
});

test('freshness keys include physical scene, active plate, all configuration and material changes', () => {
  const config = {layer_height: .2, support_enabled: false, bed_type: 'PEI'};
  const slots = [{id: 1, type: 'PLA', color: '#123456'}];
  const original = stabilityInputKey(1, 7, config, slots);
  assert.equal(original, stabilityInputKey(1, 7, {bed_type: 'PEI', support_enabled: false, layer_height: .2}, slots));
  assert.notEqual(original, stabilityInputKey(2, 7, config, slots));
  assert.notEqual(original, stabilityInputKey(1, 8, config, slots));
  assert.notEqual(original, stabilityInputKey(1, 7, {...config, support_enabled: true}, slots));
  assert.notEqual(original, stabilityInputKey(1, 7, config, [{...slots[0], type: 'PETG'}]));
});

const valid = {status: 'ready', plate_id: 1, scene_revision: 7, mesh_sha256: 'abc', config_sha256: 'cfg', findings: [], reasons: [], coverage: {geometry: true, toolpath: false}, summary: {errors: 0, warnings: 0, infos: 0}};

test('unavailable and stale reports cannot be presented as an empty successful check', () => {
  const report = normalizeFindingReport(valid);
  assert.equal(stabilityDisplayStatus(report, 'same', 'same'), 'ready');
  assert.equal(stabilityDisplayStatus(report, 'old', 'new'), 'stale');
  assert.equal(stabilityDisplayStatus(null, null, 'new'), 'unknown');
  assert.equal(normalizeFindingReport({}).status, 'unknown');
  assert.equal(normalizeFindingReport({...valid, findings: null}).status, 'unknown');
  assert.equal(normalizeFindingReport({...valid, status: 'unknown', reasons: ['Mesh unavailable']}).status, 'unknown');
});

test('finding normalization retains component identity, measured evidence, affected layers and bounds', () => {
  const finding = {id:'thin-1', code:'SLENDER_COMPONENT', source:'geometry', severity:'warning', title:'Thin upright component', explanation:'Small contact width', suggested_action:'Review orientation', object_id:'frame', object_name:'Frame', component_id:'component-2', evidence:[{name:'Minimum width',value:1,unit:'mm'}], bounds:{min_x:0,max_x:100,min_y:0,max_y:1,min_z:0,max_z:80}, affected_layers:{start:4,end:6}};
  assert.deepEqual(normalizeFindingReport({...valid, findings:[finding]}).findings[0], finding);
});

test('ready requires actual coverage, configuration identity and geometry identity when applicable', () => {
  for (const malformed of [
    {...valid, coverage:{geometry:false,toolpath:false}}, {...valid, config_sha256:''},
    {...valid, config_sha256:undefined}, {...valid, mesh_sha256:null}, {...valid, scene_revision:undefined},
  ]) assert.equal(normalizeFindingReport(malformed).status, 'unknown');
  assert.equal(normalizeFindingReport({...valid, plate_id:null,scene_revision:null,mesh_sha256:null,
    coverage:{geometry:false,toolpath:true}}).status, 'ready', 'Imported G-code may lack mesh/object/scene ownership');
});

test('malformed locations or nonfinite evidence cannot appear as a successful report', () => {
  const finding = {id:'test',code:'TEST',source:'geometry',severity:'warning',title:'Test',explanation:'Test',
    suggested_action:'Inspect',object_id:null,object_name:null,component_id:null,evidence:[{name:'height',value:1,unit:'mm'}]};
  for (const malformed of [
    {...finding,evidence:[{name:'height',value:Infinity,unit:'mm'}]},
    {...finding,evidence:[null]}, {...finding,evidence:[{name:'height',value:{},unit:'mm'}]},
    {...finding,bounds:{min_x:0,max_x:1,min_y:0,max_y:1,min_z:0,max_z:NaN}},
    {...finding,bounds:{min_x:2,max_x:1,min_y:0,max_y:1,min_z:0,max_z:1}},
    {...finding,affected_layers:{start:0,end:1}}, {...finding,affected_layers:{start:4,end:2}},
    {...finding,source_line:-1}, {...finding,object_id:123},
  ]) assert.equal(normalizeFindingReport({...valid,findings:[malformed]}).status,'unknown');
});

test('a response from a different plate or scene cannot be rebound to the current request', () => {
  assert.equal(normalizeFindingReport(valid,{plateId:1,sceneRevision:7}).status,'ready');
  assert.equal(normalizeFindingReport(valid,{plateId:2,sceneRevision:7}).status,'unknown');
  assert.equal(normalizeFindingReport(valid,{plateId:1,sceneRevision:8}).status,'unknown');
});
