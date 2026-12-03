export interface PlateConfig {
  id: number;
  name: string;
  locked: boolean;
  bedType: string;
  printSequence: string;
  firstLayerFilamentSeq: 'Auto' | 'Custom';
  firstLayerCustomOrder: string;
  otherLayersFilamentSeq: 'Auto' | 'Custom';
  otherLayersStartLayer: number;
  otherLayersEndLayer: number;
  spiralVase: 'Default' | 'Enable' | 'Disable';
  skirtStartAngle: number;
}

export interface PlateSliceSettings {
  bed_type: string;
  print_sequence?: 'by_layer' | 'by_object';
  spiral_vase?: boolean;
}

export function createPlateConfig(id: number, bedType: string): PlateConfig {
  return {
    id, name: `Plate ${id}`, locked: false, bedType,
    printSequence: 'Default', firstLayerFilamentSeq: 'Auto', firstLayerCustomOrder: '1,2,3,4',
    otherLayersFilamentSeq: 'Auto', otherLayersStartLayer: 2, otherLayersEndLayer: 999,
    spiralVase: 'Default', skirtStartAngle: 0,
  };
}

/** Only send overrides the slicing API actually supports. Default inherits the global preset. */
export function getPlateSliceSettings(plate: PlateConfig): PlateSliceSettings {
  const settings: PlateSliceSettings = { bed_type: plate.bedType };
  if (plate.printSequence === 'By object' || plate.printSequence === 'by_object') settings.print_sequence = 'by_object';
  if (plate.printSequence === 'By layer' || plate.printSequence === 'by_layer') settings.print_sequence = 'by_layer';
  if (plate.spiralVase !== 'Default') settings.spiral_vase = plate.spiralVase === 'Enable';
  return settings;
}

/** A draft belongs to its original plate, even if selection changed while it was open. */
export function updatePlateSettings(plates: PlateConfig[], draft: PlateConfig): PlateConfig[] {
  return plates.map((plate) => plate.id !== draft.id || plate.locked ? plate : {
    ...draft, id: plate.id, locked: plate.locked, name: draft.name.trim() || plate.name,
  });
}
