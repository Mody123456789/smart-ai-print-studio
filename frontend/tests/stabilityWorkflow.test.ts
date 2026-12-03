import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {normalizeFindingReport, stabilityInputKey, stabilityDisplayStatus} from '../src/utils/printFindings.ts';

const source = readFileSync(new URL('../src/components/SlicerWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('SlicerWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function checkCallback(context: any, name = 'handleCheckStability') {
  let node: ts.Expression | undefined;
  function visit(item: ts.Node) {
    if (ts.isVariableDeclaration(item) && item.name.getText(ast) === name) node = item.initializer;
    if (!node) ts.forEachChild(item, visit);
  }
  visit(ast); assert.ok(node);
  return vm.runInNewContext(ts.transpileModule(`(${node.getText(ast)})`, {compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText, context);
}

function harness(fail = false) {
  const events: string[] = [], requests: any[] = [];
  let reports: any = {}, busy = false, locked = false;
  const config = {layer_height:.2, support_enabled:false};
  const manifest = [{id:'upright-frame',name:'Glasses frame',triangle_start:0,triangle_count:12}];
  const report = {status:'ready',plate_id:2,scene_revision:8,mesh_sha256:'mesh',config_sha256:'cfg',findings:[],reasons:[],coverage:{geometry:true,toolpath:false},summary:{errors:0,warnings:0,infos:0}};
  const context: any = {
    slicingRef:{current:false},isCheckingStability:false,stabilityCheckGenerationRef:{current:0},
    scene:{activePlateId:2},lastRevisionRef:{current:7},latestConfigRef:{current:config},latestFilamentSlotsRef:{current:[{type:'PLA'}]},
    setIsCheckingStability(value:boolean){busy=value;},
    canvasRef:{current:{setInteractionLocked(value:boolean){locked=value;events.push(`lock:${value}`);if(value)context.lastRevisionRef.current=8;},
      exportPlates(){assert.equal(locked,true);events.push('export');return [{id:2,file:new File(['mesh'],'plate.stl'),settings:{bed_type:'PEI'},object_manifest:manifest}];}}},
    sliceConfig:(settings:any)=>({...config,...settings,preserve_placement:true}),
    fetch:async(url:string,options:any)=>{assert.equal(locked,false,'Only synchronous mesh export holds the edit lock');requests.push({url,options});
      if(url==='/api/files/upload')return{ok:true,json:async()=>({filename:'uploaded.stl'})};
      return fail?{ok:false,json:async()=>({detail:'Analysis unavailable'})}:{ok:true,json:async()=>report};},
    setStabilityReports(update:any){reports=update(reports);},normalizeFindingReport,stabilityInputKey,FormData,Error,
  };
  return {context,events,requests,manifest,run:()=>checkCallback(context)(),state:()=>({reports,busy,locked})};
}

test('stability action exports locked baked geometry and sends object identity as top-level API metadata', async()=>{
  const h=harness();await h.run();
  assert.deepEqual(h.events,['lock:true','export','lock:false']);
  const body=JSON.parse(h.requests[1].options.body);
  assert.equal(body.filename,'uploaded.stl');assert.equal(body.plate_id,2);assert.equal(body.scene_revision,8);
  assert.deepEqual(body.object_manifest,h.manifest);assert.equal(body.config.preserve_placement,true);
  assert.equal(body.config.object_manifest,undefined);
  assert.equal(h.state().reports[2].report.status,'ready');assert.equal(h.state().busy,false);assert.equal(h.state().locked,false);
});

test('failed analysis is explicitly unavailable and always releases the busy state',async()=>{
  const h=harness(true);await h.run();
  assert.equal(h.state().reports[2].report.status,'error');
  assert.match(h.state().reports[2].report.reasons[0],/Analysis unavailable/);
  assert.equal(h.state().busy,false);assert.equal(h.state().locked,false);
});

test('late preflight results stay bound to their original plate and are stale after config changes',async()=>{
  const h=harness();let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});const originalFetch=h.context.fetch;
  h.context.fetch=async(url:string,options:any)=>{if(url==='/api/slicer/stability')await gate;return originalFetch(url,options);};
  const pending=h.run();await new Promise(resolve=>setImmediate(resolve));
  h.context.latestConfigRef.current={layer_height:.3,support_enabled:true};h.context.scene.activePlateId=3;
  release();await pending;
  const checked=h.state().reports[2];assert.ok(checked);assert.equal(h.state().reports[3],undefined);
  assert.equal(stabilityDisplayStatus(checked.report,checked.checkedKey,stabilityInputKey(2,8,h.context.latestConfigRef.current,h.context.latestFilamentSlotsRef.current)),'stale');
});

for (const sliceFails of [false,true]) test(`a later ${sliceFails?'failed':'successful'} slice invalidates an older pending preflight without leaving busy or unlocking slicing`,async()=>{
  const h=harness();let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});const originalFetch=h.context.fetch;
  h.context.fetch=async(url:string,options:any)=>{
    if(url==='/api/slicer/stability'){await gate;return originalFetch(url,options);}
    if(url==='/api/slicer/advanced_slice')return{ok:!sliceFails,json:async()=>sliceFails?{detail:'Slice unavailable'}:
      {success:true,filename:'new.gcode',stability:{status:'ready',plate_id:2,scene_revision:8,mesh_sha256:'mesh',config_sha256:'cfg',
        findings:[],reasons:['new post-slice evidence'],coverage:{geometry:true,toolpath:true}}}};
    return originalFetch(url,options);
  };
  Object.assign(h.context,{setIsSlicing(){},editingSurfaceRef:{current:{inert:false}},setSliceErrorToast(){},
    onSlicingStateChange(){},sliceScope:'plate',selectedBrand:'Generic',onSliceSuccess(){},onNavigateToPreview(){},
    uploadPlateFiles:async()=>[{id:2,name:'Plate 2',filename:'new.stl',settings:{}}]});
  const pending=h.run();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state().busy,true);
  await checkCallback(h.context,'handleSlice')();
  assert.equal(h.state().busy,false,'Slice must release preflight busy even when its old request is still pending');
  release();await pending;
  assert.equal(h.state().busy,false);
  assert.equal(h.state().locked,false);
  if(!sliceFails)assert.equal(h.state().reports[2].report.coverage.toolpath,true,'An older geometry-only result must not hide the newer toolpath report');
  else assert.equal(h.state().reports[2],undefined,'A canceled old check must not publish after the failed slice');
});
