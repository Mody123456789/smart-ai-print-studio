import React, { useState, useEffect, useMemo, useRef, useCallback, createContext, useContext } from 'react';
import {
  AlertTriangle,
  Sliders,
  Layers,
  Flame,
  Printer,
  Search,
  Settings,
  Edit3,
  FileDown,
  X,
  Wifi,
  ChevronLeft,
  ChevronRight,
  Box
} from 'lucide-react';
import { ThreeCanvas, ModelTransform, ModelParsedStats, ThreeCanvasHandle, SceneSnapshot, PlateSliceSettings } from './ThreeCanvas';
import { filamentPresetPatch, printerPresetPatch, processPresetPatch, processConfigSnapshot, presetMatchesConfig } from '../utils/presetMapping';
import type { CatalogPrinter, CatalogPreset } from '../utils/presetMapping';
import { PrintWarningsPanel } from './PrintWarningsPanel';
import { normalizeFindingReport, stabilityDisplayStatus, stabilityInputKey } from '../utils/printFindings';
import type { FindingReport, ObjectManifestEntry } from '../types/printFindings';

const ParamSearchContext = createContext<string>('');

interface SlicerWorkspaceProps {
  isActive?: boolean;
  onSliceSuccess: (result: any) => void;
  onNavigateToPreview: () => void;
  activeModelName?: string | null;
  onModelChange?: (model: string | null) => void;
  onNavigateToDevice?: () => void;
  sliceRequest?: number;
  sliceScope?: 'plate' | 'all';
  onSceneRevision?: () => void;
  onActivePlateChange?: (plateId: number) => void;
  onSlicingStateChange?: (isSlicing: boolean, error?: string | null) => void;
  printerProfile?: {
    brand?: string | null;
    model?: string | null;
    bed_x?: number;
    bed_y?: number;
    bed_z?: number;
    nozzle_diameter?: number;
  } | null;
}

