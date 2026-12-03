import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Layers,
  Loader2,
  Plug,
  Printer,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  VideoOff,
  XCircle,
} from 'lucide-react';
import {
  AppSettings,
  CameraInfo,
  PrinterConnectResponse,
  SerialPortInfo,
  SlicerPrinterProfile,
  connectPrinter,
  getAvailableCameras,
  getSerialPorts,
  getSlicerBrands,
  getSlicerPrinters,
  switchCamera,
  toggleAiGuard,
  updateAppSettings,
  SERIAL_BAUDRATES,
} from '../../api/appSettings';
import { LogoMark, LogoWordmark } from '../brand/Logo';
import { FcBadge, FcButton, FcSwitch } from '../ui/FcPrimitives';

export interface SetupWizardProps {
  open: boolean;
  initialSettings: AppSettings;
  initialBrands?: string[];
  initialCameras?: CameraInfo[];
  onComplete: (settings: AppSettings) => void;
}

type StepId = 'welcome' | 'connection' | 'printer' | 'camera' | 'ai' | 'finish';

interface WizardStepDef {
  id: StepId;
  label: string;
  subtitle: string;
}

const WIZARD_STEPS: WizardStepDef[] = [
  { id: 'welcome', label: 'Welcome', subtitle: 'Overview & workflow' },
  { id: 'connection', label: 'Connect Printer', subtitle: 'Serial USB or Simulator' },
  { id: 'printer', label: 'Printer Model', subtitle: 'Build volume & nozzle' },
  { id: 'camera', label: 'Camera', subtitle: 'Live stream source' },
  { id: 'ai', label: 'AI Guard', subtitle: 'Failure protection' },
  { id: 'finish', label: 'Finish', subtitle: 'Review & save' },
];

