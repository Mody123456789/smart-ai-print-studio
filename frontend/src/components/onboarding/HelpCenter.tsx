import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Box,
  Check,
  Compass,
  HelpCircle,
  Layers,
  Palette,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Wrench,
  X,
} from 'lucide-react';
import { FcBadge, FcButton } from '../ui/FcPrimitives';

export interface HelpCenterProps {
  open: boolean;
  onClose: () => void;
  onStartTour: () => void;
  onRerunWizard: () => void;
}

type HelpTab = 'tutorial' | 'printer-guide';

const CHECKLIST_STORAGE_KEY = 'smartprint_printer_checklist_v1';

interface ChecklistItem {
  id: string;
  stepNumber: number;
  title: string;
  summary: string;
  details: string[];
  commands?: string[];
}

const PRINTER_SETUP_CHECKLIST: ChecklistItem[] = [
  {
    id: 'usb-driver-cable',
    stepNumber: 1,
    title: 'USB Driver & Data-Capable Cable',
    summary: 'Ensure your PC recognizes the printer mainboard over USB.',
    details: [
      'Use a shielded, data-capable USB cable (charge-only cables lack D+/D- data wires).',
      'Plug directly into a motherboard USB port rather than an unpowered hub.',
      'Install the USB-to-UART driver matching your board: CH340/CH341 (most Creality/Ender boards), CP210x (Silicon Labs), or FTDI.',
    ],
  },
  {
    id: 'com-port-baud',
    stepNumber: 2,
    title: 'Find COM Port & Baud Rate',
    summary: 'Identify the assigned serial device and Marlin firmware speed.',
    details: [
      'Open Windows Device Manager → Ports (COM & LPT) and note the COM port (e.g., COM3 or COM4), or click Refresh in the Setup Wizard.',
      'Marlin firmware defaults to 115200 bps (8-bit/older boards and many Creality boards) or 250000 bps (32-bit SKR/BTT/Prusa boards).',
    ],
  },
  {
    id: 'connect-verify-temps',
    stepNumber: 3,
    title: 'Connect & Verify Temperatures',
    summary: 'Confirm valid thermistor readings before energizing heaters.',
    details: [
      'Click Connect in the top bar (or Test connection in the Setup Wizard).',
      'Verify the top bar telemetry pill shows OPERATIONAL and both NOZ and BED report ambient room temperature (~18–28°C).',
      'If either sensor reads -14°C or 0°C, inspect thermistor wiring before heating.',
    ],
  },
  {
    id: 'home-endstops',
    stepNumber: 4,
    title: 'Home Axes (G28) & Check Endstops',
    summary: 'Verify mechanical/optical endstops and axis travel directions.',
    details: [
      'Before homing, run M119 in the Device console to confirm endstops report "open" when untouched and "TRIGGERED" when pressed by hand.',
      'Send G28 (or click Home All in Device Controls) while keeping a finger near the M112 Emergency Stop button.',
    ],
    commands: ['M119', 'G28'],
  },
  {
    id: 'pid-autotune',
    stepNumber: 5,
    title: 'PID Autotune Hotend & Bed',
    summary: 'Stabilize heater temperatures within ±0.5°C to prevent thermal runaway.',
    details: [
      'Heat-soak at room temperature, turn on the part cooling fan if desired (e.g., M106 S128), and run 8 cycles on the hotend at 210°C.',
      'Run 8 cycles on the heated bed at 60°C (if bed PID is enabled in Marlin).',
      'Apply the returned Kp/Ki/Kd values via M301 (hotend) and M304 (bed), then store permanently to EEPROM with M500.',
    ],
    commands: ['M303 E0 S210 C8', 'M303 E-1 S60 C8', 'M500'],
  },
  {
    id: 'esteps-calibration',
    stepNumber: 6,
    title: 'E-Steps Calibration',
    summary: 'Ensure 100 mm requested extrusion equals exactly 100 mm of filament.',
    details: [
      'Heat the nozzle to printing temperature (200°C for PLA) and read your current E-steps with M503 (look for M92 E...).',
      'Measure and mark 120 mm of filament above the extruder entry, then extrude 100 mm slowly: G91 then G1 E100 F100.',
      'Measure the remaining distance R to your mark. Actual extruded = 120 - R. Formula: new_esteps = current_esteps * 100 / (120 - R).',
      'Apply with M92 E<new_esteps> and save to EEPROM with M500.',
    ],
    commands: ['M503', 'G91', 'G1 E100 F100', 'M92 E93.0', 'M500'],
  },
  {
    id: 'bed-leveling',
    stepNumber: 7,
    title: 'Bed Leveling: Manual Paper Method + G29 Mesh',
    summary: 'Tram the build plate and capture a compensation mesh.',
    details: [
      'Preheat the bed to 60°C. Home Z and move the nozzle over each of the 4 bed corners, adjusting leveling knobs until a sheet of standard A4 paper feels light friction.',
      'If equipped with a BLTouch / CR-Touch / inductive probe, run G29 (or click Calibrate Bed Mesh in Device) to probe the grid and visualize deviations.',
      'Save the mesh to EEPROM with M500 (and ensure G29 or M420 S1 is in your start G-code).',
    ],
    commands: ['G28', 'G29', 'M500'],
  },
  {
    id: 'z-offset-babystep',
    stepNumber: 8,
    title: 'Z-Offset Babystepping & M851 + M500',
    summary: 'Dial in optimal first-layer squish without elephant foot or gaps.',
    details: [
      'During a slow skirt or first-layer pass, use the Z-Offset Babystep (+/- 0.02 mm) controls in Device until adjacent lines fuse cleanly with a flat top.',
      'Record the resulting probe Z-offset with M851 Z<value> (negative moves nozzle closer to bed) and persist with M500.',
    ],
    commands: ['M851 Z-1.45', 'M500'],
  },
  {
    id: 'first-layer-test',
    stepNumber: 9,
    title: 'First-Layer Test Print',
    summary: 'Validate adhesion, extrusion consistency, and thermal stability.',
    details: [
      'Load a calibration model (e.g., CaliCat or OrcaCube v2 from File → Recent Handy Models), slice at 0.20 mm layer height, and inspect layer 1 in Preview.',
      'Start the print and verify clean adhesion across the plate with zero curling or nozzle scraping.',
    ],
  },
  {
    id: 'camera-placement',
    stepNumber: 10,
    title: 'Camera Placement for AI Guard',
    summary: 'Position the webcam for accurate spaghetti, blob, and peeling detection.',
    details: [
      'Mount the camera at roughly a 45° side/front-diagonal angle looking slightly downward across the build plate.',
      'Ensure both the nozzle tip and the active print surface stay clearly visible inside the frame.',
      'Use steady, diffused LED lighting and avoid harsh backlighting or direct glare off glossy PEI sheets.',
    ],
  },
];