// Helper: 2-column parameter row matching Hybrid Fluent-Carbon OrcaSlicer
const ParamRow: React.FC<{
  label: string;
  value: any;
  unit?: string;
  type?: 'number' | 'text' | 'select' | 'checkbox';
  options?: Array<{ value: string; label: string }>;
  onChange: (val: any) => void;
  advanced?: boolean;
  showAdvanced?: boolean;
}> = ({ label, value, unit, type = 'number', options, onChange, advanced, showAdvanced }) => {
  const searchQuery = useContext(ParamSearchContext);
  if (advanced && !showAdvanced) return null;
  if (searchQuery.trim() && !label.toLowerCase().includes(searchQuery.trim().toLowerCase())) {
    return null;
  }
  return (
    <div className="flex items-center justify-between py-1 px-3 text-xs hover:bg-fc-layer2/70 transition-colors">
      <div className="flex items-center min-w-0 mr-2">
        {advanced && showAdvanced && (
          <span
            className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0"
            title="Advanced parameter"
          />
        )}
        <span className="text-fc-textSecondary font-normal truncate" title={label}>
          {label}
        </span>
      </div>
      <div className="flex-shrink-0">
        {type === 'checkbox' ? (
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
            className="w-4 h-4 accent-[var(--fc-accent)] rounded cursor-pointer"
          />
        ) : type === 'select' ? (
          <select
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="w-[110px] h-[24px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-1 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
          >
            {options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <div className="relative w-[110px]">
            <input
              type={type}
              value={value}
              onChange={(e) => {
                if (type === 'number') {
                  const parsed = parseFloat(e.target.value);
                  onChange(Number.isNaN(parsed) ? 0 : parsed);
                } else {
                  onChange(e.target.value);
                }
              }}
              className={`w-full h-[24px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-1.5 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent font-mono ${
                type === 'number' ? 'fc-tabular' : ''
              } ${unit ? 'pr-6' : ''}`}
            />
            {unit && (
              <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-fc-textMuted font-mono pointer-events-none">
                {unit}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

// Helper: Group header with icon and bold title (auto-hides when all children are filtered out)
const ParamGroup: React.FC<{
  title: string;
  icon?: string;
  children: React.ReactNode;
}> = ({ title, icon, children }) => {
  const searchQuery = useContext(ParamSearchContext);
  const query = searchQuery.trim().toLowerCase();
  const hasVisibleChild = React.Children.toArray(children).some((child) => {
    if (!React.isValidElement(child)) return Boolean(child);
    if (child.type === ParamRow) {
      const props = child.props as { label?: string; advanced?: boolean; showAdvanced?: boolean };
      if (props.advanced && !props.showAdvanced) return false;
      if (query && !(props.label || '').toLowerCase().includes(query)) return false;
    }
    return true;
  });

  if (!hasVisibleChild) return null;

  return (
    <div className="border-b border-fc-borderSubtle last:border-none pb-1.5 mb-1.5">
      <div className="bg-fc-layer2 border-b border-fc-borderSubtle px-3 py-1 flex items-center gap-1.5 text-[11px] font-bold text-fc-textPrimary uppercase tracking-wider mb-1">
        {icon ? (
          <img
            src={icon}
            alt=""
            className="w-3.5 h-3.5 fc-orca-icon object-contain"
            onError={(e) => {
              (e.target as HTMLElement).style.display = 'none';
            }}
          />
        ) : null}
        <span>{title}</span>
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
};

export const SlicerWorkspace: React.FC<SlicerWorkspaceProps> = React.memo(({
  isActive = true,
  onSliceSuccess,
  onNavigateToPreview,
  activeModelName = null,
  onModelChange,
  onNavigateToDevice,
  sliceRequest,
  sliceScope = 'plate',
  onSceneRevision,
  onActivePlateChange,
  onSlicingStateChange,
  printerProfile = null,
}) => {
  // Sidebar Collapse state
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);

  // Modal Sub-tabs
  const [printerModalTab, setPrinterModalTab] = useState<'basic' | 'gcode' | 'extruder' | 'motion'>('basic');
  const [filamentModalTab, setFilamentModalTab] = useState<'filament' | 'cooling' | 'temps' | 'volumetric'>('filament');
  const [presetSavedToast, setPresetSavedToast] = useState<boolean>(false);

  // Files & Model State
  const canvasRef = useRef<ThreeCanvasHandle | null>(null);
  const editingSurfaceRef = useRef<HTMLDivElement | null>(null);
  const [isSlicing, setIsSlicing] = useState(false);
  const [scene, setScene] = useState<SceneSnapshot>({ objects: [], activePlateId: 1, revision: 0, plates: [{ id: 1, name: 'Plate 1', locked: false, objectCount: 0 }] });
  const lastRevisionRef = useRef(0);
  const sceneRevisionCallbackRef = useRef(onSceneRevision);
  sceneRevisionCallbackRef.current = onSceneRevision;
  const activePlateCallbackRef = useRef(onActivePlateChange);
  activePlateCallbackRef.current = onActivePlateChange;
  const [modelStats, setModelStats] = useState<ModelParsedStats | null>(null);
  const [sliceErrorToast, setSliceErrorToast] = useState<string | null>(null);
  const [stabilityReports, setStabilityReports] = useState<Record<number, {report: FindingReport; checkedKey: string}>>({});
  const [isCheckingStability, setIsCheckingStability] = useState(false);
  const stabilityCheckGenerationRef = useRef(0);

  const handleSceneChange = useCallback((snapshot: SceneSnapshot) => {
    setScene(snapshot);
    if (snapshot.revision !== lastRevisionRef.current) {
      lastRevisionRef.current = snapshot.revision;
      sceneRevisionCallbackRef.current?.();
    }
  }, []);

  useEffect(() => {
    activePlateCallbackRef.current?.(scene.activePlateId);
  }, [scene.activePlateId]);

  // Hardware Profiles & Presets
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedBrand, setSelectedBrand] = useState<string>('Custom');
  const [printers, setPrinters] = useState<CatalogPrinter[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [bedType, setBedType] = useState<string>('Smooth High Temp Plate');

  // Filaments
  const [filaments, setFilaments] = useState<CatalogPreset[]>([]);
  const [selectedFilamentId, setSelectedFilamentId] = useState<string>('');
  const [filamentSlots, setFilamentSlots] = useState<Array<{ id: number; color: string; type: string; name: string }>>([
    { id: 1, color: '#009688', type: 'PLA', name: 'Custom PLA settings' },
  ]);

  // Process & Presets
  const [catalogProcesses, setCatalogProcesses] = useState<CatalogPreset[]>([]);
  const [customProcesses, setCustomProcesses] = useState<CatalogPreset[]>([]);
  const processes = useMemo(() => [...catalogProcesses, ...customProcesses], [catalogProcesses, customProcesses]);
  const [selectedProcessId, setSelectedProcessId] = useState<string>('');

  // Sidebar Toggles & Per-Object Controls
  const [viewMode, setViewMode] = useState<'global' | 'objects'>('global');
  const [isAdvanced, setIsAdvanced] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'frequent' | 'quality' | 'strength' | 'speed' | 'support' | 'multimaterial' | 'others'>('frequent');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [objectSearchQuery, setObjectSearchQuery] = useState<string>('');
  const [isSearchVisible, setIsSearchVisible] = useState<boolean>(false);

  // 3D Canvas Gizmo & Transform State
  const [activeTool, setActiveTool] = useState<string>('none');
  const [transform, setTransform] = useState<ModelTransform>({
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 100, y: 100, z: 100 },
  });

  useEffect(() => {
    (window as any).__modelTransform = transform;
  }, [transform]);

  // Modals
  const [isPrinterModalOpen, setIsPrinterModalOpen] = useState<boolean>(false);
  const [isFilamentModalOpen, setIsFilamentModalOpen] = useState<boolean>(false);

  // Slicer Configuration State
  const [config, setConfig] = useState<Record<string, any>>({
    // Machine & Printer Advanced
    printer_name: 'Custom configured printer',
    nozzle_diameter: 0.4,
    nozzle_type: 'brass',
    bed_x: 250.0,
    bed_y: 210.0,
    bed_z: 210.0,
    bed_type: 'Smooth High Temp Plate',
    retraction_distance: 0.8,
    retraction_speed: 35.0,
    deretraction_speed: 30.0,
    z_hop: 0.2,
    z_hop_type: 'spiral',
    retract_restart_extra: 0.0,
    wipe_distance: 2.0,
    firmware_retraction: false,
    emit_machine_limits_to_gcode: true,
    max_acceleration_z: 500,
    max_acceleration_e: 5000,
    max_jerk_z: 0.4,
    max_jerk_e: 5.0,

    // Filament & Filament Advanced
    filament_type: 'PLA',
    filament_color: '#009688',
    flow_ratio: 0.98,
    nozzle_temp_initial: 215.0,
    nozzle_temp_other: 210.0,
    bed_temp_initial: 60.0,
    bed_temp_other: 60.0,
    fan_speed_min: 100,
    fan_speed_max: 255,
    filament_cost: 20.0,
    filament_spool_weight: 1000,
    pressure_advance_enabled: false,
    pressure_advance: 0.02,
    close_fan_first_layers: 1,
    auxiliary_fan_speed: 0,
    chamber_temperature: 0,

    // Quality Tab
    layer_height: 0.20,
    initial_layer_height: 0.24,
    line_width: 0.42,
    outer_wall_line_width: 0.40,
    inner_wall_line_width: 0.45,
    top_surface_line_width: 0.40,
    initial_layer_line_width: 0.50,
    infill_line_width: 0.45,
    internal_solid_infill_line_width: 0.45,
    support_line_width: 0.38,
    bridge_line_width: 0.42,
    seam_position: 'aligned',
    seam_gap: 15.0,
    wipe_on_loops: true,
    scarf_seam_enabled: false,
    scarf_seam_angle: 35,
    scarf_seam_speed: 100,
    scarf_seam_flow: 100,
    role_based_wipe: true,
    staggered_inner_seams: true,
    slice_gap_closing_radius: 0.049,
    resolution: 0.012,
    arc_fitting: true,
    xy_hole_compensation: 0.0,
    xy_contour_compensation: 0.0,
    elephant_foot_compensation: 0.15,
    precise_wall: true,
    precise_z: true,
    small_area_flow_compensation: false,
    ironing_type: 'no_ironing',
    ironing_pattern: 'rectilinear',
    ironing_speed: 30.0,
    ironing_flow: 10.0,
    ironing_spacing: 0.1,
    ironing_inset: 0.21,
    ironing_angle: -1,
    wall_generator: 'Arachne',
    wall_transition_angle: 10.0,
    wall_transition_length: 0.48,
    wall_min_width: 85,
    wall_min_feature_size: 25,
    wall_infill_order: 'inner_outer_inner',
    avoid_crossing_walls: true,
    max_detour_length: 0,
    bridge_flow: 0.95,
    detect_overhang_walls: true,
    make_overhangs_printable: false,
    wall_loop_direction: 'auto',
    only_one_wall_top: true,
    only_one_wall_first_layer: true,

    // Strength Tab
    wall_loops: 3,
    alternate_extra_wall: true,
    detect_thin_walls: true,
    top_shell_layers: 4,
    top_shell_thickness: 0.8,
    top_surface_pattern: 'monotonic',
    bottom_shell_layers: 3,
    bottom_shell_thickness: 0.6,
    bottom_surface_pattern: 'monotonic',
    internal_solid_infill_pattern: 'monotonic',
    infill_density: 15,
    infill_pattern: 'gyroid',
    infill_direction: 45.0,
    infill_wall_overlap: 15.0,
    infill_combination: 1,
    sparse_infill_min_area: 15.0,
    ensure_vertical_shell_thickness: true,
    top_bottom_infill_wall_overlap: 25.0,
    bridge_angle: 0,

    // Speed Tab
    speed_first_layer: 25.0,
    speed_first_layer_infill: 40.0,
    speed_first_layer_travel: 60.0,
    slow_down_layers: 1,
    speed_outer_wall: 45.0,
    speed_inner_wall: 80.0,
    speed_small_perimeter: 35,
    speed_infill: 100.0,
    speed_internal_solid_infill: 90.0,
    speed_top_surface: 50.0,
    speed_gap_infill: 60,
    speed_support: 80.0,
    speed_support_interface: 50,
    speed_travel: 150.0,
    slow_down_for_overhangs: true,
    speed_overhang_10_25: 60,
    speed_overhang_25_50: 40,
    speed_overhang_50_75: 25,
    speed_overhang_75_100: 15,
    speed_bridge: 30,
    speed_internal_bridge: 50,
    accel_normal: 3000.0,
    accel_outer_wall: 1500.0,
    accel_inner_wall: 2000,
    accel_infill: 2500,
    accel_initial_layer: 500,
    accel_top_surface: 1000,
    accel_bridge: 1500,
    accel_travel: 5000.0,
    jerk_default: 9,
    jerk_outer_wall: 7,
    jerk_inner_wall: 9,
    jerk_infill: 10,
    jerk_top_surface: 7,
    jerk_first_layer: 6,
    jerk_travel: 10,

    // Support Tab
    support_enabled: true,
    support_type: 'normal(auto)',
    support_style: 'default',
    support_threshold_angle: 30.0,
    support_on_build_plate_only: true,
    support_critical_regions_only: false,
    support_remove_small_overhangs: true,
    raft_layers: 0,
    raft_contact_distance: 0.2,
    raft_expansion: 3.0,
    support_top_z_distance: 0.20,
    support_bottom_z_distance: 0.20,
    support_base_pattern: 'rectilinear',
    support_base_spacing: 2.5,
    support_top_interface_layers: 3,
    support_bottom_interface_layers: 3,
    support_interface_pattern: 'auto',
    support_interface_spacing: 0.2,
    support_object_xy_distance: 0.5,
    bridge_no_support: false,
    tree_support_branch_distance: 1.0,
    tree_support_tip_diameter: 0.8,
    tree_support_branch_diameter: 2.0,
    tree_support_branch_angle: 45.0,
    tree_support_wall_count: 0,
    tree_support_auto_brim: true,
    tree_support_brim_width: 0.0,

    // Multimaterial Tab
    prime_tower_enabled: false,
    prime_tower_width: 30.0,
    prime_volume: 45.0,
    prime_tower_brim_width: 3.0,
    flush_into_infill: true,
    flush_into_objects: false,
    flush_into_support: true,
    auto_flush: true,
    ooze_prevention: false,
    standby_temperature_delta: 20.0,
    flush_multiplier: 1.0,
    toolchange_retraction_length: 2.0,
    retract_restart_extra_toolchange: 0.0,
    filament_change_macro: 'M600',

    // Others Tab
    skirt_loops: 0,
    skirt_height: 1,
    skirt_distance: 2.0,
    draft_shield: false,
    brim_type: 'auto',
    brim_width: 5.0,
    brim_object_gap: 0.0,
    prime_line: true,
    fuzzy_skin: 'none',
    fuzzy_skin_point_distance: 0.8,
    fuzzy_skin_thickness: 0.3,
    print_sequence: 'by_layer',
    spiral_vase: false,
    slicing_mode: 'regular',
    timelapse_type: 'traditional',
    reduce_infill_retraction: true,
    verbose_gcode: true,
    label_objects: true,
    exclude_objects: true,
    post_processing_scripts: '',
  });

  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;
  const latestFilamentSlotsRef = useRef(filamentSlots);
  latestFilamentSlotsRef.current = filamentSlots;
  const currentStabilityKey = stabilityInputKey(scene.activePlateId, scene.revision, config, filamentSlots);
  const activeStability = stabilityReports[scene.activePlateId];

  const getParam = (key: string) => config[key];

  const setParam = (key: string, val: any) => {
    if (viewMode === 'objects') {
      setSliceErrorToast('Per-object process overrides are unavailable: all printable objects currently share the Global process settings.');
      return;
    }
    setConfig((prev) => ({ ...prev, [key]: val }));
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load genuine bundled catalogues. Loading never applies defaults over user settings.
  useEffect(() => {
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError(null);
    const readList = async (path: string, key: string) => {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error(`${key} catalogue failed (HTTP ${response.status}).`);
      const body = await response.json();
      if (!Array.isArray(body[key]) || body[key].length === 0) throw new Error(`No bundled ${key} presets are available.`);
      return body[key];
    };
    const loadMachines = async () => {
      const list: string[] = await readList('/api/slicer/brands', 'brands');
      if (controller.signal.aborted) return;
      setBrands(list);
      let next = 0;
      const machines: CatalogPrinter[] = [];
      const failures: string[] = [];
      // Bound requests so machine inheritance resolution does not flood the server.
      await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
        while (next < list.length && !controller.signal.aborted) {
          const brand = list[next++];
          try {
            const response = await fetch(`/api/slicer/printers/${encodeURIComponent(brand)}`, { signal: controller.signal });
            if (!response.ok) throw new Error(brand);
            const body = await response.json();
            if (!Array.isArray(body.printers)) throw new Error(brand);
            for (const printer of body.printers) {
              if (!printer.id || !printer.name) throw new Error(brand);
              printerPresetPatch(printer);
              machines.push({ ...printer, brand });
            }
          } catch (error) {
            if (!controller.signal.aborted) failures.push(brand);
          }
        }
      }));
      if (controller.signal.aborted) return;
      setPrinters(machines.sort((a, b) => String(a.brand).localeCompare(String(b.brand)) || a.name.localeCompare(b.name)));
      if (failures.length) throw new Error(`Could not load printer presets for ${failures.join(', ')}.`);
      if (!machines.length) throw new Error('No bundled printer presets are available.');
    };
    void Promise.allSettled([
      loadMachines(),
      readList('/api/slicer/filaments', 'filaments').then((list) => { if (!controller.signal.aborted) setFilaments(list); }),
      readList('/api/slicer/processes', 'processes').then((list) => { if (!controller.signal.aborted) setCatalogProcesses(list); }),
    ]).then((results) => {
      if (controller.signal.aborted) return;
      const messages = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason instanceof Error ? result.reason.message : 'Unable to load bundled presets.');
      setCatalogError(messages.length ? messages.join(' ') : null);
      setCatalogLoading(false);
    });
    return () => controller.abort();
  }, [catalogRefresh]);

  // Sync wizard/app printer profile into slicer workspace state
  useEffect(() => {
    if (!printerProfile) return;
    if (printerProfile.brand) {
      setSelectedBrand(printerProfile.brand);
    }
    setConfig((prev) => ({
      ...prev,
      ...(printerProfile.model ? { printer_name: printerProfile.model } : {}),
      ...(printerProfile.bed_x && printerProfile.bed_x > 0 ? { bed_x: printerProfile.bed_x } : {}),
      ...(printerProfile.bed_y && printerProfile.bed_y > 0 ? { bed_y: printerProfile.bed_y } : {}),
      ...(printerProfile.bed_z && printerProfile.bed_z > 0 ? { bed_z: printerProfile.bed_z } : {}),
      ...(printerProfile.nozzle_diameter && printerProfile.nozzle_diameter > 0
        ? { nozzle_diameter: printerProfile.nozzle_diameter }
        : {}),
    }));
  }, [printerProfile]);

  const printerKey = (printer: CatalogPrinter) => `${printer.brand}:${printer.id}`;
  const configuredPrinter = useMemo(() => printers.find((printer) =>
    presetMatchesConfig(printerPresetPatch(printer), config)), [printers, config]);
  const selectedPrinterId = configuredPrinter ? printerKey(configuredPrinter) : '';
  const printerOptions = useMemo(() => brands.map((brand) => (
    <optgroup key={brand} label={brand}>
      {printers.filter((printer) => printer.brand === brand).map((printer) => (
        <option key={`${brand}:${printer.id}`} value={`${brand}:${printer.id}`} data-preset-id={printer.id}>{printer.name}</option>
      ))}
    </optgroup>
  )), [brands, printers]);
  const selectedFilament = filaments.find((preset) => preset.id === selectedFilamentId);
  const displayedFilamentId = selectedFilament && presetMatchesConfig(filamentPresetPatch(selectedFilament), config)
    ? selectedFilamentId : '';
  const selectedProcess = processes.find((preset) => preset.id === selectedProcessId);
  const displayedProcessId = selectedProcess && presetMatchesConfig(processPresetPatch(selectedProcess), config)
    ? selectedProcessId : '';

  // Update printer geometry & brand when selecting printer
  const handlePrinterSelect = (pid: string) => {
    const p = printers.find((printer) => printerKey(printer) === pid);
    if (p) {
      setSelectedBrand(p.brand || 'Custom');
      setConfig((prev) => ({ ...prev, ...printerPresetPatch(p) }));
    }
  };

  // Apply filament preset values into config (and update Slot 1 while preserving extra slots)
  const handleFilamentSelect = (fid: string) => {
    setSelectedFilamentId(fid);
    const fil = filaments.find((f) => f.id === fid);
    if (fil) {
      setConfig((prev) => ({ ...prev, ...filamentPresetPatch(fil) }));
      setFilamentSlots((prev) =>
        prev.map((s, idx) =>
          idx === 0
            ? {
                ...s,
                color: config.filament_color || s.color || '#009688',
                type: fil.type,
                name: fil.name,
              }
            : s
        )
      );
    }
  };

  const handleAddFilamentSlot = () => {
    const defaultColors = ['#009688', '#f59e0b', '#3b82f6', '#ef4444'];
    setFilamentSlots((prev) => {
      if (prev.length >= 4) return prev;
      const nextId = prev.length + 1;
      const fallbackPreset = filaments[0] || { type: 'PLA', name: 'Generic PLA' };
      return [
        ...prev,
        {
          id: nextId,
          color: defaultColors[(nextId - 1) % defaultColors.length],
          type: fallbackPreset.type,
          name: fallbackPreset.name,
        },
      ];
    });
  };

  const handleRemoveFilamentSlot = () => {
    setFilamentSlots((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.slice(0, -1);
      return next;
    });
  };

  const handleSlotColorChange = (slotId: number, color: string) => {
    setFilamentSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, color } : s)));
    if (slotId === 1) {
      setConfig((prev) => ({ ...prev, filament_color: color }));
    }
  };

  const handleSlotPresetChange = (slotId: number, fid: string) => {
    if (slotId === 1) {
      handleFilamentSelect(fid);
      return;
    }
    const fil = filaments.find((f) => f.id === fid);
    if (fil) {
      setFilamentSlots((prev) =>
        prev.map((s) => (s.id === slotId ? { ...s, type: fil.type, name: fil.name } : s))
      );
    }
  };

  // Apply process preset layer heights into config
  const handleProcessSelect = (procId: string) => {
    setSelectedProcessId(procId);
    const pr = processes.find((p) => p.id === procId);
    if (pr) {
      setConfig((prev) => ({ ...prev, ...processPresetPatch(pr) }));
    }
  };

  // Trigger Slicing via sliceRequest prop
  useEffect(() => {
    if (sliceRequest && sliceRequest > 0) {
      handleSlice();
    }
  }, [sliceRequest]);

  // Close modals on Esc key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPrinterModalOpen(false);
        setIsFilamentModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSaveProcessPreset = () => {
    const newId = `process_${Date.now()}`;
    const newName = `Custom ${config.layer_height}mm Preset (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
    const newPreset = {
      id: newId,
      name: newName,
      layer_height: config.layer_height,
      initial_layer: config.initial_layer_height,
      custom: true,
      config: processConfigSnapshot(config),
    };
    setCustomProcesses((prev) => [...prev, newPreset]);
    setSelectedProcessId(newId);
    setPresetSavedToast(true);
    setTimeout(() => setPresetSavedToast(false), 2000);
  };

  const slicingRef = useRef(false);
  const uploadPlateFiles = async (scope: 'plate' | 'all') => {
    const plates = canvasRef.current?.exportPlates(scope) || [];
    if (!plates.length) throw new Error('Import a printable model on this plate before slicing.');
    const uploaded: Array<{ id: number; name: string; filename: string; settings: PlateSliceSettings; object_manifest?: ObjectManifestEntry[] }> = [];
    for (const plate of plates) {
      const body = new FormData();
      body.append('file', plate.file);
      const response = await fetch('/api/files/upload', { method: 'POST', body });
      const result = await response.json();
      if (!response.ok || !result.filename) throw new Error(result.detail || `Failed to upload ${plate.name}`);
      uploaded.push({ id: plate.id, name: plate.name, filename: result.filename, settings: plate.settings, object_manifest: plate.object_manifest });
    }
    return uploaded;
  };

  const sliceConfig = (plateSettings?: PlateSliceSettings) => ({
    ...config,
    ...plateSettings,
    filament_slots: filamentSlots,
    // Vertices have already been transformed and converted to printer Z-up coordinates.
    preserve_placement: true,
  });

  const handleCheckStability = async () => {
    if (slicingRef.current || isCheckingStability) return;
    const generation = ++stabilityCheckGenerationRef.current;
    setIsCheckingStability(true);
    let plateId = scene.activePlateId;
    let checkedKey = stabilityInputKey(plateId, lastRevisionRef.current, latestConfigRef.current, latestFilamentSlotsRef.current);
    try {
      let plates;
      try {
        canvasRef.current?.setInteractionLocked(true);
        plates = canvasRef.current?.exportPlates('plate') || [];
      } finally {
        canvasRef.current?.setInteractionLocked(false);
      }
      const plate = plates[0];
      if (!plate) throw new Error('Import a printable model on this plate before checking stability.');
      plateId = plate.id;
      const revision = lastRevisionRef.current;
      checkedKey = stabilityInputKey(plateId, revision, latestConfigRef.current, latestFilamentSlotsRef.current);
      const effectiveConfig = sliceConfig(plate.settings);
      const body = new FormData(); body.append('file', plate.file);
      const uploaded = await fetch('/api/files/upload', {method: 'POST', body});
      const asset = await uploaded.json();
      if (!uploaded.ok || !asset.filename) throw new Error(asset.detail || 'Unable to upload plate for stability analysis.');
      if (generation !== stabilityCheckGenerationRef.current) return;
      const response = await fetch('/api/slicer/stability', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({filename: asset.filename, config: effectiveConfig, plate_id: plateId,
          scene_revision: revision, object_manifest: plate.object_manifest || []})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || 'Print stability analysis failed.');
      if (generation !== stabilityCheckGenerationRef.current) return;
      setStabilityReports(previous => ({...previous, [plateId]: {
        report: normalizeFindingReport(result, {plateId, sceneRevision: revision}), checkedKey}}));
    } catch (error) {
      if (generation !== stabilityCheckGenerationRef.current) return;
      const report = {...normalizeFindingReport(null), status: 'error' as const, plate_id: plateId,
        reasons: [error instanceof Error ? error.message : 'Print stability analysis is unavailable.']};
      setStabilityReports(previous => ({...previous, [plateId]: {report, checkedKey}}));
    } finally {
      if (generation === stabilityCheckGenerationRef.current) setIsCheckingStability(false);
    }
  };

  // Slice the geometry currently visible on the plate, including cuts/mirrors/transforms.
  const handleSlice = async () => {
    if (slicingRef.current) return;
    slicingRef.current = true;
    // A slice produces newer geometry + actual deposition evidence. A pending
    // geometry-only check must never replace that result when it returns later.
    stabilityCheckGenerationRef.current++;
    setIsCheckingStability(false);
    setIsSlicing(true);
    if (editingSurfaceRef.current) editingSurfaceRef.current.inert = true;
    setSliceErrorToast(null);
    try {
      // Freeze the live scene before exporting, including a gesture already in progress.
      canvasRef.current?.setInteractionLocked(true);
      onSlicingStateChange?.(true, null);
      const requestedRevision = lastRevisionRef.current;
      const requestedConfig = latestConfigRef.current;
      const requestedFilamentSlots = latestFilamentSlotsRef.current;
      const assertInputsCurrent = () => {
        if (lastRevisionRef.current !== requestedRevision || latestConfigRef.current !== requestedConfig ||
            latestFilamentSlotsRef.current !== requestedFilamentSlots) {
          throw new Error('Models or print settings changed during slicing. Slice again to update the preview.');
        }
      };
      const plates = await uploadPlateFiles(sliceScope);
      assertInputsCurrent();
      const results: any[] = [];
      for (const plate of plates) {
        const response = await fetch('/api/slicer/advanced_slice', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filenames: [plate.filename], config: sliceConfig(plate.settings),
            plate_id: plate.id, scene_revision: requestedRevision, object_manifest: plate.object_manifest || [] }),
        });
        const result = await response.json();
        assertInputsCurrent();
        if (!response.ok || !result.success) throw new Error(result.detail || result.error || `Unable to slice ${plate.name}`);
        results.push({ ...result, plate_id: plate.id, plate_name: plate.name, printer_brand: selectedBrand });
        if (result.stability) setStabilityReports(previous => ({...previous, [plate.id]: {
          report: normalizeFindingReport(result.stability, {plateId: plate.id, sceneRevision: requestedRevision}),
          checkedKey: stabilityInputKey(plate.id, requestedRevision, requestedConfig, requestedFilamentSlots),
        }}));
      }
      const active = results.find((result) => result.plate_id === scene.activePlateId) || results[0];
      onSliceSuccess({ ...active, plate_results: results });
      onNavigateToPreview();
    } catch (error: any) {
      setSliceErrorToast(error?.message || 'Slicing failed');
      onSlicingStateChange?.(false, error?.message || 'Slicing failed');
    } finally {
      canvasRef.current?.setInteractionLocked(false);
      if (editingSurfaceRef.current) editingSurfaceRef.current.inert = false;
      setIsSlicing(false);
      slicingRef.current = false;
      onSlicingStateChange?.(false, null);
    }
  };

  const importFiles = useCallback(async (files: File[]) => {
    if (slicingRef.current) return;
    if (!files.length) return;
    try {
      await canvasRef.current?.importFiles(files);
      setSliceErrorToast(null);
    } catch (error: any) { setSliceErrorToast(error.message || 'Unable to import models'); }
  }, []);

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    void importFiles(files);
  };

  const handleDeleteModel = useCallback(() => { canvasRef.current?.deleteSelected(); }, []);
  const handleSelectHandy = useCallback(async (name: string) => {
    try {
      const response = await fetch(`/api/files/stl/${encodeURIComponent(name)}`);
      if (!response.ok) throw new Error(`Model not found: ${name}`);
      await importFiles([new File([await response.arrayBuffer()], name)]);
    } catch (error: any) { setSliceErrorToast(error.message); }
  }, [importFiles]);
  const handleImportFileClick = useCallback(() => { fileInputRef.current?.click(); }, []);

  // Navbar and external file drops share the same batch import path.
  useEffect(() => {
    const onImport = (event: Event) => {
      const files = (event as CustomEvent<{ files: File[] }>).detail?.files;
      if (files?.length) void importFiles(files);
    };
    window.addEventListener('smartprint:import-files', onImport);
    return () => window.removeEventListener('smartprint:import-files', onImport);
  }, [importFiles]);

  const exportProject = async (sliced = false) => {
    const plates = await uploadPlateFiles('plate');
    const response = await fetch('/api/slicer/export_3mf', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filenames: plates.map((plate) => plate.filename), config: sliceConfig(plates[0]?.settings), sliced }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.detail || result.error || 'Project export failed');
    if (sliced && result.sliced !== true) throw new Error('The slicing engine did not include toolpaths in this project. Slice the plate and retry the sliced 3MF export.');
    return result;
  };
  const saveProjectRef = useRef<(sliced?: boolean) => Promise<void>>(async () => {});
  saveProjectRef.current = async (sliced = false) => {
    if (slicingRef.current) return;
    try {
      const result = await exportProject(sliced);
      const anchor = document.createElement('a');
      anchor.href = result.download_url || `/api/files/download/${encodeURIComponent(result.filename)}`;
      anchor.download = result.filename;
      anchor.click();
    } catch (error: any) { setSliceErrorToast(error.message || 'Project export failed'); }
  };
  useEffect(() => {
    const onSave = () => { void saveProjectRef.current(); };
    const onSlicedSave = () => { void saveProjectRef.current(true); };
    const onLoad = (event: Event) => {
      const detail = (event as CustomEvent<{ name: string }>).detail;
      if (detail?.name) void handleSelectHandy(detail.name);
    };
    window.addEventListener('smartprint:save-project', onSave);
    window.addEventListener('smartprint:export-sliced-project', onSlicedSave);
    window.addEventListener('smartprint:load-model', onLoad);
    return () => {
      window.removeEventListener('smartprint:save-project', onSave);
      window.removeEventListener('smartprint:export-sliced-project', onSlicedSave);
      window.removeEventListener('smartprint:load-model', onLoad);
    };
  }, [handleSelectHandy]);

  const sliceInputFingerprintRef = useRef<string | null>(null);
  useEffect(() => {
    const canonical = (value: any): any => Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
        : value;
    const fingerprint = JSON.stringify(canonical({ config, filamentSlots }));
    const previous = sliceInputFingerprintRef.current;
    sliceInputFingerprintRef.current = fingerprint;
    if (previous !== null && previous !== fingerprint) sceneRevisionCallbackRef.current?.();
  }, [config, filamentSlots]);

  const bedDimensions = useMemo(
    () => ({ x: config.bed_x, y: config.bed_y, z: config.bed_z }),
    [config.bed_x, config.bed_y, config.bed_z]
  );

  const activePrinterName = config.printer_name;
  const activeScenePlate = scene.plates.find((plate) => plate.id === scene.activePlateId);
  const selectedSceneObject = scene.objects.find((object) => object.selected && object.plateId === scene.activePlateId);

  return (
    <div aria-busy={isSlicing} className="flex h-[calc(100vh-68px)] w-full bg-fc-canvas text-fc-textPrimary overflow-hidden font-sans select-none relative">
      <div ref={editingSurfaceRef} className="contents">
      <input
        type="file"
        ref={fileInputRef}
        accept=".stl,.3mf,.obj"
        multiple
        onChange={handleFilePicked}
        className="hidden"
      />

      {/* =========================================================================
          LEFT SIDEBAR: Hybrid Fluent-Carbon OrcaSlicer Sidebar (width: 355px)
      ========================================================================= */}
      <aside
        className={`${
          isSidebarCollapsed ? 'w-0 border-none' : 'w-[355px]'
        } flex-shrink-0 bg-fc-canvas border-r border-fc-borderSubtle flex flex-col justify-between shadow-sm z-10 transition-all duration-200 overflow-hidden relative`}
      >
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-2.5 space-y-2.5 text-xs text-fc-textPrimary">
          {catalogLoading && <p role="status" data-testid="preset-catalog-loading" className="text-[11px] text-fc-textMuted px-1">Loading bundled Orca presets…</p>}
          {catalogError && <div role="alert" data-testid="preset-catalog-error" className="rounded-fc-input border border-fc-danger/40 bg-fc-danger/10 p-2 text-[11px] text-fc-danger space-y-1">
            <p>{catalogError} Your current configuration is preserved.</p>
            <button type="button" onClick={() => setCatalogRefresh((value) => value + 1)} disabled={catalogLoading} className="underline disabled:opacity-50">Retry preset loading</button>
          </div>}
          {!!scene.boundsIssues?.length && (
            <div role="alert" data-testid="build-volume-warning" className="rounded-fc-input border border-fc-danger/40 bg-fc-danger/10 p-2 text-[11px] text-fc-danger space-y-1">
              <p className="font-semibold">Check model placement before slicing</p>
              {scene.boundsIssues.slice(0, 3).map((issue) => {
                const object = scene.objects.find((candidate) => candidate.id === issue.id);
                const plate = scene.plates.find((candidate) => candidate.id === object?.plateId);
                return <p key={issue.id} className="break-words"><span className="font-semibold">{plate?.name}: {issue.name}.</span> {issue.reason}</p>;
              })}
              {scene.boundsIssues.length > 3 && <p>{scene.boundsIssues.length - 3} more objects need attention.</p>}
            </div>
          )}
          <PrintWarningsPanel report={activeStability?.report || null}
            status={stabilityDisplayStatus(activeStability?.report || null, activeStability?.checkedKey, currentStabilityKey)}
            busy={isCheckingStability} disabled={isSlicing || !scene.objects.some(object => object.plateId === scene.activePlateId && object.printable)}
            onCheck={handleCheckStability} onLocate={location => canvasRef.current?.locateFinding(location)} />
          {/* ---------------------------------------------------------------------
              1. PRINTER SECTION
          --------------------------------------------------------------------- */}
          <div
            data-tour="slicer-printer"
            className="bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-2 space-y-1.5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-bold text-xs text-fc-textPrimary">
                <Printer className="w-4 h-4 text-fc-accentBright" />
                <span>Printer</span>
              </div>
              <button
                onClick={() => setIsPrinterModalOpen(true)}
                title="Preset Settings"
                className="p-1 hover:bg-fc-layer2 rounded-fc-btn text-fc-textSecondary hover:text-fc-accentBright transition-colors"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Row 1: Printer Dropdown + Edit Preset + Wi-Fi Button */}
            <div className="flex items-center gap-1">
              <select
                aria-label="Printer preset"
                value={selectedPrinterId}
                onChange={(e) => handlePrinterSelect(e.target.value)}
                className="flex-1 h-[26px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs font-semibold text-fc-textPrimary focus:outline-none focus:border-fc-accent truncate"
              >
                <option value="">Custom configured: {config.printer_name}</option>
                {printerOptions}
              </select>
              <button
                onClick={() => setIsPrinterModalOpen(true)}
                title="Edit preset"
                className="h-[26px] px-2 bg-fc-layer2 border border-fc-borderStrong hover:border-fc-accent rounded-fc-btn text-fc-textSecondary hover:text-fc-textPrimary transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={onNavigateToDevice}
                title="Device Connection (Marlin Wi-Fi / Serial)"
                className="h-[26px] px-2 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn transition-colors flex items-center justify-center"
              >
                <Wifi className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Row 2: Bed Type */}
            <div className="flex items-center justify-between text-xs pt-0.5">
              <span className="text-fc-textSecondary font-medium">Bed type:</span>
              <select
                value={bedType}
                onChange={(e) => {
                  setBedType(e.target.value);
                  setConfig((prev) => ({ ...prev, bed_type: e.target.value }));
                }}
                className="w-[200px] h-[24px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
              >
                <option value="Smooth High Temp Plate">Smooth High Temp Plate</option>
                <option value="Textured PEI Plate">Textured PEI Plate</option>
                <option value="Cool Plate">Cool Plate</option>
                <option value="Engineering Plate">Engineering Plate</option>
              </select>
            </div>
          </div>

          {/* ---------------------------------------------------------------------
              2. FILAMENT SECTION
          --------------------------------------------------------------------- */}
          <div
            data-tour="slicer-filament"
            className="bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-2 space-y-1.5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-bold text-xs text-fc-textPrimary">
                <Flame className="w-4 h-4 text-fc-accentBright" />
                <span>Filament</span>
              </div>
              <div className="flex items-center space-x-1">
                <button
                  type="button"
                  onClick={handleAddFilamentSlot}
                  disabled
                  title="Multiple filament assignments are not exported; this Marlin prototype uses one filament."
                  className="w-5 h-5 flex items-center justify-center rounded-fc-btn bg-fc-layer2 border border-fc-borderStrong hover:border-fc-accent text-xs font-bold text-fc-textSecondary hover:text-fc-textPrimary disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={handleRemoveFilamentSlot}
                  disabled={filamentSlots.length <= 1}
                  title="Remove last filament slot"
                  className="w-5 h-5 flex items-center justify-center rounded-fc-btn bg-fc-layer2 border border-fc-borderStrong hover:border-fc-accent text-xs font-bold text-fc-textSecondary hover:text-fc-textPrimary disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  -
                </button>
                <button
                  onClick={() => setIsFilamentModalOpen(true)}
                  title="Filament Settings"
                  className="p-1 hover:bg-fc-layer2 rounded-fc-btn text-fc-textSecondary hover:text-fc-accentBright transition-colors"
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Filament Slot Rows */}
            <div className="space-y-1">
              {filamentSlots.map((slot) => {
                const slotColor = slot.id === 1 ? config.filament_color || slot.color || '#009688' : slot.color || '#009688';
                const matchedPreset =
                  slot.id === 1
                    ? displayedFilamentId
                    : filaments.find((f) => f.name === slot.name)?.id || '';
                return (
                  <div key={slot.id} className="flex items-center gap-1.5">
                    {/* Editable Slot Color Badge + Native Color Picker */}
                    <label
                      className="relative w-5 h-5 rounded-xs text-white font-bold text-xs flex items-center justify-center shadow-xs cursor-pointer flex-shrink-0 border border-white/20"
                      style={{ backgroundColor: slotColor }}
                      title={`Slot ${slot.id} color (${slotColor})`}
                    >
                      <span className="drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]">{slot.id}</span>
                      <input
                        type="color"
                        value={slotColor}
                        onChange={(e) => handleSlotColorChange(slot.id, e.target.value)}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                    </label>
                    <select
                      aria-label={`Filament preset ${slot.id}`}
                      value={matchedPreset}
                      onChange={(e) => handleSlotPresetChange(slot.id, e.target.value)}
                      className="flex-1 h-[26px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs font-medium text-fc-textPrimary focus:outline-none focus:border-fc-accent truncate"
                    >
                      <option value="">Custom {slot.id === 1 ? config.filament_type : slot.type} settings</option>
                      {filaments.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => setIsFilamentModalOpen(true)}
                      title="Edit filament"
                      className="h-[26px] px-2 bg-fc-layer2 border border-fc-borderStrong hover:border-fc-accent rounded-fc-btn text-fc-textSecondary hover:text-fc-textPrimary transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* ---------------------------------------------------------------------
              3. PROCESS SECTION
          --------------------------------------------------------------------- */}
          <div
            data-tour="slicer-process"
            className="bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-2 space-y-2"
          >
            {/* Header: Process title + Global/Objects Toggle + Advanced Switch */}
            <div className="flex items-center justify-between border-b border-fc-borderSubtle pb-2">
              <div className="flex items-center gap-1.5 font-bold text-xs text-fc-textPrimary">
                <Layers className="w-4 h-4 text-fc-accentBright" />
                <span>Process</span>
              </div>

              {/* [Global | Objects] Segmented Toggle */}
              <div className="flex items-center bg-fc-input border border-fc-borderSubtle rounded-fc-btn p-0.5 text-[11px] font-semibold">
                <button
                  onClick={() => setViewMode('global')}
                  className={`px-2 py-0.5 rounded-fc-btn transition-all ${
                    viewMode === 'global' ? 'bg-fc-accent text-fc-accentFg shadow-xs' : 'text-fc-textSecondary hover:text-fc-textPrimary'
                  }`}
                >
                  Global
                </button>
                <button
                  onClick={() => setViewMode('objects')}
                  className={`px-2 py-0.5 rounded-fc-btn transition-all ${
                    viewMode === 'objects' ? 'bg-fc-accent text-fc-accentFg shadow-xs' : 'text-fc-textSecondary hover:text-fc-textPrimary'
                  }`}
                >
                  Objects
                </button>
              </div>

              {/* Advanced Toggle Switch */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-fc-textSecondary">Advanced</span>
                <button
                  onClick={() => setIsAdvanced(!isAdvanced)}
                  className={`w-8 h-4 rounded-full p-0.5 transition-colors ${
                    isAdvanced ? 'bg-fc-accent' : 'bg-fc-layer3'
                  }`}
                >
                  <div
                    className={`w-3 h-3 rounded-full bg-white transition-transform ${
                      isAdvanced ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Objects Mode: Search Plate & Object Tree vs Global Mode: Preset Dropdown */}
            {viewMode === 'objects' ? (
              <div className="space-y-1.5 pt-0.5">
                {/* Search plate and objects */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-fc-textMuted absolute left-2 top-1.5 pointer-events-none" />
                  <input
                    type="text"
                    value={objectSearchQuery}
                    onChange={(e) => setObjectSearchQuery(e.target.value)}
                    placeholder="Filter objects & parameters..."
                    className="w-full h-[26px] bg-fc-input border border-fc-borderStrong rounded-fc-input pl-7 pr-2 text-xs text-fc-textPrimary placeholder:text-fc-textMuted focus:outline-none focus:border-fc-accent"
                  />
                </div>

                {/* Collapsible Plate & Object Tree */}
                <div className="bg-fc-input border border-fc-borderSubtle rounded-fc-input p-1 text-xs">
                  <div className="font-semibold text-fc-textPrimary flex items-center gap-1.5 py-0.5 px-1 select-none">
                    <span className="text-[10px]">▾</span>
                    <span>{activeScenePlate?.name || `Plate ${scene.activePlateId}`}</span>
                    <span className="ml-auto text-[10px] text-fc-textMuted">{activeScenePlate?.objectCount || 0} objects{activeScenePlate?.locked ? ' · Locked' : ''}</span>
                  </div>
                  {scene.objects.filter((object) => object.plateId === scene.activePlateId &&
                    object.name.toLowerCase().includes(objectSearchQuery.trim().toLowerCase())).map((object) => (
                    <div key={object.id} className={`ml-3 pl-2 flex items-center justify-between gap-1.5 py-1 px-2 rounded-fc-btn border ${object.selected ? 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder' : 'text-fc-textSecondary border-transparent'}`}>
                      <button type="button" onClick={() => canvasRef.current?.selectObject(object.id)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left" title={`Select ${object.name}`}>
                        <Box className="w-3.5 h-3.5 shrink-0" />
                        <span className={`truncate ${!object.printable ? 'line-through opacity-60' : ''}`}>{object.name}</span>
                      </button>
                      <input type="checkbox" checked={object.printable}
                        disabled={activeScenePlate?.locked}
                        onChange={(e) => canvasRef.current?.setObjectPrintable(object.id, e.target.checked)}
                        title={`Printable: ${object.name}`} className="accent-[var(--fc-accent)] w-3.5 h-3.5 rounded cursor-pointer" />
                    </div>
                  ))}
                  {!scene.objects.some((object) => object.plateId === scene.activePlateId) && (
                    <div className="ml-3 pl-2 py-1.5 text-[11px] text-fc-textMuted italic">No objects — import a model</div>
                  )}
                </div>

                {scene.plates.length > 1 && (
                  <label className="flex items-center gap-2 px-1 text-[11px] text-fc-textSecondary">
                    <span className="shrink-0">Move selected object</span>
                    <select
                      aria-label="Move selected object to plate"
                      value=""
                      disabled={!selectedSceneObject || activeScenePlate?.locked || !scene.plates.some((plate) => plate.id !== scene.activePlateId && !plate.locked)}
                      onChange={(event) => {
                        const plateId = Number(event.target.value);
                        if (plateId) canvasRef.current?.moveSelectedToPlate(plateId);
                      }}
                      className="min-w-0 flex-1 h-[26px] bg-fc-input border border-fc-borderSubtle rounded-fc-input px-1 text-[11px] text-fc-textPrimary disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="">Choose plate…</option>
                      {scene.plates.filter((plate) => plate.id !== scene.activePlateId).map((plate) => (
                        <option key={plate.id} value={plate.id} disabled={plate.locked}>{plate.name}{plate.locked ? ' (Locked)' : ''}</option>
                      ))}
                    </select>
                  </label>
                )}

                <button type="button" disabled
                  title="Per-object process overrides are not exported. All printable objects use Global process settings."
                  className="w-full text-left px-2 py-1 text-[11px] text-fc-textMuted opacity-60 cursor-not-allowed rounded-fc-btn">
                  Per-object settings unavailable — use Global
                </button>

              </div>
            ) : (
              /* Global Mode: Process Preset Dropdown Row + Save + Search */
              <div className="flex items-center gap-1">
                <select
                  aria-label="Process preset"
                  value={displayedProcessId}
                  onChange={(e) => handleProcessSelect(e.target.value)}
                  className="flex-1 h-[26px] bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs font-semibold text-fc-textPrimary focus:outline-none focus:border-fc-accent truncate"
                >
                  <option value="">Custom process ({config.layer_height}mm)</option>
                  <optgroup label="Bundled Orca processes">
                  {catalogProcesses.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                  </optgroup>
                  {customProcesses.length > 0 && <optgroup label="Custom presets (this session)">
                    {customProcesses.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                  </optgroup>}
                </select>
                <button
                  onClick={handleSaveProcessPreset}
                  title="Save preset"
                  className="h-[26px] px-2 bg-fc-layer2 border border-fc-borderStrong hover:border-fc-accent rounded-fc-btn text-fc-textSecondary hover:text-fc-textPrimary transition-colors cursor-pointer relative"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  {presetSavedToast && (
                    <span className="absolute -bottom-5 left-0 bg-fc-accent text-fc-accentFg text-[9px] px-1 py-0.2 rounded shadow">
                      Saved!
                    </span>
                  )}
                </button>
                <button
                  onClick={() => {
                    const next = !isSearchVisible;
                    setIsSearchVisible(next);
                    if (!next) setSearchQuery('');
                  }}
                  title="Filter slicing parameters"
                  className={`h-[26px] px-2 border rounded-fc-btn transition-colors ${
                    isSearchVisible
                      ? 'bg-fc-accent text-fc-accentFg border-fc-accent'
                      : 'bg-fc-layer2 border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary hover:border-fc-accent'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Inline Search Bar */}
            {viewMode === 'global' && isSearchVisible && (
              <div className="pt-1">
                <input
                  type="text"
                  placeholder="Filter settings (e.g. seam, arachne, gyro)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full h-[24px] bg-fc-input border border-fc-accent rounded-fc-input px-2 text-xs text-fc-textPrimary placeholder:text-fc-textMuted focus:outline-none"
                  autoFocus
                />
              </div>
            )}

            {/* -----------------------------------------------------------------
                Process Category Underline Tab Bar (Frequent | Quality | Strength | Speed | Support | Multimaterial | Others)
            ----------------------------------------------------------------- */}
            <div className="flex items-center justify-between border-b border-fc-borderSubtle pt-1 text-[10.5px] font-semibold">
              {[
                { id: 'frequent', label: 'Frequent' },
                { id: 'quality', label: 'Quality' },
                { id: 'strength', label: 'Strength' },
                { id: 'speed', label: 'Speed' },
                { id: 'support', label: 'Support' },
                { id: 'multimaterial', label: 'Multimaterial' },
                { id: 'others', label: 'Others' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`pb-1 px-0.5 whitespace-nowrap transition-colors relative cursor-pointer ${
                    activeTab === tab.id
                      ? 'text-fc-accentBright font-semibold border-b-2 border-fc-accent'
                      : 'text-fc-textMuted hover:text-fc-textPrimary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* -----------------------------------------------------------------
                Category Parameter Groups (Frequent, Quality, Strength, Speed, Support, Others)
            ----------------------------------------------------------------- */}
            <ParamSearchContext.Provider value={viewMode === 'global' ? (isSearchVisible ? searchQuery : '') : objectSearchQuery}>
            <div className="max-h-[360px] overflow-y-auto pr-1">
              {/* TAB 0: FREQUENT */}
              {activeTab === 'frequent' && (
                <div>
                  <ParamGroup title="Frequent settings" icon="/orca-icons/param_layer_height.svg">
                    <ParamRow
                      label="Layer height"
                      unit="mm"
                      value={getParam('layer_height')}
                      onChange={(v) => setParam('layer_height', v)}
                    />
                    <ParamRow
                      label="Sparse infill density"
                      unit="%"
                      value={getParam('infill_density') ?? 15}
                      onChange={(v) => setParam('infill_density', v)}
                    />
                    <ParamRow
                      label="Wall loops"
                      value={getParam('wall_loops')}
                      onChange={(v) => setParam('wall_loops', v)}
                    />
                    <ParamRow
                      label="Enable support"
                      type="checkbox"
                      value={getParam('support_enabled')}
                      onChange={(v) => setParam('support_enabled', v)}
                    />
                    <ParamRow
                      label="First layer height"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('initial_layer_height')}
                      onChange={(v) => setParam('initial_layer_height', v)}
                    />
                    <ParamRow
                      label="Line width"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('line_width')}
                      onChange={(v) => setParam('line_width', v)}
                    />
                    <ParamRow
                      label="Seam position"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('seam_position')}
                      options={[
                        { value: 'aligned', label: 'Aligned' },
                        { value: 'nearest', label: 'Nearest' },
                        { value: 'back', label: 'Back' },
                        { value: 'random', label: 'Random' },
                      ]}
                      onChange={(v) => setParam('seam_position', v)}
                    />
                    <ParamRow
                      label="Wall generator"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_generator')}
                      options={[
                        { value: 'Arachne', label: 'Arachne' },
                        { value: 'Classic', label: 'Classic' },
                      ]}
                      onChange={(v) => setParam('wall_generator', v)}
                    />
                    <ParamRow
                      label="Ironing type"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_type')}
                      options={[
                        { value: 'no_ironing', label: 'No ironing' },
                        { value: 'top_surfaces', label: 'Top surfaces' },
                        { value: 'all_top_surfaces', label: 'All top surfaces' },
                      ]}
                      onChange={(v) => setParam('ironing_type', v)}
                    />
                    <ParamRow
                      label="Normal printing acceleration"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_normal')}
                      onChange={(v) => setParam('accel_normal', v)}
                    />
                    <ParamRow
                      label="Travel speed"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_travel')}
                      onChange={(v) => setParam('speed_travel', v)}
                    />
                    <ParamRow
                      label="Print sequence"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('print_sequence')}
                      options={[
                        { value: 'by_layer', label: 'By layer' },
                        { value: 'by_object', label: 'By object' },
                      ]}
                      onChange={(v) => setParam('print_sequence', v)}
                    />
                  </ParamGroup>
                </div>
              )}

              {/* TAB 1: QUALITY */}
              {activeTab === 'quality' && (
                <div>
                  <ParamGroup title="Layer height" icon="/orca-icons/param_layer_height.svg">
                    <ParamRow
                      label="Layer height"
                      unit="mm"
                      value={getParam('layer_height')}
                      onChange={(v) => setParam('layer_height', v)}
                    />
                    <ParamRow
                      label="First layer height"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('initial_layer_height')}
                      onChange={(v) => setParam('initial_layer_height', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Line width" icon="/orca-icons/param_wall_surface.svg">
                    <ParamRow
                      label="Default"
                      unit="mm"
                      value={getParam('line_width')}
                      onChange={(v) => setParam('line_width', v)}
                    />
                    <ParamRow
                      label="First layer"
                      unit="mm"
                      value={getParam('initial_layer_line_width')}
                      onChange={(v) => setParam('initial_layer_line_width', v)}
                    />
                    <ParamRow
                      label="Outer wall"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('outer_wall_line_width')}
                      onChange={(v) => setParam('outer_wall_line_width', v)}
                    />
                    <ParamRow
                      label="Inner wall"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('inner_wall_line_width')}
                      onChange={(v) => setParam('inner_wall_line_width', v)}
                    />
                    <ParamRow
                      label="Top surface"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('top_surface_line_width')}
                      onChange={(v) => setParam('top_surface_line_width', v)}
                    />
                    <ParamRow
                      label="Sparse infill"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('infill_line_width')}
                      onChange={(v) => setParam('infill_line_width', v)}
                    />
                    <ParamRow
                      label="Internal solid infill"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('internal_solid_infill_line_width')}
                      onChange={(v) => setParam('internal_solid_infill_line_width', v)}
                    />
                    <ParamRow
                      label="Support"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('support_line_width')}
                      onChange={(v) => setParam('support_line_width', v)}
                    />
                    <ParamRow
                      label="Bridge"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('bridge_line_width')}
                      onChange={(v) => setParam('bridge_line_width', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Seam" icon="/orca-icons/param_seam.svg">
                    <ParamRow
                      label="Seam position"
                      type="select"
                      value={getParam('seam_position')}
                      options={[
                        { value: 'aligned', label: 'Aligned' },
                        { value: 'nearest', label: 'Nearest' },
                        { value: 'back', label: 'Back' },
                        { value: 'random', label: 'Random' },
                      ]}
                      onChange={(v) => setParam('seam_position', v)}
                    />
                    <ParamRow
                      label="Seam gap"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('seam_gap')}
                      onChange={(v) => setParam('seam_gap', v)}
                    />
                    <ParamRow
                      label="Scarf joint seam"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('scarf_seam_enabled')}
                      onChange={(v) => setParam('scarf_seam_enabled', v)}
                    />
                    <ParamRow
                      label="Scarf angle threshold"
                      unit="°"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('scarf_seam_angle')}
                      onChange={(v) => setParam('scarf_seam_angle', v)}
                    />
                    <ParamRow
                      label="Scarf joint speed"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('scarf_seam_speed')}
                      onChange={(v) => setParam('scarf_seam_speed', v)}
                    />
                    <ParamRow
                      label="Scarf joint flow ratio"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('scarf_seam_flow')}
                      onChange={(v) => setParam('scarf_seam_flow', v)}
                    />
                    <ParamRow
                      label="Role-based wipe speed"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('role_based_wipe')}
                      onChange={(v) => setParam('role_based_wipe', v)}
                    />
                    <ParamRow
                      label="Wipe on loops"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wipe_on_loops')}
                      onChange={(v) => setParam('wipe_on_loops', v)}
                    />
                    <ParamRow
                      label="Staggered inner seams"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('staggered_inner_seams')}
                      onChange={(v) => setParam('staggered_inner_seams', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Precision">
                    <ParamRow
                      label="Slice gap closing radius"
                      unit="mm"
                      value={getParam('slice_gap_closing_radius')}
                      onChange={(v) => setParam('slice_gap_closing_radius', v)}
                    />
                    <ParamRow
                      label="Resolution"
                      unit="mm"
                      value={getParam('resolution')}
                      onChange={(v) => setParam('resolution', v)}
                    />
                    <ParamRow
                      label="Arc fitting (G2/G3)"
                      type="checkbox"
                      value={getParam('arc_fitting')}
                      onChange={(v) => setParam('arc_fitting', v)}
                    />
                    <ParamRow
                      label="X-Y hole compensation"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('xy_hole_compensation')}
                      onChange={(v) => setParam('xy_hole_compensation', v)}
                    />
                    <ParamRow
                      label="X-Y contour compensation"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('xy_contour_compensation')}
                      onChange={(v) => setParam('xy_contour_compensation', v)}
                    />
                    <ParamRow
                      label="Elephant foot compensation"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('elephant_foot_compensation')}
                      onChange={(v) => setParam('elephant_foot_compensation', v)}
                    />
                    <ParamRow
                      label="Precise wall"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('precise_wall')}
                      onChange={(v) => setParam('precise_wall', v)}
                    />
                    <ParamRow
                      label="Precise Z height"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('precise_z')}
                      onChange={(v) => setParam('precise_z', v)}
                    />
                    <ParamRow
                      label="Small area flow compensation"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('small_area_flow_compensation')}
                      onChange={(v) => setParam('small_area_flow_compensation', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Ironing">
                    <ParamRow
                      label="Ironing type"
                      type="select"
                      value={getParam('ironing_type')}
                      options={[
                        { value: 'no_ironing', label: 'No ironing' },
                        { value: 'top_surfaces', label: 'Top surfaces' },
                        { value: 'all_top_surfaces', label: 'All top surfaces' },
                      ]}
                      onChange={(v) => setParam('ironing_type', v)}
                    />
                    <ParamRow
                      label="Ironing pattern"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_pattern')}
                      options={[
                        { value: 'rectilinear', label: 'Rectilinear' },
                        { value: 'monotonic', label: 'Monotonic' },
                        { value: 'concentric', label: 'Concentric' },
                      ]}
                      onChange={(v) => setParam('ironing_pattern', v)}
                    />
                    <ParamRow
                      label="Ironing speed"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_speed')}
                      onChange={(v) => setParam('ironing_speed', v)}
                    />
                    <ParamRow
                      label="Ironing flow"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_flow')}
                      onChange={(v) => setParam('ironing_flow', v)}
                    />
                    <ParamRow
                      label="Ironing line spacing"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_spacing')}
                      onChange={(v) => setParam('ironing_spacing', v)}
                    />
                    <ParamRow
                      label="Ironing inset"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_inset')}
                      onChange={(v) => setParam('ironing_inset', v)}
                    />
                    <ParamRow
                      label="Ironing angle"
                      unit="°"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ironing_angle')}
                      onChange={(v) => setParam('ironing_angle', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Wall generator">
                    <ParamRow
                      label="Wall generator"
                      type="select"
                      value={getParam('wall_generator')}
                      options={[
                        { value: 'Arachne', label: 'Arachne' },
                        { value: 'Classic', label: 'Classic' },
                      ]}
                      onChange={(v) => setParam('wall_generator', v)}
                    />
                    <ParamRow
                      label="Wall transitioning threshold angle"
                      unit="°"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_transition_angle')}
                      onChange={(v) => setParam('wall_transition_angle', v)}
                    />
                    <ParamRow
                      label="Wall transitioning length"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_transition_length')}
                      onChange={(v) => setParam('wall_transition_length', v)}
                    />
                    <ParamRow
                      label="Min wall width"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_min_width')}
                      onChange={(v) => setParam('wall_min_width', v)}
                    />
                    <ParamRow
                      label="Min feature size"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_min_feature_size')}
                      onChange={(v) => setParam('wall_min_feature_size', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Walls and surfaces">
                    <ParamRow
                      label="Wall printing order"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('wall_infill_order')}
                      options={[
                        { value: 'inner_outer', label: 'Inner/Outer' },
                        { value: 'outer_inner', label: 'Outer/Inner' },
                        { value: 'inner_outer_inner', label: 'Inner/Outer/Inner' },
                      ]}
                      onChange={(v) => setParam('wall_infill_order', v)}
                    />
                    <ParamRow
                      label="Only one wall on top surfaces"
                      type="checkbox"
                      value={getParam('only_one_wall_top')}
                      onChange={(v) => setParam('only_one_wall_top', v)}
                    />
                    <ParamRow
                      label="Only one wall on first layer"
                      type="checkbox"
                      value={getParam('only_one_wall_first_layer')}
                      onChange={(v) => setParam('only_one_wall_first_layer', v)}
                    />
                    <ParamRow
                      label="Avoid crossing walls"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('avoid_crossing_walls')}
                      onChange={(v) => setParam('avoid_crossing_walls', v)}
                    />
                    <ParamRow
                      label="Max detour length"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('max_detour_length')}
                      onChange={(v) => setParam('max_detour_length', v)}
                    />
                    <ParamRow
                      label="Bridge flow ratio"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('bridge_flow')}
                      onChange={(v) => setParam('bridge_flow', v)}
                    />
                    <ParamRow
                      label="Detect overhang walls"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('detect_overhang_walls')}
                      onChange={(v) => setParam('detect_overhang_walls', v)}
                    />
                    <ParamRow
                      label="Make overhangs printable"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('make_overhangs_printable')}
                      onChange={(v) => setParam('make_overhangs_printable', v)}
                    />
                  </ParamGroup>
                </div>
              )}

              {/* TAB 2: STRENGTH */}
              {activeTab === 'strength' && (
                <div>
                  <ParamGroup title="Walls">
                    <ParamRow
                      label="Wall loops"
                      value={getParam('wall_loops')}
                      onChange={(v) => setParam('wall_loops', v)}
                    />
                    <ParamRow
                      label="Alternate extra wall"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('alternate_extra_wall')}
                      onChange={(v) => setParam('alternate_extra_wall', v)}
                    />
                    <ParamRow
                      label="Detect thin walls"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('detect_thin_walls')}
                      onChange={(v) => setParam('detect_thin_walls', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Top / bottom shells">
                    <ParamRow
                      label="Top surface pattern"
                      type="select"
                      value={getParam('top_surface_pattern')}
                      options={[
                        { value: 'monotonic', label: 'Monotonic' },
                        { value: 'monotonicline', label: 'Monotonic line' },
                        { value: 'rectilinear', label: 'Rectilinear' },
                        { value: 'concentric', label: 'Concentric' },
                        { value: 'hilbertcurve', label: 'Hilbert curve' },
                        { value: 'archimedeanchords', label: 'Archimedean chords' },
                        { value: 'octagramspiral', label: 'Octagram spiral' },
                      ]}
                      onChange={(v) => setParam('top_surface_pattern', v)}
                    />
                    <ParamRow
                      label="Top shell layers"
                      value={getParam('top_shell_layers')}
                      onChange={(v) => setParam('top_shell_layers', v)}
                    />
                    <ParamRow
                      label="Top shell thickness"
                      unit="mm"
                      value={getParam('top_shell_thickness')}
                      onChange={(v) => setParam('top_shell_thickness', v)}
                    />
                    <ParamRow
                      label="Bottom surface pattern"
                      type="select"
                      value={getParam('bottom_surface_pattern')}
                      options={[
                        { value: 'monotonic', label: 'Monotonic' },
                        { value: 'monotonicline', label: 'Monotonic line' },
                        { value: 'rectilinear', label: 'Rectilinear' },
                        { value: 'concentric', label: 'Concentric' },
                        { value: 'hilbertcurve', label: 'Hilbert curve' },
                        { value: 'archimedeanchords', label: 'Archimedean chords' },
                        { value: 'octagramspiral', label: 'Octagram spiral' },
                      ]}
                      onChange={(v) => setParam('bottom_surface_pattern', v)}
                    />
                    <ParamRow
                      label="Bottom shell layers"
                      value={getParam('bottom_shell_layers')}
                      onChange={(v) => setParam('bottom_shell_layers', v)}
                    />
                    <ParamRow
                      label="Bottom shell thickness"
                      unit="mm"
                      value={getParam('bottom_shell_thickness')}
                      onChange={(v) => setParam('bottom_shell_thickness', v)}
                    />
                    <ParamRow
                      label="Internal solid infill pattern"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('internal_solid_infill_pattern')}
                      options={[
                        { value: 'monotonic', label: 'Monotonic' },
                        { value: 'rectilinear', label: 'Rectilinear' },
                        { value: 'concentric', label: 'Concentric' },
                        { value: 'hilbertcurve', label: 'Hilbert curve' },
                        { value: 'archimedeanchords', label: 'Archimedean chords' },
                        { value: 'octagramspiral', label: 'Octagram spiral' },
                      ]}
                      onChange={(v) => setParam('internal_solid_infill_pattern', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Sparse infill">
                    <ParamRow
                      label="Sparse infill density"
                      unit="%"
                      value={getParam('infill_density')}
                      onChange={(v) => setParam('infill_density', v)}
                    />
                    <ParamRow
                      label="Sparse infill pattern"
                      type="select"
                      value={getParam('infill_pattern')}
                      options={[
                        { value: 'gyroid', label: 'Gyroid' },
                        { value: 'grid', label: 'Grid' },
                        { value: 'crosshatch', label: 'Cross Hatch' },
                        { value: '3dhoneycomb', label: '3D Honeycomb' },
                        { value: 'adaptivecubic', label: 'Adaptive Cubic' },
                        { value: 'lightning', label: 'Lightning' },
                        { value: 'rectilinear', label: 'Rectilinear' },
                        { value: 'alignedrectilinear', label: 'Aligned Rectilinear' },
                        { value: 'triangles', label: 'Triangles' },
                        { value: 'stars', label: 'Stars' },
                        { value: 'cubic', label: 'Cubic' },
                        { value: 'supportcubic', label: 'Support Cubic' },
                        { value: 'honeycomb', label: 'Honeycomb' },
                        { value: 'line', label: 'Line' },
                        { value: 'concentric', label: 'Concentric' },
                        { value: 'hilbertcurve', label: 'Hilbert Curve' },
                        { value: 'archimedeanchords', label: 'Archimedean Chords' },
                        { value: 'octagramspiral', label: 'Octagram Spiral' },
                      ]}
                      onChange={(v) => setParam('infill_pattern', v)}
                    />
                    <ParamRow
                      label="Infill/wall overlap"
                      unit="%"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('infill_wall_overlap')}
                      onChange={(v) => setParam('infill_wall_overlap', v)}
                    />
                    <ParamRow
                      label="Infill direction"
                      unit="°"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('infill_direction')}
                      onChange={(v) => setParam('infill_direction', v)}
                    />
                    <ParamRow
                      label="Minimum sparse infill area"
                      unit="mm²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('sparse_infill_min_area')}
                      onChange={(v) => setParam('sparse_infill_min_area', v)}
                    />
                    <ParamRow
                      label="Infill combination"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('infill_combination')}
                      onChange={(v) => setParam('infill_combination', v)}
                    />
                    <ParamRow
                      label="Ensure vertical shell thickness"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('ensure_vertical_shell_thickness')}
                      onChange={(v) => setParam('ensure_vertical_shell_thickness', v)}
                    />
                    <ParamRow
                      label="Bridge angle"
                      unit="°"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('bridge_angle')}
                      onChange={(v) => setParam('bridge_angle', v)}
                    />
                  </ParamGroup>
                </div>
              )}

              {/* TAB 3: SPEED */}
              {activeTab === 'speed' && (
                <div>
                  <ParamGroup title="First layer speed">
                    <ParamRow
                      label="First layer"
                      unit="mm/s"
                      value={getParam('speed_first_layer')}
                      onChange={(v) => setParam('speed_first_layer', v)}
                    />
                    <ParamRow
                      label="First layer infill"
                      unit="mm/s"
                      value={getParam('speed_first_layer_infill')}
                      onChange={(v) => setParam('speed_first_layer_infill', v)}
                    />
                    <ParamRow
                      label="First layer travel"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_first_layer_travel')}
                      onChange={(v) => setParam('speed_first_layer_travel', v)}
                    />
                    <ParamRow
                      label="Number of slow layers"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('slow_down_layers')}
                      onChange={(v) => setParam('slow_down_layers', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Other layers speed">
                    <ParamRow
                      label="Outer wall"
                      unit="mm/s"
                      value={getParam('speed_outer_wall')}
                      onChange={(v) => setParam('speed_outer_wall', v)}
                    />
                    <ParamRow
                      label="Inner wall"
                      unit="mm/s"
                      value={getParam('speed_inner_wall')}
                      onChange={(v) => setParam('speed_inner_wall', v)}
                    />
                    <ParamRow
                      label="Sparse infill"
                      unit="mm/s"
                      value={getParam('speed_infill')}
                      onChange={(v) => setParam('speed_infill', v)}
                    />
                    <ParamRow
                      label="Internal solid infill"
                      unit="mm/s"
                      value={getParam('speed_internal_solid_infill')}
                      onChange={(v) => setParam('speed_internal_solid_infill', v)}
                    />
                    <ParamRow
                      label="Top surface"
                      unit="mm/s"
                      value={getParam('speed_top_surface')}
                      onChange={(v) => setParam('speed_top_surface', v)}
                    />
                    <ParamRow
                      label="Support"
                      unit="mm/s"
                      value={getParam('speed_support')}
                      onChange={(v) => setParam('speed_support', v)}
                    />
                    <ParamRow
                      label="Travel"
                      unit="mm/s"
                      value={getParam('speed_travel')}
                      onChange={(v) => setParam('speed_travel', v)}
                    />
                    <ParamRow
                      label="Small perimeters"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_small_perimeter')}
                      onChange={(v) => setParam('speed_small_perimeter', v)}
                    />
                    <ParamRow
                      label="Gap infill"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_gap_infill')}
                      onChange={(v) => setParam('speed_gap_infill', v)}
                    />
                    <ParamRow
                      label="Support interface"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_support_interface')}
                      onChange={(v) => setParam('speed_support_interface', v)}
                    />
                    <ParamRow
                      label="Bridge"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_bridge')}
                      onChange={(v) => setParam('speed_bridge', v)}
                    />
                    <ParamRow
                      label="Internal bridge"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_internal_bridge')}
                      onChange={(v) => setParam('speed_internal_bridge', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Overhang speed">
                    <ParamRow
                      label="Slow down for overhangs"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('slow_down_for_overhangs')}
                      onChange={(v) => setParam('slow_down_for_overhangs', v)}
                    />
                    <ParamRow
                      label="Overhang speed (10-25%)"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_overhang_10_25')}
                      onChange={(v) => setParam('speed_overhang_10_25', v)}
                    />
                    <ParamRow
                      label="Overhang speed (25-50%)"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_overhang_25_50')}
                      onChange={(v) => setParam('speed_overhang_25_50', v)}
                    />
                    <ParamRow
                      label="Overhang speed (50-75%)"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_overhang_50_75')}
                      onChange={(v) => setParam('speed_overhang_50_75', v)}
                    />
                    <ParamRow
                      label="Overhang speed (75-100%)"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('speed_overhang_75_100')}
                      onChange={(v) => setParam('speed_overhang_75_100', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Acceleration">
                    <ParamRow
                      label="Normal printing"
                      unit="mm/s²"
                      value={getParam('accel_normal')}
                      onChange={(v) => setParam('accel_normal', v)}
                    />
                    <ParamRow
                      label="Outer wall"
                      unit="mm/s²"
                      value={getParam('accel_outer_wall')}
                      onChange={(v) => setParam('accel_outer_wall', v)}
                    />
                    <ParamRow
                      label="Travel"
                      unit="mm/s²"
                      value={getParam('accel_travel')}
                      onChange={(v) => setParam('accel_travel', v)}
                    />
                    <ParamRow
                      label="Inner wall"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_inner_wall')}
                      onChange={(v) => setParam('accel_inner_wall', v)}
                    />
                    <ParamRow
                      label="Sparse infill"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_infill')}
                      onChange={(v) => setParam('accel_infill', v)}
                    />
                    <ParamRow
                      label="Initial layer"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_initial_layer')}
                      onChange={(v) => setParam('accel_initial_layer', v)}
                    />
                    <ParamRow
                      label="Top surface"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_top_surface')}
                      onChange={(v) => setParam('accel_top_surface', v)}
                    />
                    <ParamRow
                      label="Bridge"
                      unit="mm/s²"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('accel_bridge')}
                      onChange={(v) => setParam('accel_bridge', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Jerk (XY)">
                    <ParamRow
                      label="Default jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_default')}
                      onChange={(v) => setParam('jerk_default', v)}
                    />
                    <ParamRow
                      label="Outer wall jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_outer_wall')}
                      onChange={(v) => setParam('jerk_outer_wall', v)}
                    />
                    <ParamRow
                      label="Inner wall jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_inner_wall')}
                      onChange={(v) => setParam('jerk_inner_wall', v)}
                    />
                    <ParamRow
                      label="Infill jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_infill')}
                      onChange={(v) => setParam('jerk_infill', v)}
                    />
                    <ParamRow
                      label="Top surface jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_top_surface')}
                      onChange={(v) => setParam('jerk_top_surface', v)}
                    />
                    <ParamRow
                      label="Initial layer jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_first_layer')}
                      onChange={(v) => setParam('jerk_first_layer', v)}
                    />
                    <ParamRow
                      label="Travel jerk"
                      unit="mm/s"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('jerk_travel')}
                      onChange={(v) => setParam('jerk_travel', v)}
                    />
                  </ParamGroup>
                </div>
              )}

              {/* TAB 4: SUPPORT */}
              {activeTab === 'support' && (
                <div>
                  <ParamGroup title="Support" icon="/orca-icons/param_support.svg">
                    <ParamRow
                      label="Enable support"
                      type="checkbox"
                      value={getParam('support_enabled')}
                      onChange={(v) => setParam('support_enabled', v)}
                    />
                    <ParamRow
                      label="Type"
                      type="select"
                      value={getParam('support_type')}
                      options={[
                        { value: 'normal(auto)', label: 'Normal (auto)' },
                        { value: 'tree(auto)', label: 'Tree (auto)' },
                      ]}
                      onChange={(v) => { setParam('support_type', v); setParam('support_style', 'default'); }}
                    />
                    <ParamRow
                      label="Style"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('support_style')}
                      options={getParam('support_type').startsWith('normal') ? [
                        { value: 'default', label: 'Default' },
                        { value: 'grid', label: 'Grid' },
                        { value: 'snug', label: 'Snug' },
                      ] : [
                        { value: 'default', label: 'Default' },
                        { value: 'tree_slim', label: 'Tree Slim' },
                        { value: 'tree_strong', label: 'Tree Strong' },
                        { value: 'tree_hybrid', label: 'Tree Hybrid' },
                        { value: 'organic', label: 'Tree Organic' },
                      ]}
                      onChange={(v) => setParam('support_style', v)}
                    />
                    <ParamRow
                      label="Threshold angle"
                      unit="°"
                      value={getParam('support_threshold_angle')}
                      onChange={(v) => setParam('support_threshold_angle', v)}
                    />
                    <ParamRow
                      label="On build plate only"
                      type="checkbox"
                      value={getParam('support_on_build_plate_only')}
                      onChange={(v) => setParam('support_on_build_plate_only', v)}
                    />
                    <ParamRow
                      label="Support critical regions only"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('support_critical_regions_only')}
                      onChange={(v) => setParam('support_critical_regions_only', v)}
                    />
                    <ParamRow
                      label="Remove small overhangs"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('support_remove_small_overhangs')}
                      onChange={(v) => setParam('support_remove_small_overhangs', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Raft">
                    <ParamRow
                      label="Raft layers"
                      value={getParam('raft_layers')}
                      onChange={(v) => setParam('raft_layers', v)}
                    />
                    <ParamRow
                      label="Raft contact Z distance"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('raft_contact_distance')}
                      onChange={(v) => setParam('raft_contact_distance', v)}
                    />
                    <ParamRow
                      label="Raft expansion"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('raft_expansion')}
                      onChange={(v) => setParam('raft_expansion', v)}
                    />
                  </ParamGroup>

                  {isAdvanced && (
                    <ParamGroup title="Advanced">
                      <ParamRow
                        label="Top Z distance"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_top_z_distance')}
                        onChange={(v) => setParam('support_top_z_distance', v)}
                      />
                      <ParamRow
                        label="Bottom Z distance"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_bottom_z_distance')}
                        onChange={(v) => setParam('support_bottom_z_distance', v)}
                      />
                      <ParamRow
                        label="Base pattern"
                        type="select"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_base_pattern')}
                        options={[
                          { value: 'rectilinear', label: 'Rectilinear' },
                          { value: 'rectilinear-grid', label: 'Rectilinear grid' },
                          { value: 'honeycomb', label: 'Honeycomb' },
                          { value: 'lightning', label: 'Lightning' },
                          { value: 'hollow', label: 'Hollow' },
                        ]}
                        onChange={(v) => setParam('support_base_pattern', v)}
                      />
                      <ParamRow
                        label="Base pattern spacing"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_base_spacing')}
                        onChange={(v) => setParam('support_base_spacing', v)}
                      />
                      <ParamRow
                        label="Top interface layers"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_top_interface_layers')}
                        onChange={(v) => setParam('support_top_interface_layers', v)}
                      />
                      <ParamRow
                        label="Bottom interface layers"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_bottom_interface_layers')}
                        onChange={(v) => setParam('support_bottom_interface_layers', v)}
                      />
                      <ParamRow
                        label="Interface pattern"
                        type="select"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_interface_pattern')}
                        options={[
                          { value: 'auto', label: 'Auto' },
                          { value: 'rectilinear', label: 'Rectilinear' },
                          { value: 'concentric', label: 'Concentric' },
                          { value: 'rectilinear_interlaced', label: 'Rectilinear interlaced' },
                          { value: 'grid', label: 'Grid' },
                        ]}
                        onChange={(v) => setParam('support_interface_pattern', v)}
                      />
                      <ParamRow
                        label="Top interface spacing"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_interface_spacing')}
                        onChange={(v) => setParam('support_interface_spacing', v)}
                      />
                      <ParamRow
                        label="Support/object XY distance"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('support_object_xy_distance')}
                        onChange={(v) => setParam('support_object_xy_distance', v)}
                      />
                      <ParamRow
                        label="Bridge no support"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('bridge_no_support')}
                        onChange={(v) => setParam('bridge_no_support', v)}
                      />
                    </ParamGroup>
                  )}

                  {isAdvanced && (
                    <ParamGroup title="Tree support">
                      <ParamRow
                        label="Branch distance"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_branch_distance')}
                        onChange={(v) => setParam('tree_support_branch_distance', v)}
                      />
                      <ParamRow
                        label="Tip diameter"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_tip_diameter')}
                        onChange={(v) => setParam('tree_support_tip_diameter', v)}
                      />
                      <ParamRow
                        label="Branch diameter"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_branch_diameter')}
                        onChange={(v) => setParam('tree_support_branch_diameter', v)}
                      />
                      <ParamRow
                        label="Branch angle"
                        unit="°"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_branch_angle')}
                        onChange={(v) => setParam('tree_support_branch_angle', v)}
                      />
                      <ParamRow
                        label="Tree support wall loops"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_wall_count')}
                        onChange={(v) => setParam('tree_support_wall_count', v)}
                      />
                      <ParamRow
                        label="Tree support auto brim"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_auto_brim')}
                        onChange={(v) => setParam('tree_support_auto_brim', v)}
                      />
                      <ParamRow
                        label="Tree support brim width"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('tree_support_brim_width')}
                        onChange={(v) => setParam('tree_support_brim_width', v)}
                      />
                    </ParamGroup>
                  )}
                </div>
              )}

              {/* TAB 5: MULTIMATERIAL */}
              {activeTab === 'multimaterial' && (
                <div>
                  <ParamGroup title="Prime tower">
                    <ParamRow
                      label="Enable prime tower"
                      type="checkbox"
                      value={getParam('prime_tower_enabled')}
                      onChange={(v) => setParam('prime_tower_enabled', v)}
                    />
                    <ParamRow
                      label="Prime tower width"
                      unit="mm"
                      value={getParam('prime_tower_width')}
                      onChange={(v) => setParam('prime_tower_width', v)}
                    />
                    <ParamRow
                      label="Prime volume"
                      unit="mm³"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('prime_volume')}
                      onChange={(v) => setParam('prime_volume', v)}
                    />
                    <ParamRow
                      label="Prime tower brim width"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('prime_tower_brim_width')}
                      onChange={(v) => setParam('prime_tower_brim_width', v)}
                    />
                    <ParamRow
                      label="Flush into objects' infill"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('flush_into_infill')}
                      onChange={(v) => setParam('flush_into_infill', v)}
                    />
                    <ParamRow
                      label="Flush into objects' infill/objects"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('flush_into_objects')}
                      onChange={(v) => setParam('flush_into_objects', v)}
                    />
                    <ParamRow
                      label="Flush into objects' support"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('flush_into_support')}
                      onChange={(v) => setParam('flush_into_support', v)}
                    />
                  </ParamGroup>

                  {isAdvanced && (
                    <ParamGroup title="Ooze prevention">
                      <ParamRow
                        label="Enable ooze prevention"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('ooze_prevention')}
                        onChange={(v) => setParam('ooze_prevention', v)}
                      />
                      <ParamRow
                        label="Standby temperature delta"
                        unit="°C"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('standby_temperature_delta')}
                        onChange={(v) => setParam('standby_temperature_delta', v)}
                      />
                    </ParamGroup>
                  )}

                  <ParamGroup title="Purge & Flush">
                    <ParamRow
                      label="Flush multiplier"
                      value={getParam('flush_multiplier')}
                      onChange={(v) => setParam('flush_multiplier', v)}
                    />
                    <ParamRow
                      label="Toolchange retraction length"
                      unit="mm"
                      value={getParam('toolchange_retraction_length')}
                      onChange={(v) => setParam('toolchange_retraction_length', v)}
                    />
                    <ParamRow
                      label="Toolchange extra restart"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('retract_restart_extra_toolchange')}
                      onChange={(v) => setParam('retract_restart_extra_toolchange', v)}
                    />
                    <ParamRow
                      label="Filament change G-code"
                      type="text"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('filament_change_macro')}
                      onChange={(v) => setParam('filament_change_macro', v)}
                    />
                  </ParamGroup>
                </div>
              )}

              {/* TAB 6: OTHERS */}
              {activeTab === 'others' && (
                <div>
                  <ParamGroup title="Skirt">
                    <ParamRow
                      label="Skirt loops"
                      value={getParam('skirt_loops')}
                      onChange={(v) => setParam('skirt_loops', v)}
                    />
                    <ParamRow
                      label="Skirt height"
                      value={getParam('skirt_height')}
                      onChange={(v) => setParam('skirt_height', v)}
                    />
                    <ParamRow
                      label="Skirt distance"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('skirt_distance')}
                      onChange={(v) => setParam('skirt_distance', v)}
                    />
                    <ParamRow
                      label="Draft shield"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('draft_shield')}
                      onChange={(v) => setParam('draft_shield', v)}
                    />
                  </ParamGroup>

                  <ParamGroup title="Bed adhesion">
                    <ParamRow
                      label="Brim type"
                      type="select"
                      value={getParam('brim_type')}
                      options={[
                        { value: 'auto', label: 'Auto' },
                        { value: 'outer_only', label: 'Outer only' },
                        { value: 'inner_only', label: 'Inner only' },
                        { value: 'inner_outer', label: 'Inner & Outer' },
                        { value: 'no_brim', label: 'No brim' },
                      ]}
                      onChange={(v) => setParam('brim_type', v)}
                    />
                    <ParamRow
                      label="Brim width"
                      unit="mm"
                      value={getParam('brim_width')}
                      onChange={(v) => setParam('brim_width', v)}
                    />
                    <ParamRow
                      label="Brim-object gap"
                      unit="mm"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('brim_object_gap')}
                      onChange={(v) => setParam('brim_object_gap', v)}
                    />
                    <ParamRow
                      label="Prime line"
                      type="checkbox"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('prime_line')}
                      onChange={(v) => setParam('prime_line', v)}
                    />
                  </ParamGroup>

                  {isAdvanced && (
                    <ParamGroup title="Fuzzy skin">
                      <ParamRow
                        label="Fuzzy skin mode"
                        type="select"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('fuzzy_skin')}
                        options={[
                          { value: 'none', label: 'None' },
                          { value: 'contour', label: 'Contour' },
                          { value: 'all_walls', label: 'All walls' },
                        ]}
                        onChange={(v) => setParam('fuzzy_skin', v)}
                      />
                      <ParamRow
                        label="Fuzzy skin point distance"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('fuzzy_skin_point_distance')}
                        onChange={(v) => setParam('fuzzy_skin_point_distance', v)}
                      />
                      <ParamRow
                        label="Fuzzy skin thickness"
                        unit="mm"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('fuzzy_skin_thickness')}
                        onChange={(v) => setParam('fuzzy_skin_thickness', v)}
                      />
                    </ParamGroup>
                  )}

                  <ParamGroup title="Special modes">
                    <ParamRow
                      label="Print sequence"
                      type="select"
                      value={getParam('print_sequence')}
                      options={[
                        { value: 'by_layer', label: 'By layer' },
                        { value: 'by_object', label: 'By object' },
                      ]}
                      onChange={(v) => setParam('print_sequence', v)}
                    />
                    <ParamRow
                      label="Spiral vase"
                      type="checkbox"
                      value={getParam('spiral_vase')}
                      onChange={(v) => setParam('spiral_vase', v)}
                    />
                    <ParamRow
                      label="Slicing mode"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('slicing_mode')}
                      options={[
                        { value: 'regular', label: 'Regular' },
                        { value: 'even_odd', label: 'Even-Odd' },
                        { value: 'close_holes', label: 'Close holes' },
                      ]}
                      onChange={(v) => setParam('slicing_mode', v)}
                    />
                    <ParamRow
                      label="Timelapse mode"
                      type="select"
                      advanced
                      showAdvanced={isAdvanced}
                      value={getParam('timelapse_type')}
                      options={[
                        { value: 'traditional', label: 'Traditional' },
                        { value: 'smooth', label: 'Smooth' },
                      ]}
                      onChange={(v) => setParam('timelapse_type', v)}
                    />
                  </ParamGroup>

                  {isAdvanced && (
                    <ParamGroup title="G-code output">
                      <ParamRow
                        label="Reduce infill retraction"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('reduce_infill_retraction')}
                        onChange={(v) => setParam('reduce_infill_retraction', v)}
                      />
                      <ParamRow
                        label="Verbose G-code"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('verbose_gcode')}
                        onChange={(v) => setParam('verbose_gcode', v)}
                      />
                      <ParamRow
                        label="Label objects"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('label_objects')}
                        onChange={(v) => setParam('label_objects', v)}
                      />
                      <ParamRow
                        label="Exclude objects (M486)"
                        type="checkbox"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('exclude_objects')}
                        onChange={(v) => setParam('exclude_objects', v)}
                      />
                      <ParamRow
                        label="Post-processing scripts"
                        type="text"
                        advanced
                        showAdvanced={isAdvanced}
                        value={getParam('post_processing_scripts')}
                        onChange={(v) => setParam('post_processing_scripts', v)}
                      />
                    </ParamGroup>
                  )}
                </div>
              )}
            </div>
            </ParamSearchContext.Provider>
          </div>
        </div>
      </aside>

      {/* Floating Collapse / Expand Button on Sidebar Edge */}
      <button
        onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        title={isSidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'}
        className="absolute top-4 left-[355px] z-30 -translate-x-1/2 w-6 h-6 rounded-full bg-fc-layer2 border border-fc-borderStrong text-fc-textPrimary hover:border-fc-accent shadow-lg flex items-center justify-center hover:scale-105 transition-all"
        style={{ left: isSidebarCollapsed ? '12px' : '355px' }}
      >
        {isSidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
      </button>

      {/* Slicing Error Toast */}
      {sliceErrorToast && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 bg-rose-900/95 text-white border border-rose-600 rounded-lg shadow-xl px-4 py-2 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-300" />
          <span>{sliceErrorToast}</span>
          <button onClick={() => setSliceErrorToast(null)} className="ml-2 hover:text-gray-300 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* =========================================================================
          PRINTER SETTINGS MODAL (Hybrid Fluent-Carbon Style)
      ========================================================================= */}
      {isPrinterModalOpen && (
        <div
          onClick={() => setIsPrinterModalOpen(false)}
          className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 select-auto"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-fc-layer1 border border-fc-borderStrong rounded-fc-card text-fc-textPrimary shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col font-sans"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-fc-borderSubtle">
              <div className="flex items-center gap-2">
                <Printer className="w-5 h-5 text-fc-accentBright" />
                <h3 className="font-bold text-sm text-fc-textPrimary">Printer Settings: {config.printer_name}</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsAdvanced(!isAdvanced)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-fc-btn text-[11px] font-semibold border transition-colors cursor-pointer ${
                    isAdvanced
                      ? 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder'
                      : 'bg-fc-layer2 text-fc-textSecondary border-fc-borderStrong hover:text-fc-textPrimary'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${isAdvanced ? 'bg-amber-400' : 'bg-fc-textMuted'}`} />
                  <span>Advanced</span>
                </button>
                <button
                  onClick={() => setIsPrinterModalOpen(false)}
                  className="p-1 text-fc-textMuted hover:text-fc-textPrimary rounded-fc-btn hover:bg-fc-layer2 cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Underline Tabs */}
            <div className="flex border-b border-fc-borderSubtle px-5 bg-fc-layer2/50 text-xs font-semibold">
              {[
                { id: 'basic', label: 'Basic information' },
                { id: 'gcode', label: 'Machine G-code' },
                { id: 'extruder', label: 'Extruder' },
                { id: 'motion', label: 'Motion ability' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setPrinterModalTab(tab.id as any)}
                  className={`py-2.5 px-3 border-b-2 font-medium transition-colors cursor-pointer ${
                    printerModalTab === tab.id
                      ? 'border-fc-accent text-fc-accentBright font-bold'
                      : 'border-transparent text-fc-textMuted hover:text-fc-textPrimary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
              {printerModalTab === 'basic' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Bed Shape</label>
                      <select
                        value={config.bed_shape || 'rectangular'}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_shape: e.target.value }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                      >
                        <option value="rectangular">Rectangular</option>
                        <option value="circular">Circular (Delta)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">G-code Flavor</label>
                      <select
                        value={config.gcode_flavor || 'marlin'}
                        onChange={(e) => setConfig((p) => ({ ...p, gcode_flavor: e.target.value }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                      >
                        <option value="marlin">Marlin 2.x (Standard)</option>
                        <option value="klipper">Klipper</option>
                        <option value="reprap">RepRap / Duet</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Bed Width X (mm)</label>
                      <input
                        type="number"
                        value={config.bed_x}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_x: parseFloat(e.target.value) || 220 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Bed Depth Y (mm)</label>
                      <input
                        type="number"
                        value={config.bed_y}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_y: parseFloat(e.target.value) || 220 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Height Z (mm)</label>
                      <input
                        type="number"
                        value={config.bed_z}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_z: parseFloat(e.target.value) || 250 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Nozzle Diameter (mm)</label>
                    <input
                      type="number"
                      step="0.05"
                      value={config.nozzle_diameter}
                      onChange={(e) => setConfig((p) => ({ ...p, nozzle_diameter: parseFloat(e.target.value) || 0.4 }))}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                </div>
              )}

              {printerModalTab === 'gcode' && (
                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Machine Start G-code</label>
                    <textarea
                      rows={5}
                      value={config.start_gcode || 'G28 ; Home all axes\nG92 E0 ; Reset Extruder\nG1 Z2.0 F3000'}
                      onChange={(e) => setConfig((p) => ({ ...p, start_gcode: e.target.value }))}
                      className="w-full font-mono fc-tabular text-xs bg-fc-input border border-fc-borderStrong rounded-fc-input p-2 text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Machine End G-code</label>
                    <textarea
                      rows={5}
                      value={config.end_gcode || 'M104 S0 ; Extruder off\nM140 S0 ; Bed off\nG91 ; Relative\nG1 Z10 F3000\nG90 ; Absolute\nG28 X0 Y0\nM84 ; Disable motors'}
                      onChange={(e) => setConfig((p) => ({ ...p, end_gcode: e.target.value }))}
                      className="w-full font-mono fc-tabular text-xs bg-fc-input border border-fc-borderStrong rounded-fc-input p-2 text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Layer Change G-code</label>
                    <textarea
                      rows={2}
                      value={config.layer_gcode || '; LAYER_CHANGE'}
                      onChange={(e) => setConfig((p) => ({ ...p, layer_gcode: e.target.value }))}
                      className="w-full font-mono fc-tabular text-xs bg-fc-input border border-fc-borderStrong rounded-fc-input p-2 text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                </div>
              )}

              {printerModalTab === 'extruder' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Retraction Length (mm)</label>
                      <input
                        type="number"
                        step="0.1"
                        value={config.retraction_distance}
                        onChange={(e) => setConfig((p) => ({ ...p, retraction_distance: parseFloat(e.target.value) || 0.8 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Retraction Speed (mm/s)</label>
                      <input
                        type="number"
                        value={config.retraction_speed}
                        onChange={(e) => setConfig((p) => ({ ...p, retraction_speed: parseFloat(e.target.value) || 35 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Deretraction Speed (mm/s)</label>
                      <input
                        type="number"
                        value={config.deretraction_speed}
                        onChange={(e) => setConfig((p) => ({ ...p, deretraction_speed: parseFloat(e.target.value) || 30 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Z Hop when Retracting (mm)</label>
                      <input
                        type="number"
                        step="0.05"
                        value={config.z_hop}
                        onChange={(e) => setConfig((p) => ({ ...p, z_hop: parseFloat(e.target.value) || 0.2 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="checkbox"
                      id="retract_layer"
                      checked={config.retract_when_changing_layer !== false}
                      onChange={(e) => setConfig((p) => ({ ...p, retract_when_changing_layer: e.target.checked }))}
                      className="accent-[var(--fc-accent)] cursor-pointer"
                    />
                    <label htmlFor="retract_layer" className="text-xs text-fc-textSecondary cursor-pointer">
                      Retract when changing layer
                    </label>
                  </div>

                  {isAdvanced && (
                    <div className="pt-3 border-t border-fc-borderSubtle space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Z-Hop Type</span>
                          </label>
                          <select
                            value={config.z_hop_type || 'spiral'}
                            onChange={(e) => setConfig((p) => ({ ...p, z_hop_type: e.target.value }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                          >
                            <option value="normal">Normal</option>
                            <option value="spiral">Spiral</option>
                            <option value="slope">Slope</option>
                            <option value="auto">Auto</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Nozzle Type</span>
                          </label>
                          <select
                            value={config.nozzle_type || 'brass'}
                            onChange={(e) => setConfig((p) => ({ ...p, nozzle_type: e.target.value }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                          >
                            <option value="brass">Brass</option>
                            <option value="hardened_steel">Hardened Steel</option>
                            <option value="stainless_steel">Stainless Steel</option>
                            <option value="ruby">Ruby</option>
                          </select>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Retract Restart Extra (mm)</span>
                          </label>
                          <input
                            type="number"
                            step="0.05"
                            value={config.retract_restart_extra ?? 0}
                            onChange={(e) => setConfig((p) => ({ ...p, retract_restart_extra: parseFloat(e.target.value) || 0 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Wipe Distance (mm)</span>
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            value={config.wipe_distance ?? 2.0}
                            onChange={(e) => setConfig((p) => ({ ...p, wipe_distance: parseFloat(e.target.value) || 0 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="checkbox"
                          id="firmware_retraction"
                          checked={Boolean(config.firmware_retraction)}
                          onChange={(e) => setConfig((p) => ({ ...p, firmware_retraction: e.target.checked }))}
                          className="accent-[var(--fc-accent)] cursor-pointer"
                        />
                        <label htmlFor="firmware_retraction" className="text-xs text-fc-textSecondary flex items-center cursor-pointer">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                          <span>Firmware Retraction</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {printerModalTab === 'motion' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Speed (mm/s)</label>
                      <input
                        type="number"
                        value={config.max_print_speed || 300}
                        onChange={(e) => setConfig((p) => ({ ...p, max_print_speed: parseFloat(e.target.value) || 300 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Acceleration X (mm/s²)</label>
                      <input
                        type="number"
                        value={config.max_acceleration_x || 3000}
                        onChange={(e) => setConfig((p) => ({ ...p, max_acceleration_x: parseFloat(e.target.value) || 3000 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Acceleration Y (mm/s²)</label>
                      <input
                        type="number"
                        value={config.max_acceleration_y || 3000}
                        onChange={(e) => setConfig((p) => ({ ...p, max_acceleration_y: parseFloat(e.target.value) || 3000 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Jerk X/Y (mm/s)</label>
                      <input
                        type="number"
                        value={config.max_jerk_x || 10}
                        onChange={(e) => setConfig((p) => ({ ...p, max_jerk_x: parseFloat(e.target.value) || 10 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>

                  {isAdvanced && (
                    <div className="pt-3 border-t border-fc-borderSubtle space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Max Acceleration Z (mm/s²)</span>
                          </label>
                          <input
                            type="number"
                            value={config.max_acceleration_z ?? 500}
                            onChange={(e) => setConfig((p) => ({ ...p, max_acceleration_z: parseFloat(e.target.value) || 500 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Max Acceleration E (mm/s²)</span>
                          </label>
                          <input
                            type="number"
                            value={config.max_acceleration_e ?? 5000}
                            onChange={(e) => setConfig((p) => ({ ...p, max_acceleration_e: parseFloat(e.target.value) || 5000 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Max Jerk Z (mm/s)</span>
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            value={config.max_jerk_z ?? 0.4}
                            onChange={(e) => setConfig((p) => ({ ...p, max_jerk_z: parseFloat(e.target.value) || 0.4 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Max Jerk E (mm/s)</span>
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            value={config.max_jerk_e ?? 5.0}
                            onChange={(e) => setConfig((p) => ({ ...p, max_jerk_e: parseFloat(e.target.value) || 5.0 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="checkbox"
                          id="emit_machine_limits_to_gcode"
                          checked={config.emit_machine_limits_to_gcode !== false}
                          onChange={(e) => setConfig((p) => ({ ...p, emit_machine_limits_to_gcode: e.target.checked }))}
                          className="accent-[var(--fc-accent)] cursor-pointer"
                        />
                        <label htmlFor="emit_machine_limits_to_gcode" className="text-xs text-fc-textSecondary flex items-center cursor-pointer">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                          <span>Emit Machine Limits to G-code</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-fc-borderSubtle flex justify-end gap-2 bg-fc-layer2/50">
              <button
                onClick={() => setIsPrinterModalOpen(false)}
                className="px-4 py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn text-xs font-medium text-fc-textPrimary cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => setIsPrinterModalOpen(false)}
                className="px-4 py-1.5 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-xs font-semibold cursor-pointer transition-colors"
              >
                Save & Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          FILAMENT SETTINGS MODAL (Hybrid Fluent-Carbon Style)
      ========================================================================= */}
      {isFilamentModalOpen && (
        <div
          onClick={() => setIsFilamentModalOpen(false)}
          className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4 select-auto"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-fc-layer1 border border-fc-borderStrong rounded-fc-card text-fc-textPrimary shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col font-sans"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-fc-borderSubtle">
              <div className="flex items-center gap-2">
                <Flame className="w-5 h-5 text-fc-accentBright" />
                <h3 className="font-bold text-sm text-fc-textPrimary">Filament Settings: {config.filament_type}</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsAdvanced(!isAdvanced)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-fc-btn text-[11px] font-semibold border transition-colors cursor-pointer ${
                    isAdvanced
                      ? 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder'
                      : 'bg-fc-layer2 text-fc-textSecondary border-fc-borderStrong hover:text-fc-textPrimary'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${isAdvanced ? 'bg-amber-400' : 'bg-fc-textMuted'}`} />
                  <span>Advanced</span>
                </button>
                <button
                  onClick={() => setIsFilamentModalOpen(false)}
                  className="p-1 text-fc-textMuted hover:text-fc-textPrimary rounded-fc-btn hover:bg-fc-layer2 cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Underline Tabs */}
            <div className="flex border-b border-fc-borderSubtle px-5 bg-fc-layer2/50 text-xs font-semibold">
              {[
                { id: 'filament', label: 'Filament' },
                { id: 'cooling', label: 'Cooling' },
                { id: 'temps', label: 'Temperatures' },
                { id: 'volumetric', label: 'Volumetric speed' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setFilamentModalTab(tab.id as any)}
                  className={`py-2.5 px-3 border-b-2 font-medium transition-colors cursor-pointer ${
                    filamentModalTab === tab.id
                      ? 'border-fc-accent text-fc-accentBright font-bold'
                      : 'border-transparent text-fc-textMuted hover:text-fc-textPrimary'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
              {filamentModalTab === 'filament' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Filament Type</label>
                      <select
                        value={config.filament_type}
                        onChange={(e) => setConfig((p) => ({ ...p, filament_type: e.target.value }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                      >
                        <option value="PLA">PLA</option>
                        <option value="PETG">PETG</option>
                        <option value="ABS">ABS</option>
                        <option value="TPU">TPU</option>
                        <option value="PC">PC</option>
                        <option value="PA-CF">PA-CF</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Filament Color</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={config.filament_color || '#009688'}
                          onChange={(e) => setConfig((p) => ({ ...p, filament_color: e.target.value }))}
                          className="w-8 h-8 rounded-fc-input border border-fc-borderStrong bg-fc-input cursor-pointer p-0.5"
                        />
                        <span className="font-mono fc-tabular text-xs text-fc-textSecondary">{config.filament_color || '#009688'}</span>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Diameter (mm)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={config.filament_diameter || 1.75}
                        onChange={(e) => setConfig((p) => ({ ...p, filament_diameter: parseFloat(e.target.value) || 1.75 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Density (g/cm³)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={config.filament_density || 1.24}
                        onChange={(e) => setConfig((p) => ({ ...p, filament_density: parseFloat(e.target.value) || 1.24 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Flow Ratio</label>
                      <input
                        type="number"
                        step="0.01"
                        value={config.flow_ratio || 0.98}
                        onChange={(e) => setConfig((p) => ({ ...p, flow_ratio: parseFloat(e.target.value) || 0.98 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>

                  {isAdvanced && (
                    <div className="pt-3 border-t border-fc-borderSubtle space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Filament Cost ($/kg)</span>
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            value={config.filament_cost ?? 20.0}
                            onChange={(e) => setConfig((p) => ({ ...p, filament_cost: parseFloat(e.target.value) || 0 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Spool Weight (g)</span>
                          </label>
                          <input
                            type="number"
                            value={config.filament_spool_weight ?? 1000}
                            onChange={(e) => setConfig((p) => ({ ...p, filament_spool_weight: parseFloat(e.target.value) || 1000 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3 items-center">
                        <div className="flex items-center gap-2 pt-4">
                          <input
                            type="checkbox"
                            id="pressure_advance_enabled"
                            checked={Boolean(config.pressure_advance_enabled)}
                            onChange={(e) => setConfig((p) => ({ ...p, pressure_advance_enabled: e.target.checked }))}
                            className="accent-[var(--fc-accent)] cursor-pointer"
                          />
                          <label htmlFor="pressure_advance_enabled" className="text-xs text-fc-textSecondary flex items-center cursor-pointer">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Enable Pressure Advance</span>
                          </label>
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                            <span>Pressure Advance Value</span>
                          </label>
                          <input
                            type="number"
                            step="0.005"
                            value={config.pressure_advance ?? 0.02}
                            onChange={(e) => setConfig((p) => ({ ...p, pressure_advance: parseFloat(e.target.value) || 0 }))}
                            className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {filamentModalTab === 'cooling' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Min Fan Speed (0-255)</label>
                      <input
                        type="number"
                        value={config.fan_speed_min}
                        onChange={(e) => setConfig((p) => ({ ...p, fan_speed_min: parseInt(e.target.value) || 100 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Fan Speed (0-255)</label>
                      <input
                        type="number"
                        value={config.fan_speed_max}
                        onChange={(e) => setConfig((p) => ({ ...p, fan_speed_max: parseInt(e.target.value) || 255 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Fan Start Layer</label>
                      <input
                        type="number"
                        value={config.fan_layer || 2}
                        onChange={(e) => setConfig((p) => ({ ...p, fan_layer: parseInt(e.target.value) || 2 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Cooling Layer Time (s)</label>
                      <input
                        type="number"
                        value={config.fan_cooling_layer_time || 30}
                        onChange={(e) => setConfig((p) => ({ ...p, fan_cooling_layer_time: parseFloat(e.target.value) || 30 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>

                  {isAdvanced && (
                    <div className="pt-3 border-t border-fc-borderSubtle grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                          <span>Close Fan First X Layers</span>
                        </label>
                        <input
                          type="number"
                          value={config.close_fan_first_layers ?? 1}
                          onChange={(e) => setConfig((p) => ({ ...p, close_fan_first_layers: parseInt(e.target.value, 10) || 0 }))}
                          className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                          <span>Auxiliary Fan Speed (%)</span>
                        </label>
                        <input
                          type="number"
                          value={config.auxiliary_fan_speed ?? 0}
                          onChange={(e) => setConfig((p) => ({ ...p, auxiliary_fan_speed: parseInt(e.target.value, 10) || 0 }))}
                          className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {filamentModalTab === 'temps' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Nozzle Temp First Layer (°C)</label>
                      <input
                        type="number"
                        value={config.nozzle_temp_initial}
                        onChange={(e) => setConfig((p) => ({ ...p, nozzle_temp_initial: parseFloat(e.target.value) || 215 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Nozzle Temp Other Layers (°C)</label>
                      <input
                        type="number"
                        value={config.nozzle_temp_other}
                        onChange={(e) => setConfig((p) => ({ ...p, nozzle_temp_other: parseFloat(e.target.value) || 210 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Bed Temp First Layer (°C)</label>
                      <input
                        type="number"
                        value={config.bed_temp_initial}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_temp_initial: parseFloat(e.target.value) || 60 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Bed Temp Other Layers (°C)</label>
                      <input
                        type="number"
                        value={config.bed_temp_other}
                        onChange={(e) => setConfig((p) => ({ ...p, bed_temp_other: parseFloat(e.target.value) || 55 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>

                  {isAdvanced && (
                    <div className="pt-3 border-t border-fc-borderSubtle">
                      <label className="text-[11px] font-semibold text-fc-textSecondary flex items-center mb-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5 flex-shrink-0" />
                        <span>Chamber Temperature (°C)</span>
                      </label>
                      <input
                        type="number"
                        value={config.chamber_temperature ?? 0}
                        onChange={(e) => setConfig((p) => ({ ...p, chamber_temperature: parseFloat(e.target.value) || 0 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  )}
                </div>
              )}

              {filamentModalTab === 'volumetric' && (
                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Max Volumetric Speed (mm³/s)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={config.max_volumetric_speed || 15}
                      onChange={(e) => setConfig((p) => ({ ...p, max_volumetric_speed: parseFloat(e.target.value) || 15 }))}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Slow Down Layer Time (s)</label>
                      <input
                        type="number"
                        value={config.slow_down_layer_time || 8}
                        onChange={(e) => setConfig((p) => ({ ...p, slow_down_layer_time: parseFloat(e.target.value) || 8 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-fc-textSecondary block mb-1">Slow Down Min Speed (mm/s)</label>
                      <input
                        type="number"
                        value={config.slow_down_min_speed || 10}
                        onChange={(e) => setConfig((p) => ({ ...p, slow_down_min_speed: parseFloat(e.target.value) || 10 }))}
                        className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs text-fc-textPrimary font-mono fc-tabular focus:outline-none focus:border-fc-accent"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-fc-borderSubtle flex justify-end gap-2 bg-fc-layer2/50">
              <button
                onClick={() => setIsFilamentModalOpen(false)}
                className="px-4 py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong rounded-fc-btn text-xs font-medium text-fc-textPrimary cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => setIsFilamentModalOpen(false)}
                className="px-4 py-1.5 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-xs font-semibold cursor-pointer transition-colors"
              >
                Save & Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          RIGHT: 3D VIEWPORT CONTAINER
      ========================================================================= */}
      <main className="flex-1 relative w-full h-full overflow-hidden bg-fc-canvas">
        <ThreeCanvas
          ref={canvasRef}
          isActive={isActive}
          onSceneChange={handleSceneChange}
          bedDimensions={bedDimensions}
          transform={transform}
          filamentColor={config.filament_color}
          filamentSlots={filamentSlots}
          plateType={config.bed_type}
          onPlateTypeChange={(pt: string) => {
            setBedType(pt);
            setConfig((prev) => ({ ...prev, bed_type: pt }));
          }}
          onPrintSequenceChange={(seq: string) => setConfig((prev) => ({ ...prev, print_sequence: seq }))}
          onSpiralVaseChange={(vase: boolean) => setConfig((prev) => ({ ...prev, spiral_vase: vase }))}
          activeTool={activeTool}
          onActiveToolChange={setActiveTool}
          onTransformChange={setTransform}
          onModelParsed={setModelStats}
          modelStats={modelStats}
          onDeleteModel={handleDeleteModel}
          onSelectHandyModel={handleSelectHandy}
          onImportFileClick={handleImportFileClick}
          printerBrand={selectedBrand}
          printerName={activePrinterName}
        />
      </main>
      </div>
      {isSlicing && (
        <div data-testid="slicing-edit-lock" role="status" aria-live="polite"
          className="absolute inset-0 z-[100] flex items-center justify-center bg-fc-canvas/40 cursor-wait">
          <div className="flex items-center gap-3 rounded-fc-card border border-fc-borderStrong bg-fc-layer1 px-5 py-4 shadow-lg text-sm">
            <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-fc-accent border-t-transparent animate-spin" />
            <div><p className="font-semibold">Slicing plate…</p><p className="mt-1 text-xs text-fc-textSecondary">Model editing is paused until slicing finishes.</p></div>
          </div>
        </div>
      )}
    </div>
  );
});