export const SetupWizard: React.FC<SetupWizardProps> = ({
  open,
  initialSettings,
  initialBrands = [],
  initialCameras = [],
  onComplete,
}) => {
  const [stepIndex, setStepIndex] = useState<number>(0);

  // Connection state
  const [connectionMode, setConnectionMode] = useState<'serial' | 'simulator'>(
    initialSettings.printer.connection || 'serial'
  );
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [loadingPorts, setLoadingPorts] = useState<boolean>(false);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [selectedPort, setSelectedPort] = useState<string>(initialSettings.printer.port || '');
  const [baudrate, setBaudrate] = useState<number>(initialSettings.printer.baudrate || 115200);
  const [autoConnect, setAutoConnect] = useState<boolean>(initialSettings.printer.auto_connect ?? true);
  const [testingConnection, setTestingConnection] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<PrinterConnectResponse | null>(null);
  const [configureLater, setConfigureLater] = useState<boolean>(false);

  // Printer model state
  const [brands, setBrands] = useState<string[]>(initialBrands);
  const [loadingBrands, setLoadingBrands] = useState<boolean>(false);
  const [selectedBrand, setSelectedBrand] = useState<string>(initialSettings.printer.brand || '');
  const [models, setModels] = useState<SlicerPrinterProfile[]>([]);
  const [loadingModels, setLoadingModels] = useState<boolean>(false);
  const [selectedModel, setSelectedModel] = useState<string>(initialSettings.printer.model || '');
  const [bedX, setBedX] = useState<number>(initialSettings.printer.bed_x || 220);
  const [bedY, setBedY] = useState<number>(initialSettings.printer.bed_y || 220);
  const [bedZ, setBedZ] = useState<number>(initialSettings.printer.bed_z || 250);
  const [nozzleDiameter, setNozzleDiameter] = useState<number>(
    initialSettings.printer.nozzle_diameter || 0.4
  );

  // Camera state
  const [cameras, setCameras] = useState<CameraInfo[]>(initialCameras);
  const [loadingCameras, setLoadingCameras] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [selectedCameraId, setSelectedCameraId] = useState<number | null>(
    initialSettings.camera.id ?? null
  );
  const [streamError, setStreamError] = useState<boolean>(false);

  // AI Guard state
  const [aiEnabled, setAiEnabled] = useState<boolean>(initialSettings.ai.enabled ?? true);
  const [togglingAi, setTogglingAi] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Finish / Save state
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const currentStep = WIZARD_STEPS[stepIndex];

  // Reset wizard state when opened
  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    setConnectionMode(initialSettings.printer.connection || 'serial');
    setSelectedPort(initialSettings.printer.port || '');
    setBaudrate(initialSettings.printer.baudrate || 115200);
    setAutoConnect(initialSettings.printer.auto_connect ?? true);
    setTestResult(null);
    setConfigureLater(false);
    setSelectedBrand(initialSettings.printer.brand || '');
    setSelectedModel(initialSettings.printer.model || '');
    setBedX(initialSettings.printer.bed_x || 220);
    setBedY(initialSettings.printer.bed_y || 220);
    setBedZ(initialSettings.printer.bed_z || 250);
    setNozzleDiameter(initialSettings.printer.nozzle_diameter || 0.4);
    setSelectedCameraId(initialSettings.camera.id ?? null);
    setAiEnabled(initialSettings.ai.enabled ?? true);
    setSaveError(null);
  }, [open, initialSettings]);

  const fetchPorts = useCallback(async () => {
    setLoadingPorts(true);
    setPortsError(null);
    setTestResult(null);
    try {
      const list = await getSerialPorts();
      setPorts(list);
      setSelectedPort((prev) => {
        if (prev && list.some((p) => p.device === prev)) return prev;
        return '';
      });
    } catch (err: any) {
      setPortsError(err?.message || 'Unable to query serial ports.');
    } finally {
      setLoadingPorts(false);
    }
  }, []);

  // Load serial ports when entering connection step
  useEffect(() => {
    if (!open || currentStep.id !== 'connection') return;
    void fetchPorts();
  }, [open, currentStep.id, fetchPorts]);

  // Load brands if not provided or empty when entering printer step
  useEffect(() => {
    if (!open || currentStep.id !== 'printer') return;
    if (brands.length > 0) return;
    let cancelled = false;
    setLoadingBrands(true);
    getSlicerBrands()
      .then((list) => {
        if (!cancelled) setBrands(list);
      })
      .catch(() => {
        // Keep empty list so user can see loading state or skip
      })
      .finally(() => {
        if (!cancelled) setLoadingBrands(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentStep.id, brands.length]);

  // Load models when brand changes
  useEffect(() => {
    if (!open || !selectedBrand) {
      setModels([]);
      return;
    }
    let cancelled = false;
    setLoadingModels(true);
    getSlicerPrinters(selectedBrand)
      .then((list) => {
        if (cancelled) return;
        setModels(list);
        if (list.length > 0) {
          const existing = list.find((m) => m.name === selectedModel || m.id === selectedModel);
          if (!existing) {
            const first = list[0];
            setSelectedModel(first.name);
            if (first.bed_x) setBedX(first.bed_x);
            if (first.bed_y) setBedY(first.bed_y);
            if (first.bed_z) setBedZ(first.bed_z);
            if (first.nozzle_diameter) setNozzleDiameter(first.nozzle_diameter);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedBrand]);

  // Load cameras when entering camera step
  useEffect(() => {
    if (!open || currentStep.id !== 'camera') return;
    let cancelled = false;
    setLoadingCameras(true);
    setCameraError(null);
    getAvailableCameras()
      .then((res) => {
        if (cancelled) return;
        setCameras(res.cameras);
      })
      .catch((err: any) => {
        if (!cancelled) setCameraError(err?.message || 'Unable to scan cameras.');
      })
      .finally(() => {
        if (!cancelled) setLoadingCameras(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentStep.id]);

  const handleTestConnection = async () => {
    if (testingConnection || connectionMode !== 'serial' || !ports.some((item) => item.device === selectedPort)) return;
    setTestingConnection(true);
    setTestResult(null);
    try {
      const res = await connectPrinter({
        port: selectedPort || undefined,
        baudrate,
        simulator: false,
      });
      setTestResult(res);
    } catch (err: any) {
      setTestResult({
        success: false,
        state: 'ERROR',
        port: selectedPort,
        baudrate,
        simulator: false,
        error: err?.message || 'Connection test failed',
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleBrandChange = (brand: string) => {
    setSelectedBrand(brand);
    setSelectedModel('');
  };

  const handleModelChange = (modelName: string) => {
    setSelectedModel(modelName);
    const match = models.find((m) => m.name === modelName || m.id === modelName);
    if (match) {
      if (typeof match.bed_x === 'number' && match.bed_x > 0) setBedX(match.bed_x);
      if (typeof match.bed_y === 'number' && match.bed_y > 0) setBedY(match.bed_y);
      if (typeof match.bed_z === 'number' && match.bed_z > 0) setBedZ(match.bed_z);
      if (typeof match.nozzle_diameter === 'number' && match.nozzle_diameter > 0) {
        setNozzleDiameter(match.nozzle_diameter);
      }
    }
  };

  const handleSelectCamera = async (camId: number | null) => {
    setSelectedCameraId(camId);
    setStreamError(false);
    if (camId !== null) {
      try {
        await switchCamera(camId);
      } catch (err: any) {
        setCameraError(err?.message || 'Failed to switch camera');
      }
    }
  };

  const handleToggleAi = async (enabled: boolean) => {
    setAiEnabled(enabled);
    setTogglingAi(true);
    setAiError(null);
    try {
      await toggleAiGuard(enabled);
    } catch (err: any) {
      setAiError(err?.message || 'Failed to update AI Guard state');
    } finally {
      setTogglingAi(false);
    }
  };

  const isNextDisabled = useMemo(() => {
    if (currentStep.id === 'connection') {
      if (testingConnection) return true;
      if (connectionMode === 'serial') {
        return !(testResult?.success || configureLater);
      }
      return false;
    }
    if (currentStep.id === 'printer') {
      return (
        !selectedBrand ||
        !selectedModel ||
        bedX <= 0 ||
        bedY <= 0 ||
        bedZ <= 0 ||
        nozzleDiameter <= 0
      );
    }
    return false;
  }, [
    currentStep.id,
    testingConnection,
    connectionMode,
    testResult,
    configureLater,
    selectedBrand,
    selectedModel,
    bedX,
    bedY,
    bedZ,
    nozzleDiameter,
  ]);

  const handleFinish = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await updateAppSettings({
        setup_completed: true,
        printer: {
          connection: connectionMode,
          port: connectionMode === 'serial' ? selectedPort || null : null,
          baudrate,
          auto_connect: autoConnect,
          brand: selectedBrand || null,
          model: selectedModel || null,
          bed_x: bedX,
          bed_y: bedY,
          bed_z: bedZ,
          nozzle_diameter: nozzleDiameter,
        },
        camera: {
          id: selectedCameraId,
        },
        ai: {
          enabled: aiEnabled,
        },
      });
      onComplete(saved);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const canSkipStep =
    currentStep.id === 'connection' ||
    currentStep.id === 'printer' ||
    currentStep.id === 'camera' ||
    currentStep.id === 'ai';

  return (
    <div
      data-testid="setup-wizard"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 select-none"
      role="dialog"
      aria-modal="true"
      aria-label="SmartPrint AI Setup Wizard"
    >
      <div className="w-full max-w-4xl h-[620px] max-h-[92vh] bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl flex overflow-hidden text-fc-textPrimary">
        {/* Left Step Rail */}
        <aside className="w-60 shrink-0 bg-fc-canvas border-r border-fc-borderSubtle p-5 flex flex-col justify-between">
          <div className="space-y-6">
            <div className="flex items-center gap-2.5">
              <LogoMark size={32} />
              <div>
                <div className="text-sm font-bold leading-tight">
                  SmartPrint <span style={{ color: 'var(--fc-accent-bright)' }}>AI</span>
                </div>
                <div className="text-[11px] text-fc-textMuted">Initial Setup Wizard</div>
              </div>
            </div>

            <nav aria-label="Setup steps" className="space-y-1.5">
              {WIZARD_STEPS.map((s, idx) => {
                const isActive = idx === stepIndex;
                const isDone = idx < stepIndex;
                return (
                  <div
                    key={s.id}
                    className={[
                      'flex items-center gap-2.5 px-2.5 py-2 rounded-fc-btn border transition-colors',
                      isActive
                        ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                        : isDone
                        ? 'bg-fc-layer1/60 border-fc-borderSubtle text-fc-textSecondary'
                        : 'bg-transparent border-transparent text-fc-textMuted',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 fc-tabular',
                        isActive
                          ? 'bg-fc-accent text-fc-accentFg'
                          : isDone
                          ? 'bg-fc-success/20 text-fc-success border border-fc-success/40'
                          : 'bg-fc-layer2 text-fc-textMuted border border-fc-borderStrong',
                      ].join(' ')}
                    >
                      {isDone ? <Check className="w-3 h-3" /> : idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{s.label}</div>
                      <div className="text-[10px] text-fc-textMuted truncate">{s.subtitle}</div>
                    </div>
                  </div>
                );
              })}
            </nav>
          </div>

          <div className="text-[11px] text-fc-textMuted border-t border-fc-borderSubtle pt-3">
            Step {stepIndex + 1} of {WIZARD_STEPS.length}
          </div>
        </aside>

        {/* Right Content Area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Step Body */}
          <div className="flex-1 overflow-y-auto p-6">
            {currentStep.id === 'welcome' && (
              <div data-testid="setup-step-welcome" className="space-y-5">
                <div className="flex items-center gap-3">
                  <LogoWordmark size={28} />
                  <FcBadge tone="accent">Marlin &amp; OrcaSlicer Ready</FcBadge>
                </div>

                <div>
                  <h2 className="text-lg font-semibold text-fc-textPrimary">
                    Welcome to SmartPrint AI
                  </h2>
                  <p className="text-xs text-fc-textSecondary mt-1 leading-relaxed">
                    Configure your 3D printer connection, hardware dimensions, camera feed, and
                    AI safety interlock in a few quick steps.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-2">
                    <div className="w-8 h-8 rounded-fc-btn bg-fc-accentSubtle border border-fc-accentBorder flex items-center justify-center text-fc-accentBright">
                      <Layers className="w-4 h-4" />
                    </div>
                    <div className="text-xs font-semibold text-fc-textPrimary">
                      Prepare &amp; Slice
                    </div>
                    <p className="text-[11px] text-fc-textMuted leading-relaxed">
                      Import STL, 3MF, or OBJ meshes, orient on the build plate, slice with
                      OrcaSlicer profiles, and inspect G-code toolpaths layer by layer.
                    </p>
                  </div>

                  <div className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-2">
                    <div className="w-8 h-8 rounded-fc-btn bg-fc-accentSubtle border border-fc-accentBorder flex items-center justify-center text-fc-accentBright">
                      <Printer className="w-4 h-4" />
                    </div>
                    <div className="text-xs font-semibold text-fc-textPrimary">
                      Monitor &amp; Control
                    </div>
                    <p className="text-[11px] text-fc-textMuted leading-relaxed">
                      Stream live nozzle and bed temperatures, jog axes, calibrate bed meshes, and
                      issue G-code commands directly to Marlin firmware.
                    </p>
                  </div>

                  <div className="p-3.5 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card space-y-2">
                    <div className="w-8 h-8 rounded-fc-btn bg-fc-accentSubtle border border-fc-accentBorder flex items-center justify-center text-fc-accentBright">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div className="text-xs font-semibold text-fc-textPrimary">
                      AI Failure Detection
                    </div>
                    <p className="text-[11px] text-fc-textMuted leading-relaxed">
                      Obico vision continuously watches your camera feed for spaghetti, peeling,
                      blobs, and delamination — automatically pausing failed prints.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {currentStep.id === 'connection' && (
              <div data-testid="setup-step-connection" className="space-y-4">
                <div>
                  <h2 className="text-lg font-semibold text-fc-textPrimary">Connect Printer</h2>
                  <p className="text-xs text-fc-textSecondary mt-1">
                    Choose how SmartPrint AI communicates with your Marlin controller.
                  </p>
                </div>

                {/* Radio options */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label
                    className={[
                      'flex items-start gap-3 p-3.5 rounded-fc-card border cursor-pointer transition-colors',
                      connectionMode === 'serial'
                        ? 'bg-fc-accentSubtle border-fc-accentBorder'
                        : 'bg-fc-layer2 border-fc-borderSubtle hover:border-fc-borderStrong',
                    ].join(' ')}
                  >
                    <input
                      type="radio"
                      name="printer-connection"
                      value="serial"
                      disabled={testingConnection}
                      checked={connectionMode === 'serial'}
                      onChange={() => {
                        setConnectionMode('serial');
                        setTestResult(null);
                      }}
                      className="mt-0.5 accent-[var(--fc-accent)]"
                    />
                    <div>
                      <div className="text-xs font-semibold text-fc-textPrimary flex items-center gap-1.5">
                        <Plug className="w-3.5 h-3.5 text-fc-accentBright" />
                        USB / Serial (real printer)
                      </div>
                      <div className="text-[11px] text-fc-textMuted mt-0.5">
                        Connect over COM / ttyUSB to a physical Marlin 3D printer.
                      </div>
                    </div>
                  </label>

                  <label
                    className={[
                      'flex items-start gap-3 p-3.5 rounded-fc-card border cursor-pointer transition-colors',
                      connectionMode === 'simulator'
                        ? 'bg-fc-accentSubtle border-fc-accentBorder'
                        : 'bg-fc-layer2 border-fc-borderSubtle hover:border-fc-borderStrong',
                    ].join(' ')}
                  >
                    <input
                      type="radio"
                      name="printer-connection"
                      value="simulator"
                      disabled={testingConnection}
                      checked={connectionMode === 'simulator'}
                      onChange={() => {
                        setConnectionMode('simulator');
                        setTestResult(null);
                      }}
                      className="mt-0.5 accent-[var(--fc-accent)]"
                    />
                    <div>
                      <div className="text-xs font-semibold text-fc-textPrimary flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5 text-fc-warning" />
                        Simulator (demo, no hardware)
                      </div>
                      <div className="text-[11px] text-fc-textMuted mt-0.5">
                        Run an in-memory Marlin emulator for testing without a printer.
                      </div>
                    </div>
                  </label>
                </div>

                {connectionMode === 'serial' ? (
                  <div className="space-y-3 p-4 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2 space-y-1">
                        <label
                          htmlFor="wizard-serial-port"
                          className="block text-[11px] font-medium text-fc-textSecondary"
                        >
                          Serial Port
                        </label>
                        <div className="flex items-center gap-2">
                          <select
                            id="wizard-serial-port"
                            value={selectedPort}
                            onChange={(e) => {
                              setSelectedPort(e.target.value);
                              setTestResult(null);
                            }}
                            disabled={loadingPorts || testingConnection || ports.length === 0}
                            className="flex-1 h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent disabled:opacity-50"
                          >
                            <option value="">{ports.length === 0 ? 'No serial ports detected' : 'Select the printer serial port'}</option>
                            {ports.map((p) => (
                                <option key={p.device} value={p.device}>
                                  {p.device}
                                  {p.description ? ` — ${p.description}` : ''}
                                </option>
                              ))}
                          </select>
                          <FcButton
                            variant="secondary"
                            size="sm"
                            onClick={() => void fetchPorts()}
                            disabled={loadingPorts || testingConnection}
                            title="Refresh serial ports"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${loadingPorts ? 'animate-spin' : ''}`}
                            />
                            Refresh
                          </FcButton>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="wizard-baudrate"
                          className="block text-[11px] font-medium text-fc-textSecondary"
                        >
                          Baud Rate
                        </label>
                        <select
                          id="wizard-baudrate"
                          value={baudrate}
                          disabled={testingConnection}
                          onChange={(e) => {
                            setBaudrate(Number(e.target.value));
                            setTestResult(null);
                          }}
                          className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent"
                        >
                          {SERIAL_BAUDRATES.map((b) => (
                            <option key={b} value={b}>
                              {b}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <p className="text-[11px] text-fc-textMuted leading-relaxed">Match the baud rate configured in Marlin firmware. Select the printer's USB port by its description; Bluetooth and Intel management ports are usually unrelated.</p>

                    {portsError && (
                      <div className="text-xs text-fc-danger bg-fc-danger/10 border border-fc-danger/40 rounded-fc-input px-3 py-2">
                        {portsError}
                      </div>
                    )}

                    {ports.length === 0 && !loadingPorts && (
                      <div className="p-3 bg-fc-canvas border border-fc-borderStrong rounded-fc-input space-y-1.5">
                        <div className="text-[11px] font-semibold text-fc-warning flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          No serial ports found — Troubleshooting tips:
                        </div>
                        <ul className="text-[11px] text-fc-textSecondary list-disc list-inside space-y-1">
                          <li>Verify your USB cable is data-capable (not charge-only).</li>
                          <li>
                            Install the CH340, CP210x, or FTDI USB-to-serial driver for your board.
                          </li>
                          <li>
                            Close other apps that lock the port (e.g., Cura, OctoPrint, Pronterface).
                          </li>
                          <li>Ensure your 3D printer mainboard is powered on.</li>
                        </ul>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <FcButton
                        variant="primary"
                        size="sm"
                        onClick={() => void handleTestConnection()}
                        disabled={testingConnection || loadingPorts || !ports.some((item) => item.device === selectedPort)}
                      >
                        {testingConnection ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Waiting for Marlin…
                          </>
                        ) : (
                          'Test connection'
                        )}
                      </FcButton>

                      <label className="inline-flex items-center gap-2 text-xs text-fc-textSecondary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={configureLater}
                          disabled={testingConnection}
                          onChange={(e) => setConfigureLater(e.target.checked)}
                          className="w-3.5 h-3.5 accent-[var(--fc-accent)] rounded"
                        />
                        <span>Configure later</span>
                      </label>
                    </div>

                    {testResult && (
                      <div
                        className={[
                          'flex items-start gap-2 px-3 py-2 rounded-fc-input border text-xs',
                          testResult.success
                            ? 'bg-fc-success/10 border-fc-success/40 text-fc-success'
                            : 'bg-fc-danger/10 border-fc-danger/40 text-fc-danger',
                        ].join(' ')}
                      >
                        {testResult.success ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-semibold">
                            {testResult.success
                              ? `Connected (${testResult.state})`
                              : `Connection failed (${testResult.state})`}
                          </div>
                          {testResult.error && (
                            <div className="text-[11px] opacity-90 mt-0.5">{testResult.error}</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-4 bg-fc-warning/15 border border-fc-warning/40 rounded-fc-card flex items-start gap-3 text-xs text-fc-warning">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-semibold">Simulator Mode Active</div>
                      <p className="text-[11px] text-fc-textPrimary/90 leading-relaxed">
                        All printer telemetry (nozzle/bed temperatures, axis coordinates, and print
                        progress) will be simulated locally. The workspace status bar will display an
                        amber <strong>SIMULATOR</strong> badge whenever simulated mode is active.
                      </p>
                    </div>
                  </div>
                )}

                <label className="inline-flex items-center gap-2 text-xs text-fc-textSecondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoConnect}
                    onChange={(e) => setAutoConnect(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[var(--fc-accent)] rounded"
                  />
                  <span>Automatically connect on startup</span>
                </label>
              </div>
            )}

            {currentStep.id === 'printer' && (
              <div data-testid="setup-step-printer" className="space-y-4">
                <div>
                  <h2 className="text-lg font-semibold text-fc-textPrimary">Printer Model</h2>
                  <p className="text-xs text-fc-textSecondary mt-1">
                    Select your machine profile or customize build volume and nozzle diameter.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-brand"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Manufacturer / Brand
                    </label>
                    <select
                      id="wizard-brand"
                      value={selectedBrand}
                      onChange={(e) => handleBrandChange(e.target.value)}
                      disabled={loadingBrands}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent"
                    >
                      <option value="">
                        {loadingBrands ? 'Loading brands…' : 'Select brand…'}
                      </option>
                      {brands.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-model"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Printer Model
                    </label>
                    <select
                      id="wizard-model"
                      value={selectedModel}
                      onChange={(e) => handleModelChange(e.target.value)}
                      disabled={!selectedBrand || loadingModels}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary focus:outline-none focus:border-fc-accent disabled:opacity-50"
                    >
                      <option value="">
                        {loadingModels
                          ? 'Loading models…'
                          : selectedBrand
                          ? 'Select model…'
                          : 'Choose brand first'}
                      </option>
                      {models.map((m) => (
                        <option key={m.id || m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-bed-x"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Bed X (mm)
                    </label>
                    <input
                      id="wizard-bed-x"
                      type="number"
                      min={50}
                      max={1000}
                      step={1}
                      value={bedX}
                      onChange={(e) => setBedX(Number(e.target.value) || 0)}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-bed-y"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Bed Y (mm)
                    </label>
                    <input
                      id="wizard-bed-y"
                      type="number"
                      min={50}
                      max={1000}
                      step={1}
                      value={bedY}
                      onChange={(e) => setBedY(Number(e.target.value) || 0)}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-bed-z"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Height Z (mm)
                    </label>
                    <input
                      id="wizard-bed-z"
                      type="number"
                      min={50}
                      max={1000}
                      step={1}
                      value={bedZ}
                      onChange={(e) => setBedZ(Number(e.target.value) || 0)}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="wizard-nozzle"
                      className="block text-[11px] font-medium text-fc-textSecondary"
                    >
                      Nozzle (mm)
                    </label>
                    <input
                      id="wizard-nozzle"
                      type="number"
                      min={0.1}
                      max={2.0}
                      step={0.05}
                      value={nozzleDiameter}
                      onChange={(e) => setNozzleDiameter(Number(e.target.value) || 0)}
                      className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2.5 text-xs text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent"
                    />
                  </div>
                </div>
              </div>
            )}

            {currentStep.id === 'camera' && (
              <div data-testid="setup-step-camera" className="space-y-4">
                <div>
                  <h2 className="text-lg font-semibold text-fc-textPrimary">Camera Selection</h2>
                  <p className="text-xs text-fc-textSecondary mt-1">
                    Choose a webcam for live print monitoring and AI Guard inspection.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-fc-textSecondary">
                        Available Sources
                      </span>
                      {loadingCameras && (
                        <Loader2 className="w-3.5 h-3.5 text-fc-accentBright animate-spin" />
                      )}
                    </div>

                    <div className="space-y-2">
                      {cameras.map((cam) => {
                        const active = selectedCameraId === cam.id;
                        return (
                          <button
                            key={cam.id}
                            type="button"
                            onClick={() => void handleSelectCamera(cam.id)}
                            className={[
                              'w-full flex items-center justify-between px-3 py-2.5 rounded-fc-btn border text-left text-xs transition-colors',
                              active
                                ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                                : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong',
                            ].join(' ')}
                          >
                            <span className="flex items-center gap-2 truncate">
                              <Camera className="w-3.5 h-3.5 text-fc-accentBright shrink-0" />
                              <span className="truncate font-medium">{cam.name}</span>
                            </span>
                            {active && <Check className="w-3.5 h-3.5 text-fc-accentBright shrink-0" />}
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        onClick={() => void handleSelectCamera(null)}
                        className={[
                          'w-full flex items-center justify-between px-3 py-2.5 rounded-fc-btn border text-left text-xs transition-colors',
                          selectedCameraId === null
                            ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                            : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong',
                        ].join(' ')}
                      >
                        <span className="flex items-center gap-2">
                          <VideoOff className="w-3.5 h-3.5 text-fc-textMuted shrink-0" />
                          <span className="font-medium">No camera</span>
                        </span>
                        {selectedCameraId === null && (
                          <Check className="w-3.5 h-3.5 text-fc-accentBright shrink-0" />
                        )}
                      </button>
                    </div>

                    {cameraError && (
                      <div className="text-[11px] text-fc-warning bg-fc-warning/10 border border-fc-warning/30 rounded-fc-input px-2.5 py-2">
                        {cameraError}
                      </div>
                    )}
                  </div>

                  {/* Live Camera Preview (mounted ONLY while this step is visible & camera selected) */}
                  <div className="bg-fc-canvas border border-fc-borderStrong rounded-fc-card overflow-hidden flex flex-col">
                    <div className="px-3 py-1.5 border-b border-fc-borderSubtle text-[11px] font-medium text-fc-textSecondary flex items-center justify-between">
                      <span>Live Stream Preview</span>
                      {selectedCameraId !== null && (
                        <span className="fc-tabular text-[10px] text-fc-accentBright">
                          CAM #{selectedCameraId}
                        </span>
                      )}
                    </div>
                    <div className="flex-1 min-h-[200px] flex items-center justify-center bg-fc-canvas">
                      {selectedCameraId === null ? (
                        <div className="text-center p-4 space-y-1.5 text-fc-textMuted">
                          <VideoOff className="w-6 h-6 mx-auto opacity-60" />
                          <div className="text-xs">No camera selected</div>
                        </div>
                      ) : streamError ? (
                        <div className="text-center p-4 space-y-1.5 text-fc-textMuted">
                          <AlertTriangle className="w-6 h-6 mx-auto text-fc-warning" />
                          <div className="text-xs">Stream unavailable for camera #{selectedCameraId}</div>
                        </div>
                      ) : (
                        <img
                          key={selectedCameraId}
                          src={`/api/ai/stream?cam=${encodeURIComponent(String(selectedCameraId))}`}
                          alt="Live camera preview"
                          onError={() => setStreamError(true)}
                          className="w-full h-full max-h-[240px] object-contain"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {currentStep.id === 'ai' && (
              <div data-testid="setup-step-ai" className="space-y-4">
                <div>
                  <h2 className="text-lg font-semibold text-fc-textPrimary">
                    AI Guard Protection
                  </h2>
                  <p className="text-xs text-fc-textSecondary mt-1">
                    Real-time computer vision monitors your print and triggers an automatic Marlin
                    pause if failure risk persists across consecutive inspection cycles.
                  </p>
                </div>

                <div className="p-4 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card flex items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-fc-textPrimary flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-fc-accentBright" />
                      Enable Obico AI Guard &amp; Auto-Pause Interlock
                    </div>
                    <div className="text-[11px] text-fc-textMuted">
                      Automatically pauses the active print when smoothed failure risk crosses the
                      safety threshold.
                    </div>
                  </div>
                  <FcSwitch
                    checked={aiEnabled}
                    disabled={togglingAi}
                    onChange={(val) => void handleToggleAi(val)}
                    label={aiEnabled ? 'Enabled' : 'Disabled'}
                  />
                </div>

                {aiError && (
                  <div className="text-xs text-fc-danger bg-fc-danger/10 border border-fc-danger/40 rounded-fc-input px-3 py-2">
                    {aiError}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-fc-textSecondary">
                    4 Monitored Failure Classes
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="p-3 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                      <div className="text-xs font-semibold text-fc-textPrimary">1. Spaghetti</div>
                      <p className="text-[11px] text-fc-textMuted mt-0.5">
                        Mid-air tangled extrusion caused by lost adhesion or shifted layers.
                      </p>
                    </div>
                    <div className="p-3 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                      <div className="text-xs font-semibold text-fc-textPrimary">
                        2. First-layer peeling
                      </div>
                      <p className="text-[11px] text-fc-textMuted mt-0.5">
                        Corners lifting, warping, or detaching from the build plate early.
                      </p>
                    </div>
                    <div className="p-3 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                      <div className="text-xs font-semibold text-fc-textPrimary">
                        3. Nozzle blob
                      </div>
                      <p className="text-[11px] text-fc-textMuted mt-0.5">
                        Molten filament pooling around the heater block and nozzle tip.
                      </p>
                    </div>
                    <div className="p-3 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card">
                      <div className="text-xs font-semibold text-fc-textPrimary">
                        4. Delamination
                      </div>
                      <p className="text-[11px] text-fc-textMuted mt-0.5">
                        Inter-layer splitting or separation during mid-print cooling.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {currentStep.id === 'finish' && (
              <div data-testid="setup-step-finish" className="space-y-4">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-fc-accentBright" />
                  <h2 className="text-lg font-semibold text-fc-textPrimary">Ready to Print</h2>
                </div>
                <p className="text-xs text-fc-textSecondary">
                  Review your configuration below and click Finish to save and launch the workspace.
                </p>

                <div className="divide-y divide-fc-borderSubtle bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card text-xs">
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">Connection Mode</span>
                    <span className="font-medium text-fc-textPrimary">
                      {connectionMode === 'simulator'
                        ? 'Simulator (Demo)'
                        : `USB / Serial (${selectedPort || 'Configure later'} @ ${baudrate})`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">Auto-connect on Startup</span>
                    <span className="font-medium text-fc-textPrimary">
                      {autoConnect ? 'Yes' : 'No'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">Printer Profile</span>
                    <span className="font-medium text-fc-textPrimary">
                      {selectedBrand && selectedModel
                        ? `${selectedBrand} — ${selectedModel}`
                        : 'Custom / Unselected'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">Build Volume &amp; Nozzle</span>
                    <span className="fc-tabular font-medium text-fc-textPrimary">
                      {bedX} × {bedY} × {bedZ} mm · Ø {nozzleDiameter} mm
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">Camera Source</span>
                    <span className="font-medium text-fc-textPrimary">
                      {selectedCameraId === null
                        ? 'No camera'
                        : cameras.find((c) => c.id === selectedCameraId)?.name ||
                          `Camera #${selectedCameraId}`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className="text-fc-textMuted">AI Guard</span>
                    <FcBadge tone={aiEnabled ? 'accent' : 'neutral'}>
                      {aiEnabled ? 'Enabled (Auto-Pause)' : 'Disabled'}
                    </FcBadge>
                  </div>
                </div>

                {saveError && (
                  <div className="text-xs text-fc-danger bg-fc-danger/10 border border-fc-danger/40 rounded-fc-input px-3 py-2">
                    {saveError}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer Navigation */}
          <div className="px-6 py-3.5 bg-fc-layer2/60 border-t border-fc-borderSubtle flex items-center justify-between gap-3">
            <div>
              {stepIndex > 0 && (
                <FcButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                  disabled={saving || testingConnection}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Back
                </FcButton>
              )}
            </div>

            <div className="flex items-center gap-2">
              {canSkipStep && (
                <FcButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setStepIndex((i) => Math.min(WIZARD_STEPS.length - 1, i + 1))}
                  disabled={saving || testingConnection}
                >
                  Skip step
                </FcButton>
              )}

              {currentStep.id === 'finish' ? (
                <FcButton
                  variant="primary"
                  size="sm"
                  onClick={() => void handleFinish()}
                  disabled={saving}
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Saving…
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Finish
                    </>
                  )}
                </FcButton>
              ) : (
                <FcButton
                  variant="primary"
                  size="sm"
                  onClick={() => setStepIndex((i) => Math.min(WIZARD_STEPS.length - 1, i + 1))}
                  disabled={isNextDisabled}
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </FcButton>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
