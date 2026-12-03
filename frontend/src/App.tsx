import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Terminal, X } from 'lucide-react';
import { Navbar, ActiveTab, type GcodeExportFormat } from './components/Navbar';
import { SlicerWorkspace } from './components/SlicerWorkspace';
import { PreviewWorkspace } from './components/PreviewWorkspace';
import { DeviceWorkspace } from './components/DeviceWorkspace';
import { PrinterConnectionDialog } from './components/PrinterConnectionDialog';
import { mergeSerialLogs } from './utils/serialMonitor';
import {
  SerialMonitor,
  SerialLogEntry,
  SerialStats,
} from './components/SerialMonitor';
import { SkinProvider } from './theme/skinStore';
import { SkinCustomizerDrawer } from './components/ui/SkinCustomizerDrawer';
import { LoadingScreen, LoadingBootMeta } from './components/onboarding/LoadingScreen';
import { SetupWizard } from './components/onboarding/SetupWizard';
import { GuidedTour } from './components/onboarding/GuidedTour';
import { HelpCenter } from './components/onboarding/HelpCenter';
import {
  AppSettings,
  CameraInfo,
  PrinterConnectResponse,
  getAppSettings,
  updateAppSettings,
} from './api/appSettings';

const AppContent: React.FC = () => {
  const isEmbeddedDeviceMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mode') === 'device';

  // Onboarding & Boot state
  const [bootReady, setBootReady] = useState<boolean>(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [bootBrands, setBootBrands] = useState<string[]>([]);
  const [bootCameras, setBootCameras] = useState<CameraInfo[]>([]);
  const [isWizardOpen, setIsWizardOpen] = useState<boolean>(false);
  const [isTourOpen, setIsTourOpen] = useState<boolean>(false);
  const [isHelpOpen, setIsHelpOpen] = useState<boolean>(false);
  const [connectionDialogOpen, setConnectionDialogOpen] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    isEmbeddedDeviceMode ? 'device' : 'slicer'
  );
  const [isSkinDrawerOpen, setIsSkinDrawerOpen] = useState<boolean>(false);
  const [printerState, setPrinterState] = useState<string>('CLOSED');
  const [isSimulator, setIsSimulator] = useState<boolean>(false);
  const [printerPort, setPrinterPort] = useState<string | null>(null);
  const [printerBaudrate, setPrinterBaudrate] = useState<number>(115200);
  const [temperatures, setTemperatures] = useState({
    tool0: { actual: 0.0, target: 0.0 },
    bed: { actual: 0.0, target: 0.0 },
  });
  const [position, setPosition] = useState({ x: 0.0, y: 0.0, z: 0.0, e: 0.0 });
  const [speedFactor, setSpeedFactor] = useState<number>(100);
  const [flowFactor, setFlowFactor] = useState<number>(100);
  const [zOffset, setZOffset] = useState<number>(0.0);
  const [fanSpeed, setFanSpeed] = useState<number>(0);
  const [bedMesh, setBedMesh] = useState<number[][]>([]);
  const [jobProgress, setJobProgress] = useState<any>({});
  const [aiStatus, setAiStatus] = useState<any>({
    enabled: true,
    risk: 0.0,
    raw_risk: 0.0,
    halted: false,
    detections: [],
  });
  const [sliceResult, setSliceResult] = useState<any | null>(null);
  const [previewPlate, setPreviewPlate] = useState<any | null>(null);
  const [activePreparePlateId, setActivePreparePlateId] = useState(1);
  const gcodeInputRef = useRef<HTMLInputElement>(null);
  const [activeModelName, setActiveModelName] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [serialLogs, setSerialLogs] = useState<SerialLogEntry[]>([]);
  const [serialErrors, setSerialErrors] = useState<SerialLogEntry[]>([]);
  const [serialStats, setSerialStats] = useState<SerialStats | null>(null);
  const [isSerialMonitorOpen, setIsSerialMonitorOpen] = useState<boolean>(false);
  const [isSlicing, setIsSlicing] = useState<boolean>(false);
  const isSlicingRef = useRef(false);
  const [sliceRequest, setSliceRequest] = useState<number>(0);
  const [sliceScope, setSliceScope] = useState<'plate' | 'all'>('plate');

  const wsRef = useRef<WebSocket | null>(null);
  const lastUpdateRef = useRef<number>(0);
  const activeTabRef = useRef<ActiveTab>(activeTab);
  activeTabRef.current = activeTab;
  const serialOpenRef = useRef<boolean>(isSerialMonitorOpen);
  serialOpenRef.current = isSerialMonitorOpen;

  const exportAfterSliceRef = useRef<boolean>(false);
  const exportFormatRef = useRef<GcodeExportFormat>('portable');
  const importGenerationRef = useRef(0);
  const sliceImportGenerationRef = useRef(0);

  const handleBootReady = useCallback(
    (settings: AppSettings, meta?: LoadingBootMeta) => {
      setAppSettings(settings);
      if (meta?.brands) setBootBrands(meta.brands);
      if (meta?.cameras) setBootCameras(meta.cameras);
      if (meta?.status) {
        if (meta.status.printer_state) setPrinterState(meta.status.printer_state);
        if (typeof meta.status.simulator === 'boolean') setIsSimulator(meta.status.simulator);
        if (meta.status.port !== undefined) setPrinterPort(meta.status.port);
      } else {
        setIsSimulator(settings.printer.connection === 'simulator');
        setPrinterPort(settings.printer.port ?? null);
      }
      if (typeof settings.printer.baudrate === 'number') {
        setPrinterBaudrate(settings.printer.baudrate);
      }

      if (!isEmbeddedDeviceMode) {
        if (!settings.setup_completed) {
          setIsWizardOpen(true);
        } else if (!settings.tutorial_completed) {
          setIsTourOpen(true);
        }
      }

      setBootReady(true);
    },
    [isEmbeddedDeviceMode]
  );

  // Initialize WebSocket telemetry connection (after boot, guarded against unmount leak)
  useEffect(() => {
    if (!bootReady) return;

    let unmounted = false;
    let reconnectTimer: number | null = null;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    const connectWs = () => {
      if (unmounted) return;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        if (unmounted) return;
        try {
          const now = Date.now();
          const isBackgroundTab =
            (activeTabRef.current === 'slicer' || activeTabRef.current === 'preview') &&
            !serialOpenRef.current;
          const data = JSON.parse(event.data);
          // Serial packets are deltas: dropping a packet here permanently loses logs.
          // Only the heavier telemetry updates may be throttled on viewport tabs.
          const updateTelemetry = !isBackgroundTab || now - lastUpdateRef.current >= 1500;
          if (updateTelemetry) lastUpdateRef.current = now;
          if (data.printer && updateTelemetry) {
            setPrinterState(data.printer.state);
            setTemperatures(data.printer.temperatures);
            setPosition(data.printer.position);
            setJobProgress(data.printer.job);
            if (typeof data.printer.simulator === 'boolean') {
              setIsSimulator(data.printer.simulator);
            }
            if (data.printer.port !== undefined) {
              setPrinterPort(data.printer.port);
            }
            if (typeof data.printer.baudrate === 'number') {
              setPrinterBaudrate(data.printer.baudrate);
            }
            if (data.printer.speed_factor !== undefined) setSpeedFactor(data.printer.speed_factor);
            if (data.printer.flow_factor !== undefined) setFlowFactor(data.printer.flow_factor);
            if (data.printer.z_offset !== undefined) setZOffset(data.printer.z_offset);
            if (data.printer.fan_speed !== undefined) setFanSpeed(data.printer.fan_speed);
            if (data.printer.bed_mesh) setBedMesh(data.printer.bed_mesh);
          }
          if (data.ai && updateTelemetry) {
            setAiStatus(data.ai);
          }
          if (data.serial) {
            if (Array.isArray(data.serial.logs) && data.serial.logs.length > 0) {
              setSerialLogs((prev) => mergeSerialLogs(prev, data.serial.logs));
            }
            if (Array.isArray(data.serial.errors)) {
              setSerialErrors((data.serial.errors as SerialLogEntry[]).slice(-200));
            }
            if (data.serial.stats) {
              setSerialStats(data.serial.stats as SerialStats);
            }
          }
        } catch (e) {
          console.error('WebSocket parse error', e);
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        reconnectTimer = window.setTimeout(connectWs, 2000);
      };
    };

    connectWs();
    return () => {
      unmounted = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [bootReady]);

  // Hydrate serial logs from REST whenever Device tab is active or Serial Monitor drawer opens
  useEffect(() => {
    if (!bootReady) return;
    if (activeTab !== 'device' && !isSerialMonitorOpen) return;

    let cancelled = false;
    fetch('/api/serial/logs?limit=500')
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        if (Array.isArray(payload.logs)) {
          setSerialLogs((prev) => mergeSerialLogs(prev, payload.logs));
        }
        if (Array.isArray(payload.errors)) {
          setSerialErrors((payload.errors as SerialLogEntry[]).slice(-200));
        }
        if (payload.stats) {
          setSerialStats(payload.stats as SerialStats);
        }
      })
      .catch((err) => console.error('Failed to hydrate serial logs', err));

    return () => {
      cancelled = true;
    };
  }, [bootReady, activeTab, isSerialMonitorOpen]);

  // Close Serial Monitor modal on Escape
  useEffect(() => {
    if (!isSerialMonitorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsSerialMonitorOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSerialMonitorOpen]);

  const handleSaveProject = useCallback(() => {
    window.dispatchEvent(new CustomEvent('smartprint:save-project'));
  }, []);

  // Keyboard shortcut listener (Save)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveProject();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSaveProject]);

  // Handlers
  const handleNavigateToPreview = useCallback(() => {
    if (sliceImportGenerationRef.current === importGenerationRef.current) setActiveTab('preview');
  }, []);
  const handleNavigateToDevice = useCallback(() => setActiveTab('device'), []);

  const handleConnect = useCallback(() => setConnectionDialogOpen(true), []);

  const handleConnected = useCallback((res: PrinterConnectResponse) => {
    if (res.state) setPrinterState(res.state);
    if (typeof res.simulator === 'boolean') setIsSimulator(res.simulator);
    if (res.port !== undefined) setPrinterPort(res.port ?? null);
    if (typeof res.baudrate === 'number') setPrinterBaudrate(res.baudrate);
    setAppError(null);
    void getAppSettings().then(setAppSettings).catch(() => { /* Connection is already confirmed. */ });
  }, []);

  const printerAction = useCallback(async (path: string, payload?: object, signal?: AbortSignal) => {
    try {
      const response = await fetch(path, {
        method: 'POST',
        ...(signal ? { signal } : {}),
        ...(payload === undefined ? {} : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || data.success === false) {
        const detail = data?.detail || data?.error;
        throw new Error(typeof detail === 'string' ? detail : `Request failed (HTTP ${response.status}).`);
      }
      setAppError(null);
      return data;
    } catch (error) {
      const message = signal?.aborted ? 'Temperature request timed out. Check the connection and live target before retrying.'
        : error instanceof Error ? error.message : 'The printer request failed.';
      setAppError(message);
      setLogs((previous) => [...previous.slice(-199), `ERROR: ${message}`]);
      return null;
    }
  }, []);

  const handleClearSerialLogs = useCallback(async () => {
      const data = await printerAction('/api/serial/logs/clear');
      if (!data) return false;
      setSerialLogs([]);
      setSerialErrors([]);
      setLogs([]);
      if (data?.stats) {
        setSerialStats(data.stats as SerialStats);
      }
      return true;
  }, [printerAction]);

  const handleDisconnect = useCallback(async () => {
    if (await printerAction('/api/printer/disconnect')) setPrinterState('CLOSED');
  }, [printerAction]);

  const handlePause = useCallback(async () => {
    await printerAction('/api/printer/pause');
  }, [printerAction]);

  const handleResume = useCallback(async () => {
    await printerAction('/api/printer/resume');
  }, [printerAction]);

  const handleCancel = useCallback(async () => {
    await printerAction('/api/printer/cancel');
  }, [printerAction]);

  const handleEmergencyStop = useCallback(async () => {
    await printerAction('/api/printer/emergency_stop');
  }, [printerAction]);

  const handleJog = useCallback(async (x?: number, y?: number, z?: number, e?: number) => {
    await printerAction('/api/printer/jog', { x, y, z, e });
  }, [printerAction]);

  const handleHome = useCallback(async (axis?: string) => {
    await printerAction(`/api/printer/home?axes=${encodeURIComponent(axis || '')}`);
  }, [printerAction]);

  const handleExtrude = useCallback(async (amount: number) => {
    await printerAction('/api/printer/jog', { e: amount, speed: 300 });
  }, [printerAction]);

  const handleChangeFilament = useCallback(async () => {
    await printerAction('/api/printer/filament/change');
  }, [printerAction]);

  const handleSetTemperature = useCallback(async (tool0?: number, bed?: number) => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    try {
      return Boolean(await printerAction('/api/printer/temperature', { tool0, bed }, controller.signal));
    } finally {
      window.clearTimeout(timer);
    }
  }, [printerAction]);

  const handleSetSpeed = useCallback(async (speed: number) => {
    await printerAction('/api/printer/speed', { speed });
  }, [printerAction]);

  const handleSetFlow = useCallback(async (flow: number) => {
    await printerAction('/api/printer/flow', { flow });
  }, [printerAction]);

  const handleSetBabystep = useCallback(async (offset: number) => {
    await printerAction('/api/printer/babystep', { offset });
  }, [printerAction]);

  const handleSetFan = useCallback(async (fan_speed: number) => {
    await printerAction('/api/printer/fan', { fan_speed });
  }, [printerAction]);

  const handleCalibrateMesh = useCallback(async () => {
    await printerAction('/api/printer/bed_mesh/calibrate');
  }, [printerAction]);

  const handleSendCommand = useCallback(async (cmd: string) => {
    return Boolean(await printerAction('/api/printer/command', { command: cmd }));
  }, [printerAction]);

  const handleToggleAi = useCallback(async (enabled: boolean) => {
    await printerAction(`/api/ai/toggle?enabled=${enabled}`);
  }, [printerAction]);

  const handleSendToPrinter = useCallback(async (filename: string) => {
    if (await printerAction(`/api/files/print/${encodeURIComponent(filename)}`)) {
      setActiveTab('device');
    }
  }, [printerAction]);

  const handleModelChange = useCallback((model: string | null) => {
    setActiveModelName(model);
  }, []);

  const handleImportFiles = useCallback(async (files: File[]) => {
    if (isSlicingRef.current) return;
    if (!files.length) return;
    const generation = ++importGenerationRef.current;
    exportAfterSliceRef.current = false;
    const gcodeFiles = files.filter(file => /\.(gcode|gco|g)$/i.test(file.name));
    if (gcodeFiles.length) {
      if (files.length !== 1) {
        setAppError('Open one G-code file at a time, separately from model files.');
        return;
      }
      try {
        const body = new FormData();
        body.append('file', gcodeFiles[0]);
        const uploaded = await fetch('/api/files/upload', { method: 'POST', body });
        const asset = await uploaded.json();
        if (generation !== importGenerationRef.current) return;
        if (!uploaded.ok || !asset.filename) throw new Error(asset.detail || 'Unable to upload G-code.');
        const response = await fetch(`/api/files/preview/${encodeURIComponent(asset.filename)}`);
        const result = await response.json();
        if (generation !== importGenerationRef.current) return;
        if (!response.ok || !result.success) throw new Error(result.detail || 'Unable to preview G-code.');
        setPreviewPlate(null);
        setSliceResult({ ...result, imported_gcode: true });
        setActiveTab('preview');
        setAppError(null);
      } catch (error) {
        if (generation !== importGenerationRef.current) return;
        setAppError(error instanceof Error ? error.message : 'Unable to open G-code.');
      }
      return;
    }
    setActiveTab('slicer');
    setSliceResult(null);
    setPreviewPlate(null);
    window.dispatchEvent(new CustomEvent('smartprint:import-files', { detail: { files } }));
  }, []);

  const handleLoadModel = useCallback((name: string) => {
    if (isSlicingRef.current) return;
    importGenerationRef.current++;
    exportAfterSliceRef.current = false;
    setActiveTab('slicer');
    setSliceResult(null);
    setPreviewPlate(null);
    window.dispatchEvent(new CustomEvent('smartprint:load-model', { detail: { name } }));
  }, []);

  useEffect(() => {
    const openGcode = () => gcodeInputRef.current?.click();
    window.addEventListener('smartprint:open-gcode', openGcode);
    return () => window.removeEventListener('smartprint:open-gcode', openGcode);
  }, []);

  useEffect(() => {
    if (!bootReady) return;
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    const importDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      handleImportFiles(Array.from(event.dataTransfer.files));
    };
    window.addEventListener('dragover', preventFileNavigation);
    window.addEventListener('drop', importDrop);
    return () => {
      window.removeEventListener('dragover', preventFileNavigation);
      window.removeEventListener('drop', importDrop);
    };
  }, [bootReady, handleImportFiles]);

  const handleSlicePlate = useCallback(() => {
    importGenerationRef.current++;
    exportAfterSliceRef.current = false;
    setSliceScope('plate');
    setSliceRequest((prev) => prev + 1);
  }, []);
  const handleSliceAll = useCallback(() => {
    importGenerationRef.current++;
    exportAfterSliceRef.current = false;
    setSliceScope('all');
    setSliceRequest((prev) => prev + 1);
  }, []);
  const handleSceneRevision = useCallback(() => {
    importGenerationRef.current++;
    exportAfterSliceRef.current = false;
    setSliceResult(null);
    setPreviewPlate(null);
  }, []);
  const handleSlicingStateChange = useCallback((slicing: boolean) => {
    isSlicingRef.current = slicing;
    setIsSlicing(slicing);
    if (slicing) sliceImportGenerationRef.current = importGenerationRef.current;
    else exportAfterSliceRef.current = false;
  }, []);
  const selectedOutput = activeTab === 'slicer'
    ? (sliceResult?.plate_results?.find((result: any) => result.plate_id === activePreparePlateId) ||
       (sliceResult?.plate_id === activePreparePlateId ? sliceResult : null))
    : (previewPlate || sliceResult);
  const handleExportPrusaGcode = useCallback(async (filename: string, format: 'portable' | 'prusa' = 'prusa') => {
    setExportNotice(null);
    try {
      const encoded = encodeURIComponent(filename);
      const response = await fetch(format === 'portable'
        ? `/api/files/export-info/${encoded}?format=portable`
        : `/api/files/prusa-compatibility/${encoded}`);
      const data = await response.json();
      if (!response.ok || !data.success || typeof data.filename !== 'string') {
        throw new Error(data.detail || 'Viewer metadata is unavailable for this file. Use Export original G-code (raw) to retain the original source.');
      }
      const link = document.createElement('a');
      link.href = `/api/files/download/${encoded}?format=${format}`;
      link.download = data.filename;
      link.click();
      setAppError(null);
      const warnings = Array.isArray(data.warnings)
        ? data.warnings.filter((warning: unknown): warning is string => typeof warning === 'string')
        : [];
      setExportNotice([format === 'portable'
        ? 'G-code exported with viewer metadata. Motion and extrusion commands are unchanged.'
        : 'Prusa-compatible G-code exported. Motion and extrusion commands are unchanged.', ...warnings].join(' '));
    } catch (error) {
      setAppError(error instanceof Error ? error.message : 'G-code export failed.');
    }
  }, []);

  const handleExportGcode = useCallback((format: GcodeExportFormat = 'portable') => {
    if (isSlicingRef.current) return;
    importGenerationRef.current++;
    exportAfterSliceRef.current = false;
    exportFormatRef.current = format;
    const selectedResult = selectedOutput;
    if (selectedResult?.filename) {
      if (format !== 'native') {
        void handleExportPrusaGcode(selectedResult.filename, format);
        return;
      }
      const link = document.createElement('a');
      link.href = `/api/files/download/${encodeURIComponent(selectedResult.filename)}?format=native`;
      link.download = selectedResult.filename;
      link.click();
    } else {
      exportAfterSliceRef.current = true;
      setSliceScope('plate');
      setSliceRequest((prev) => prev + 1);
    }
  }, [selectedOutput, handleExportPrusaGcode]);

  useEffect(() => {
    const onPlateSelected = (event: Event) => {
      setPreviewPlate((event as CustomEvent<{result:any}>).detail?.result || null);
    };
    window.addEventListener('smartprint:preview-plate-selected', onPlateSelected);
    return () => window.removeEventListener('smartprint:preview-plate-selected', onPlateSelected);
  }, []);

  const handleSliceSuccess = useCallback((result: any) => {
    if (sliceImportGenerationRef.current !== importGenerationRef.current) return;
    setPreviewPlate(null);
    setSliceResult(result);
    if (exportAfterSliceRef.current) {
      exportAfterSliceRef.current = false;
      if (result?.filename) {
        if (exportFormatRef.current !== 'native') {
          void handleExportPrusaGcode(result.filename, exportFormatRef.current);
          return;
        }
        const link = document.createElement('a');
        link.href = `/api/files/download/${encodeURIComponent(result.filename)}?format=native`;
        link.download = result.filename;
        link.click();
      }
    }
  }, [handleExportPrusaGcode]);

  const handleWizardComplete = useCallback((saved: AppSettings) => {
    setAppSettings(saved);
    setIsSimulator(saved.printer.connection === 'simulator');
    setPrinterPort(saved.printer.port ?? null);
    if (typeof saved.printer.baudrate === 'number') {
      setPrinterBaudrate(saved.printer.baudrate);
    }
    setIsWizardOpen(false);
    if (!saved.tutorial_completed) {
      setIsTourOpen(true);
    }
  }, []);

  const handleTourClose = useCallback(async () => {
    setIsTourOpen(false);
    if (appSettings && !appSettings.tutorial_completed) {
      try {
        const updated = await updateAppSettings({ tutorial_completed: true });
        setAppSettings(updated);
      } catch {
        setAppSettings((prev) => (prev ? { ...prev, tutorial_completed: true } : prev));
      }
    }
  }, [appSettings]);

  if (!bootReady) {
    return <LoadingScreen onReady={handleBootReady} />;
  }

  const aiRiskPct = Math.round((aiStatus?.risk || 0) * 100);

  return (
    <div className="min-h-screen bg-fc-canvas text-fc-textPrimary flex flex-col font-sans select-none">
      {isEmbeddedDeviceMode ? (
        <header className="bg-fc-layer1 border-b border-fc-borderSubtle px-4 py-2 flex items-center justify-between text-xs text-fc-textPrimary select-none shadow-md">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 font-bold text-fc-accentBright">
              <span className="w-2.5 h-2.5 rounded-full bg-fc-accent animate-pulse"></span>
              <span className="text-sm font-semibold tracking-wide">
                Smart AI Print Studio • Marlin Device
              </span>
            </div>
            <div className="flex items-center gap-3 fc-tabular text-[11px] bg-fc-layer2 px-3 py-1 rounded-fc-btn border border-fc-borderStrong text-fc-textSecondary">
              <span>
                NOZ:{' '}
                <strong className="text-fc-textPrimary">
                  {temperatures.tool0.actual.toFixed(1)}°C
                </strong>{' '}
                / {temperatures.tool0.target.toFixed(0)}°C
              </span>
              <span className="text-fc-borderStrong">|</span>
              <span>
                BED:{' '}
                <strong className="text-fc-textPrimary">
                  {temperatures.bed.actual.toFixed(1)}°C
                </strong>{' '}
                / {temperatures.bed.target.toFixed(0)}°C
              </span>
              <span className="text-fc-borderStrong">|</span>
              <span>
                STATE:{' '}
                <strong
                  className={
                    printerState === 'OPERATIONAL' || printerState === 'PRINTING'
                      ? 'text-fc-success'
                      : 'text-fc-warning'
                  }
                >
                  {printerState}
                </strong>
                {isSimulator && (
                  <span className="ml-1.5 px-1 py-0.2 rounded bg-fc-warning/20 border border-fc-warning/50 text-fc-warning text-[9px] font-bold">
                    SIMULATOR
                  </span>
                )}
              </span>
              <span className="text-fc-borderStrong">|</span>
              <span>
                AI GUARD:{' '}
                <strong
                  className={
                    aiStatus.enabled
                      ? aiStatus.risk > 0.6
                        ? 'text-fc-danger'
                        : 'text-fc-accentBright'
                      : 'text-fc-textMuted'
                  }
                >
                  {aiStatus.enabled
                    ? aiStatus.risk > 0.6
                      ? `ALERT (${aiRiskPct}%)`
                      : `ACTIVE (${aiRiskPct}%)`
                    : 'DISABLED'}
                </strong>
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsSerialMonitorOpen(true)}
              title="Open Live Serial Monitor & Printer Diagnostics"
              className="px-2.5 py-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs cursor-pointer transition-colors flex items-center gap-1.5"
            >
              <Terminal className="w-3.5 h-3.5 text-fc-accentBright" />
              <span>Serial</span>
              {(serialStats?.error_count || 0) > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-rose-500/25 border border-rose-500/60 text-rose-300 text-[10px] font-bold fc-tabular">
                  {serialStats?.error_count}
                </span>
              )}
            </button>
            {printerState === 'CLOSED' || printerState === 'DISCONNECTED' || printerState === 'ERROR' ? (
              <button
                onClick={handleConnect}
                className="px-3 py-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-xs font-semibold cursor-pointer shadow-xs transition-colors"
              >
                Connect Marlin
              </button>
            ) : (
              <button
                onClick={handleDisconnect}
                disabled={printerState === 'CONNECTING'}
                className="px-3 py-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary rounded-fc-btn text-xs cursor-pointer transition-colors"
              >
                {printerState === 'CONNECTING' ? 'Connecting…' : 'Disconnect'}
              </button>
            )}
            <button
              onClick={handleEmergencyStop}
              className="px-3 py-1 bg-fc-danger hover:opacity-90 text-white rounded-fc-btn text-xs font-bold cursor-pointer shadow-xs transition-opacity"
              title="M112 Emergency Stop"
            >
              M112 STOP
            </button>
          </div>
        </header>
      ) : (
        <Navbar
          activeTab={activeTab}
          onTabChange={setActiveTab}
          printerState={printerState}
          simulator={isSimulator}
          port={printerPort}
          temperatures={temperatures}
          job={jobProgress}
          aiStatus={aiStatus}
          activeModelName={activeTab === 'preview' && sliceResult?.imported_gcode ? sliceResult.filename : activeModelName}
          onConnect={handleConnect}
          onDisconnect={handleDisconnect}
          onPause={handlePause}
          onResume={handleResume}
          onCancel={handleCancel}
          onEmergencyStop={handleEmergencyStop}
          onLoadModel={handleLoadModel}
          onImportFiles={handleImportFiles}
          onSlicePlate={handleSlicePlate}
          onSliceAll={handleSliceAll}
          onExportGcode={handleExportGcode}
          onSendToPrinter={() => {
            const selectedResult = selectedOutput;
            if (selectedResult?.filename) {
              handleSendToPrinter(selectedResult.filename);
            } else {
              setActiveTab('slicer');
            }
          }}
          onSaveProject={handleSaveProject}
          onOpenSkinCustomizer={() => setIsSkinDrawerOpen(true)}
          onOpenHelp={() => setIsHelpOpen(true)}
          onOpenSerialMonitor={() => setIsSerialMonitorOpen(true)}
          serialErrorCount={serialStats?.error_count || 0}
          lastResponseMs={serialStats?.last_response_ms ?? null}
          isSlicing={isSlicing}
        />
      )}

      {appError && (
        <div role="alert" className="fixed top-20 right-4 z-[100] max-w-xl flex items-center justify-between gap-3 px-4 py-2 bg-fc-layer2 border border-fc-danger rounded-fc-card shadow-lg text-fc-danger text-sm">
          <span>{appError}</span>
          <button type="button" aria-label="Dismiss application error" onClick={() => setAppError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {!appError && exportNotice && (
        <div role="status" aria-label="G-code export notice" className="fixed top-20 right-4 z-[100] max-w-xl flex items-start gap-3 px-4 py-3 bg-fc-layer2 border border-fc-warning rounded-fc-card shadow-lg text-fc-textPrimary text-sm">
          <span className="max-h-48 overflow-auto">{exportNotice}</span>
          <button type="button" aria-label="Dismiss export notice" onClick={() => setExportNotice(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      <PrinterConnectionDialog
        open={connectionDialogOpen}
        onClose={() => setConnectionDialogOpen(false)}
        onConnected={handleConnected}
      />

      <input ref={gcodeInputRef} type="file" accept=".gcode,.gco,.g"
        aria-label="Open G-code file" data-testid="gcode-file-input" className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = '';
          void handleImportFiles(files);
        }} />

      {/* Main Workspaces (Preserved in DOM to prevent WebGL teardown and context loss) */}
      <div className="flex-1 flex flex-col relative overflow-hidden">
        <div className={activeTab === 'slicer' ? 'flex-1 flex flex-col h-full' : 'hidden'}>
          <SlicerWorkspace
            isActive={activeTab === 'slicer'}
            onActivePlateChange={setActivePreparePlateId}
            activeModelName={activeModelName}
            onModelChange={handleModelChange}
            onSliceSuccess={handleSliceSuccess}
            onNavigateToPreview={handleNavigateToPreview}
            onNavigateToDevice={handleNavigateToDevice}
            sliceRequest={sliceRequest}
            sliceScope={sliceScope}
            onSceneRevision={handleSceneRevision}
            onSlicingStateChange={handleSlicingStateChange}
            printerProfile={appSettings?.printer}
          />
        </div>

        <div className={activeTab === 'preview' ? 'flex-1 flex flex-col h-full' : 'hidden'}>
          <PreviewWorkspace
            isActive={activeTab === 'preview'}
            sliceResult={sliceResult}
            onSendToPrinter={handleSendToPrinter}
          />
        </div>

        <div className={activeTab === 'device' ? 'flex-1 flex flex-col h-full' : 'hidden'}>
          <DeviceWorkspace
            isActive={activeTab === 'device'}
            simulator={isSimulator}
            printerState={printerState}
            temperatures={temperatures}
            position={position}
            job={jobProgress}
            speedFactor={speedFactor}
            flowFactor={flowFactor}
            zOffset={zOffset}
            fanSpeed={fanSpeed}
            bedMesh={bedMesh}
            aiStatus={aiStatus}
            logs={logs}
            serialLogs={serialLogs}
            serialErrors={serialErrors}
            serialStats={serialStats}
            onClearSerialLogs={handleClearSerialLogs}
            printerPort={printerPort}
            printerBaudrate={printerBaudrate}
            onJog={handleJog}
            onExtrude={handleExtrude}
            onChangeFilament={handleChangeFilament}
            onHome={handleHome}
            onSetTemperature={handleSetTemperature}
            onSetSpeed={handleSetSpeed}
            onSetFlow={handleSetFlow}
            onSetBabystep={handleSetBabystep}
            onSetFan={handleSetFan}
            onCalibrateMesh={handleCalibrateMesh}
            onSendCommand={handleSendCommand}
            onToggleAi={handleToggleAi}
          />
        </div>
      </div>

      <SkinCustomizerDrawer
        open={isSkinDrawerOpen}
        onClose={() => setIsSkinDrawerOpen(false)}
      />

      <HelpCenter
        open={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
        onStartTour={() => setIsTourOpen(true)}
        onRerunWizard={() => setIsWizardOpen(true)}
      />

      {appSettings && (
        <SetupWizard
          open={isWizardOpen}
          initialSettings={appSettings}
          initialBrands={bootBrands}
          initialCameras={bootCameras}
          onComplete={handleWizardComplete}
        />
      )}

      <GuidedTour
        open={isTourOpen && !isWizardOpen}
        onRequestTab={(tab) => setActiveTab(tab)}
        onFinish={() => void handleTourClose()}
        onSkip={() => void handleTourClose()}
      />

      {isSerialMonitorOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setIsSerialMonitorOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Live Marlin Serial Monitor"
        >
          <div
            className="w-full max-w-6xl max-h-[92vh] overflow-y-auto shadow-2xl rounded-fc-card"
            onClick={(e) => e.stopPropagation()}
          >
            <SerialMonitor
              logs={serialLogs}
              errors={serialErrors}
              stats={serialStats}
              printerState={printerState}
              simulator={isSimulator}
              port={printerPort}
              baudrate={printerBaudrate}
              temperatures={temperatures}
              position={position}
              job={jobProgress}
              speedFactor={speedFactor}
              flowFactor={flowFactor}
              zOffset={zOffset}
              fanSpeed={fanSpeed}
              onSendCommand={handleSendCommand}
              onClearLogs={handleClearSerialLogs}
              onClose={() => setIsSerialMonitorOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <SkinProvider>
    <AppContent />
  </SkinProvider>
);
