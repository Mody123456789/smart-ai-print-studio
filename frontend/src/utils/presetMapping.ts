export interface CatalogPrinter {
  id: string; name: string; brand?: string;
  bed_x: number; bed_y: number; bed_z: number; nozzle_diameter: number;
  [key: string]: unknown;
}

export interface CatalogPreset {
  id: string; name: string; type?: string; custom?: boolean;
  config?: Record<string, any>;
  [key: string]: unknown;
}

// FullSlicerConfig sections 1–2 belong to the machine/material, even when a
// saved process was created with those values present in the workspace.
// Excluding them preserves all quality/strength/speed/support/multimaterial/
// other process fields, including UI acceleration aliases and advanced edits.
const NON_PROCESS_KEYS = new Set([
  'printer_name', 'nozzle_diameter', 'nozzle_type', 'emit_machine_limits_to_gcode',
  'bed_x', 'bed_y', 'bed_z', 'bed_type', 'bed_shape', 'gcode_flavor',
  'retraction_distance', 'retraction_speed', 'deretraction_speed', 'firmware_retraction',
  'z_hop', 'z_hop_type', 'retract_restart_extra', 'retract_restart_extra_toolchange',
  'retract_when_changing_layer', 'wipe_distance', 'retract_before_wipe', 'cooling_tube_retraction',
  'max_print_speed', 'max_acceleration_x', 'max_acceleration_y', 'max_acceleration_z', 'max_acceleration_e',
  'max_jerk_x', 'max_jerk_y', 'max_jerk_z', 'max_jerk_e', 'start_gcode', 'end_gcode', 'layer_gcode',
  'filament_type', 'filament_density', 'filament_diameter', 'filament_color', 'flow_ratio',
  'pressure_advance_enabled', 'enable_pressure_advance', 'pressure_advance',
  'nozzle_temp_initial', 'nozzle_temp_other', 'bed_temp_initial', 'bed_temp_other', 'chamber_temperature',
  'fan_speed_min', 'fan_speed_max', 'fan_layer', 'close_fan_first_layers', 'auxiliary_fan_speed',
  'fan_cooling_layer_time', 'slow_down_layer_time', 'slow_down_min_speed', 'max_volumetric_speed',
  'filament_cost', 'filament_spool_weight', 'filament_retraction_override', 'filament_retract_length',
  'filament_retract_speed', 'filament_slots', 'model_transform', 'preserve_placement',
]);

export function processConfigSnapshot(config: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(config).filter(([key]) => !NON_PROCESS_KEYS.has(key)));
}

function copyNumbers(source: Record<string, unknown>, fields: Record<string, string>): Record<string, any> {
  const patch: Record<string, any> = {};
  for (const [from, to] of Object.entries(fields)) {
    const value = source[from];
    if (typeof value === 'number' && Number.isFinite(value)) patch[to] = value;
  }
  return patch;
}

export function printerPresetPatch(printer: CatalogPrinter): Record<string, any> {
  for (const key of ['bed_x', 'bed_y', 'bed_z', 'nozzle_diameter']) {
    if (typeof printer[key] !== 'number' || !Number.isFinite(printer[key]) || Number(printer[key]) <= 0) {
      throw new Error(`Printer preset ${printer.name} has an invalid ${key}.`);
    }
  }
  return { printer_name: printer.name, bed_x: printer.bed_x, bed_y: printer.bed_y,
    bed_z: printer.bed_z, nozzle_diameter: printer.nozzle_diameter };
}

export function filamentPresetPatch(preset: CatalogPreset): Record<string, any> {
  const patch = copyNumbers(preset, {
    nozzle_temp_initial: 'nozzle_temp_initial', nozzle_temp: 'nozzle_temp_other',
    bed_temp_initial: 'bed_temp_initial', bed_temp: 'bed_temp_other',
    density: 'filament_density', flow_ratio: 'flow_ratio', max_volumetric_speed: 'max_volumetric_speed',
  });
  if (preset.type) patch.filament_type = preset.type;
  for (const [from, to] of [['fan_min', 'fan_speed_min'], ['fan_max', 'fan_speed_max']]) {
    const value = preset[from];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100) {
      patch[to] = Math.round(value * 255 / 100);
    }
  }
  return patch;
}

export function processPresetPatch(preset: CatalogPreset): Record<string, any> {
  if (preset.custom && preset.config) return processConfigSnapshot(preset.config);
  return copyNumbers(preset, {
    layer_height: 'layer_height', initial_layer: 'initial_layer_height',
    speed_outer: 'speed_outer_wall', speed_inner: 'speed_inner_wall',
    infill_speed: 'speed_infill', speed_infill: 'speed_infill',
    wall_loops: 'wall_loops', top_shell_layers: 'top_shell_layers', bottom_shell_layers: 'bottom_shell_layers',
    infill_density: 'infill_density',
  });
}

export function presetMatchesConfig(patch: Record<string, any>, config: Record<string, any>): boolean {
  const fields = Object.entries(patch);
  return fields.length > 0 && fields.every(([key, value]) => typeof value === 'number'
    ? typeof config[key] === 'number' && Math.abs(config[key] - value) < 1e-6
    : config[key] === value);
}
