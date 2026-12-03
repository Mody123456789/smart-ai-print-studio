import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as THREE from 'three';

const source=readFileSync(new URL('../src/components/PreviewWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('PreviewWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function locate(context:any){
  let expression:ts.Expression|undefined;
  function visit(node:ts.Node){if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='locateWarning')expression=node.initializer;if(!expression)ts.forEachChild(node,visit);}
  visit(ast);assert.ok(expression);
  return vm.runInNewContext(ts.transpileModule(`(${expression.getText(ast)})`,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText,context);
}

test('Preview warning location jumps to the affected layer and focuses actual G-code XY without altering paths',()=>{
  let layer=0,progress=0,playing=true;
  const camera=new THREE.PerspectiveCamera();camera.position.set(150,100,150);
  const orbit={target:new THREE.Vector3(100,0,100),update(){}};
  const context={THREE,totalLayers:10,setIsPlaying(value:boolean){playing=value;},setCurrentLayer(value:number){layer=value;},setLineScrubPercent(value:number){progress=value;},cameraRef:{current:camera},orbitRef:{current:orbit},needsRenderRef:{current:false},window:{},selectSourceLine(){throw new Error('Layer target takes priority');}};
  locate(context)({plateId:2,objectId:'upright',layer:6,bounds:{min_x:20,max_x:40,min_y:80,max_y:90,min_z:1,max_z:7}});
  assert.equal(layer,6);assert.equal(progress,100);assert.equal(playing,false);
  assert.deepEqual(orbit.target.toArray(),[30,4,85]);
  assert.equal(context.needsRenderRef.current,true);
  locate(context)({plateId:2,layer:99});assert.equal(layer,10);
});