function loadChecklistState(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export const HelpCenter: React.FC<HelpCenterProps> = ({
  open,
  onClose,
  onStartTour,
  onRerunWizard,
}) => {
  const [activeTab, setActiveTab] = useState<HelpTab>('tutorial');
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>(() =>
    loadChecklistState()
  );

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checkedItems));
    } catch {
      // Ignore storage restrictions
    }
  }, [checkedItems]);

  if (!open) return null;

  const toggleChecklistItem = (id: string) => {
    setCheckedItems((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const completedCount = PRINTER_SETUP_CHECKLIST.filter((item) => checkedItems[item.id]).length;

  return (
    <div
      data-testid="help-center"
      className="fixed inset-0 z-50 flex justify-end select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Help Center & Printer Setup Guide"
    >
      {/* Solid dimmed scrim — zero backdrop-blur */}
      <div
        className="fixed inset-0 bg-black/55"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over panel */}
      <aside className="relative z-10 w-[480px] max-w-full h-full bg-fc-layer1 border-l border-fc-borderStrong text-fc-textPrimary flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-fc-borderSubtle bg-fc-layer2/60">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-fc-accentBright" />
            <div>
              <h2 className="text-[13px] font-semibold leading-tight text-fc-textPrimary">
                Help Center &amp; Guides
              </h2>
              <p className="text-[11px] text-fc-textMuted leading-tight">
                App Tutorial &amp; Marlin Printer Checklist
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close help center"
            className="w-7 h-7 inline-flex items-center justify-center rounded-fc-btn text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer3 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Actions Bar */}
        <div className="px-4 py-2.5 border-b border-fc-borderSubtle bg-fc-canvas/60 flex flex-wrap items-center gap-2">
          <FcButton
            variant="primary"
            size="xs"
            onClick={() => {
              onClose();
              onStartTour();
            }}
          >
            <Compass className="w-3.5 h-3.5" />
            Start guided tour
          </FcButton>
          <FcButton
            variant="secondary"
            size="xs"
            onClick={() => {
              onClose();
              onRerunWizard();
            }}
          >
            <Wrench className="w-3.5 h-3.5" />
            Re-run setup wizard
          </FcButton>
        </div>

        {/* Tabs */}
        <div className="px-4 pt-2.5 border-b border-fc-borderSubtle flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('tutorial')}
            className={[
              'px-3 py-1.5 text-xs font-medium rounded-t-fc-btn border-b-2 transition-colors flex items-center gap-1.5',
              activeTab === 'tutorial'
                ? 'border-fc-accentBright text-fc-textPrimary bg-fc-layer2/50'
                : 'border-transparent text-fc-textMuted hover:text-fc-textPrimary',
            ].join(' ')}
          >
            <BookOpen className="w-3.5 h-3.5" />
            App Tutorial
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('printer-guide')}
            className={[
              'px-3 py-1.5 text-xs font-medium rounded-t-fc-btn border-b-2 transition-colors flex items-center gap-1.5',
              activeTab === 'printer-guide'
                ? 'border-fc-accentBright text-fc-textPrimary bg-fc-layer2/50'
                : 'border-transparent text-fc-textMuted hover:text-fc-textPrimary',
            ].join(' ')}
          >
            <Wrench className="w-3.5 h-3.5" />
            Printer Setup Guide
            <FcBadge tone={completedCount === PRINTER_SETUP_CHECKLIST.length ? 'success' : 'neutral'}>
              {completedCount}/{PRINTER_SETUP_CHECKLIST.length}
            </FcBadge>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {activeTab === 'tutorial' ? (
            <div className="space-y-3">
              <div className="p-3.5 bg-fc-accentSubtle border border-fc-accentBorder rounded-fc-card flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-fc-textPrimary">
                    Interactive Spotlight Walkthrough
                  </div>
                  <div className="text-[11px] text-fc-textSecondary mt-0.5">
                    Step through every toolbar, slicer panel, and telemetry control in context.
                  </div>
                </div>
                <FcButton
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onStartTour();
                  }}
                >
                  Start guided tour
                </FcButton>
              </div>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <Box className="w-4 h-4 text-fc-accentBright" />
                  1. Prepare: Import &amp; Orient (incl. Place-on-Face)
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  Import <code className="font-mono text-fc-textPrimary">.stl</code>,{' '}
                  <code className="font-mono text-fc-textPrimary">.3mf</code>, or{' '}
                  <code className="font-mono text-fc-textPrimary">.obj</code> models via{' '}
                  <strong>File → Import</strong> or the 3D viewport toolbar. Use Move, Rotate,
                  and Scale tools to position parts on the plate, or select{' '}
                  <strong>Place on Face</strong> and click any flat polygon on your model to snap
                  that face flush onto the build plate for maximum first-layer contact.
                </p>
              </section>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <Sliders className="w-4 h-4 text-fc-accentBright" />
                  2. Slicing Settings
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  In the left sidebar of Prepare, verify your <strong>Printer</strong> hardware
                  card, choose a <strong>Filament</strong> profile (PLA, PETG, ABS, TPU), and
                  select a <strong>Process</strong> preset (0.08 mm Fine to 0.28 mm Draft). Toggle
                  Advanced mode to customize wall loops, infill density/pattern, tree supports, and
                  extrusion speeds, then click <strong>Slice plate</strong>.
                </p>
              </section>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <Layers className="w-4 h-4 text-fc-accentBright" />
                  3. Preview Layers &amp; Legend
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  After slicing, the <strong>Preview</strong> workspace renders your actual G-code
                  toolpaths in 3D. Drag the vertical <strong>Layer Slider</strong> to inspect
                  internal infill, bridges, and support interfaces layer by layer, and use the{' '}
                  <strong>Toolpath Legend</strong> to distinguish outer walls, inner walls, sparse
                  infill, and travel moves.
                </p>
              </section>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <Activity className="w-4 h-4 text-fc-accentBright" />
                  4. Device Monitoring &amp; Control
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  Open the <strong>Device</strong> tab to preheat the nozzle and bed, home axes
                  (<code className="font-mono text-fc-textPrimary">G28</code>), jog X/Y/Z/E, run{' '}
                  <code className="font-mono text-fc-textPrimary">G29</code> bed mesh calibration,
                  adjust live Z-offset babystepping, tune speed/flow/fan overrides, and send raw
                  Marlin G-code commands through the live console.
                </p>
              </section>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <ShieldCheck className="w-4 h-4 text-fc-accentBright" />
                  5. AI Guard Safety Interlock
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  Obico ONNX vision analyzes frames from your selected camera for{' '}
                  <strong>spaghetti</strong>, <strong>first-layer peeling</strong>,{' '}
                  <strong>nozzle blobs</strong>, and <strong>delamination</strong>. Exponential
                  moving average (EMA) risk smoothing prevents false alarms; when sustained high
                  risk is detected, SmartPrint AI automatically pauses the Marlin print job.
                </p>
              </section>

              <section className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fc-textPrimary">
                  <Palette className="w-4 h-4 text-fc-accentBright" />
                  6. Skins &amp; Appearance
                </div>
                <p className="text-[11px] text-fc-textSecondary leading-relaxed">
                  Click the <strong>Palette</strong> icon in the top bar to switch accent colors
                  (including custom hex), button shapes, card corner radii, and 3D viewport
                  lighting tone. The brand mark and UI controls update live.
                </p>
              </section>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between px-3 py-2 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card text-xs">
                <span className="text-fc-textSecondary">
                  Progress:{' '}
                  <strong className="text-fc-textPrimary fc-tabular">
                    {completedCount} / {PRINTER_SETUP_CHECKLIST.length}
                  </strong>{' '}
                  steps completed
                </span>
                <FcButton
                  variant="ghost"
                  size="xs"
                  onClick={() => setCheckedItems({})}
                  disabled={completedCount === 0}
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </FcButton>
              </div>

              <div className="space-y-2.5">
                {PRINTER_SETUP_CHECKLIST.map((item) => {
                  const isDone = Boolean(checkedItems[item.id]);
                  return (
                    <div
                      key={item.id}
                      className={[
                        'p-3.5 rounded-fc-card border transition-colors space-y-2',
                        isDone
                          ? 'bg-fc-success/5 border-fc-success/35'
                          : 'bg-fc-layer2 border-fc-borderSubtle',
                      ].join(' ')}
                    >
                      <div className="flex items-start gap-2.5">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isDone}
                          aria-label={`Mark "${item.title}" as done`}
                          onClick={() => toggleChecklistItem(item.id)}
                          className={[
                            'mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors',
                            isDone
                              ? 'bg-fc-success border-fc-success text-black'
                              : 'bg-fc-input border-fc-borderStrong hover:border-fc-accentBright',
                          ].join(' ')}
                        >
                          {isDone && <Check className="w-3 h-3 stroke-[3]" />}
                        </button>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div
                            onClick={() => toggleChecklistItem(item.id)}
                            className="cursor-pointer"
                          >
                            <div
                              className={[
                                'text-xs font-semibold',
                                isDone
                                  ? 'line-through text-fc-textMuted'
                                  : 'text-fc-textPrimary',
                              ].join(' ')}
                            >
                              {item.stepNumber}. {item.title}
                            </div>
                            <div className="text-[11px] text-fc-textSecondary">
                              {item.summary}
                            </div>
                          </div>

                          <ul className="text-[11px] text-fc-textMuted list-disc list-inside space-y-1 leading-relaxed">
                            {item.details.map((d, idx) => (
                              <li key={idx}>{d}</li>
                            ))}
                          </ul>

                          {item.commands && item.commands.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {item.commands.map((cmd) => (
                                <code
                                  key={cmd}
                                  className="px-1.5 py-0.5 bg-fc-input border border-fc-borderStrong rounded text-[10px] font-mono text-fc-accentBright"
                                >
                                  {cmd}
                                </code>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
