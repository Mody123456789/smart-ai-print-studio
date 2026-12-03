import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filamentPresetPatch, printerPresetPatch, processPresetPatch, processConfigSnapshot, presetMatchesConfig } from '../src/utils/presetMapping.ts';

test('genuine machine geometry is applied without branded or dimensional fallbacks', () => {
  assert.deepEqual(printerPresetPatch({id:'real-id',name:'Actual machine',bed_x:180,bed_y:180,bed_z:180,nozzle_diameter:0.25}),
    {printer_name:'Actual machine',bed_x:180,bed_y:180,bed_z:180,nozzle_diameter:0.25});
  assert.throws(() => printerPresetPatch({id:'bad',name:'Incomplete',bed_x:0,bed_y:180,bed_z:180,nozzle_diameter:0.4}), /invalid bed_x/);
});

test('filament preserves distinct first/other temperatures, density and flow, and converts fan percent to byte units', () => {
  const preset = {id:'actual-filament',name:'Actual PETG',type:'PETG',nozzle_temp_initial:245,nozzle_temp:240,
    bed_temp_initial:80,bed_temp:75,density:1.27,flow_ratio:0.96,fan_min:0,fan_max:50,max_volumetric_speed:9};
  assert.deepEqual(filamentPresetPatch(preset), {filament_type:'PETG',nozzle_temp_initial:245,nozzle_temp_other:240,
    bed_temp_initial:80,bed_temp_other:75,filament_density:1.27,flow_ratio:0.96,fan_speed_min:0,fan_speed_max:128,max_volumetric_speed:9});
  assert.equal(filamentPresetPatch({...preset,fan_min:100}).fan_speed_min,255);
});

test('missing preset values preserve custom configuration rather than inventing temperatures or cooling', () => {
  assert.deepEqual(filamentPresetPatch({id:'sparse',name:'Sparse',type:'PLA'}), {filament_type:'PLA'});
  assert.deepEqual(filamentPresetPatch({id:'bad',name:'Bad',nozzle_temp:NaN,fan_min:255}), {});
});

test('process applies API initial_layer and actual outer/inner/infill speeds', () => {
  assert.deepEqual(processPresetPatch({id:'actual',name:'Actual process',layer_height:0.12,initial_layer:0.2,
    speed_outer:35,speed_inner:55,infill_speed:70}),
    {layer_height:0.12,initial_layer_height:0.2,speed_outer_wall:35,speed_inner_wall:55,speed_infill:70});
});

test('custom process snapshots retain process edits without replacing machine or material settings', () => {
  const config = {layer_height:0.16,initial_layer_height:0.22,support_enabled:false,infill_density:31,
    scarf_seam_flow:93,accel_normal:2100,flush_into_support:false,filament_change_macro:'M600',
    post_processing_scripts:'process.py',exclude_objects:true,
    printer_name:'Old machine',bed_x:180,bed_y:180,bed_z:180,nozzle_diameter:0.25,gcode_flavor:'marlin',
    retraction_distance:3,start_gcode:'G28',filament_type:'PLA',filament_density:1.24,flow_ratio:0.97,
    nozzle_temp_initial:210,nozzle_temp_other:205,bed_temp_initial:55,bed_temp_other:50,
    fan_speed_min:128,fan_speed_max:255,max_volumetric_speed:10,pressure_advance:0.02};
  const patch = processPresetPatch({id:'custom-1',name:'Custom preset',custom:true,config});
  assert.deepEqual(patch,{layer_height:0.16,initial_layer_height:0.22,support_enabled:false,infill_density:31,
    scarf_seam_flow:93,accel_normal:2100,flush_into_support:false,filament_change_macro:'M600',
    post_processing_scripts:'process.py',exclude_objects:true});
  assert.notEqual(patch,config);
  assert.equal(config.flow_ratio,0.97);
});

test('custom snapshots cover every FullSlicerConfig process field and exclude all machine/material fields', () => {
  const source = readFileSync(new URL('../../backend/slicer/advanced_slicer.py',import.meta.url),'utf8');
  const keys = (part: string) => [...part.matchAll(/^    ([a-z][a-z0-9_]*):/gm)].map((match) => match[1]);
  const machineAndMaterial = keys(source.split('# === 3. Quality Settings ===')[0]);
  const process = keys(source.split('# === 3. Quality Settings ===')[1].split('    model_transform:')[0]);
  const config = Object.fromEntries([...machineAndMaterial,...process].map((key,index) => [key,index]));
  assert.deepEqual(Object.keys(processConfigSnapshot(config)),process);
  assert.deepEqual(processPresetPatch({id:'saved',name:'Saved',custom:true,config}),
    Object.fromEntries(process.map((key) => [key,config[key]])));
});

test('catalog recognition never changes configuration and rejects a manually edited machine', () => {
  const patch = {printer_name:'Actual machine',bed_x:220,bed_y:220,bed_z:250,nozzle_diameter:0.4};
  const config = {...patch,support_enabled:false};
  assert.equal(presetMatchesConfig(patch,config),true);
  assert.equal(presetMatchesConfig(patch,{...config,bed_x:230}),false);
  assert.equal(presetMatchesConfig({},config),false);
  assert.deepEqual(config,{...patch,support_enabled:false});
});
