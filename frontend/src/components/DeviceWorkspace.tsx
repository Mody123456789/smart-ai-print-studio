import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Video, VideoOff, Camera, ShieldAlert, ShieldCheck, Flame,
  Wind, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home,
  RefreshCw, Layers, Gauge,
  AlertTriangle, FileCode
} from 'lucide-react';
import { SerialMonitor } from './SerialMonitor';
import { TemperatureControl } from './TemperatureControl';
import type { SerialLogEntry, SerialStats } from './SerialMonitor';
import { isPrinterConnected } from '../utils/serialMonitor';
import { getAvailableCameras, switchCamera } from '../api/appSettings';

interface DeviceWorkspaceProps {
  isActive?: boolean;
  simulator?: boolean;
  printerState: string;
  temperatures: {
    tool0: { actual: number; target: number };
    bed: { actual: number; target: number };
  };
  position: { x: number; y: number; z: number; e: number };
  job: any;
  speedFactor: number;
  flowFactor: number;
  zOffset: number;
  fanSpeed: number;
  bedMesh: number[][];
  aiStatus: any;
  logs: string[];
  serialLogs?: SerialLogEntry[];
  serialErrors?: SerialLogEntry[];
  serialStats?: SerialStats | null;
  onClearSerialLogs?: () => void | boolean | Promise<void | boolean>;
  printerPort?: string | null;
  printerBaudrate?: number;
  onJog: (x?: number, y?: number, z?: number, e?: number) => void;
  onExtrude: (amount: number) => void;
  onChangeFilament: () => void;
  onHome: (axis?: string) => void;
  onSetTemperature: (tool0?: number, bed?: number) => boolean | Promise<boolean>;
  onSetSpeed: (speed: number) => void;
  onSetFlow: (flow: number) => void;
  onSetBabystep: (offset: number) => void;
  onSetFan: (speed: number) => void;
  onCalibrateMesh: () => void;
  onSendCommand: (cmd: string) => void | boolean | Promise<void | boolean>;
  onToggleAi: (enabled: boolean) => void;
}

function formatElapsedTime(seconds?: number): string {
  if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) return '0s';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function getMeshCellColor(val: number, minVal: number, maxVal: number): string {
  const span = maxVal - minVal;
  // Normalize relative to [minVal, maxVal], or centered around 0 if span is tiny
  const t = span > 1e-4 ? (val - minVal) / span : 0.5;
  // Continuous 3-stop gradient: Blue (#3b82f6) -> Emerald (#10b981) -> Amber/Red (#ef4444)
  let r: number, g: number, b: number;
  if (t <= 0.5) {
    const k = t * 2;
    r = Math.round(59 + (16 - 59) * k);
    g = Math.round(130 + (185 - 130) * k);
    b = Math.round(246 + (129 - 246) * k);
  } else {
    const k = (t - 0.5) * 2;
    r = Math.round(16 + (239 - 16) * k);
    g = Math.round(185 + (68 - 185) * k);
    b = Math.round(129 + (68 - 129) * k);
  }
  return `rgb(${r}, ${g}, ${b})`;
}

export const DeviceWorkspace: React.FC<DeviceWorkspaceProps> = React.memo(({
  isActive = true,
  simulator = false,
  printerState,
  temperatures,
  position,
  job,
  speedFactor,
  flowFactor,
  zOffset,
  fanSpeed,
  bedMesh,
  aiStatus,
  logs,
  serialLogs,
  serialErrors,
  serialStats = null,
  onClearSerialLogs,
  printerPort = null,
  printerBaudrate,
  onJog,
  onExtrude,
  onChangeFilament,
  onHome,
  onSetTemperature,
  onSetSpeed,
  onSetFlow,
  onSetBabystep,
  onSetFan,
  onCalibrateMesh,
  onSendCommand,
  onToggleAi,
}) => {
  const [jogStep, setJogStep] = useState<number>(10);
  const [cameras, setCameras] = useState<any[]>([]);
  const [activeCamId, setActiveCamId] = useState<number | null>(null);
  const [streamError, setStreamError] = useState<boolean>(false);
  const [streamRetryKey, setStreamRetryKey] = useState<number>(0);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const isConnected = isPrinterConnected(printerState);
  const canControl = isConnected && printerState !== 'CANCELLING';
  const canMoveFilament = printerState === 'OPERATIONAL' && Number.isFinite(temperatures.tool0.actual) && temperatures.tool0.actual >= 170;

  // Throttled local slider states for Flow & Fan
  const [localFlow, setLocalFlow] = useState<number>(flowFactor);
  const [localFan, setLocalFan] = useState<number>(fanSpeed);
  const flowTimerRef = useRef<number | null>(null);
  const fanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setLocalFlow(flowFactor);
  }, [flowFactor]);

  useEffect(() => {
    setLocalFan(fanSpeed);
  }, [fanSpeed]);

  useEffect(() => {
    return () => {
      if (flowTimerRef.current !== null) window.clearTimeout(flowTimerRef.current);
      if (fanTimerRef.current !== null) window.clearTimeout(fanTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (canControl) return;
    if (flowTimerRef.current !== null) window.clearTimeout(flowTimerRef.current);
    if (fanTimerRef.current !== null) window.clearTimeout(fanTimerRef.current);
    flowTimerRef.current = null;
    fanTimerRef.current = null;
  }, [canControl]);

  const resolvedSerialLogs = useMemo<SerialLogEntry[]>(() => {
    if (serialLogs !== undefined) return serialLogs;
    return logs.map((line, idx) => {
      const isTx = line.startsWith('TX:');
      const isErr = /\b(ERR|ERROR)\b/i.test(line);
      return {
        seq: idx + 1,
        timestamp: 0,
        wall_time: '--:--:--',
        session_sec: 0,
        job_sec: null,
        direction: isErr ? 'ERR' : isTx ? 'TX' : 'RX',
        level: isErr ? 'error' : 'info',
        message: line,
        line_number: null,
        gcode: null,
        response_time_ms: null,
        error_code: null,
      };
    });
  }, [serialLogs, logs]);

  const stableClearSerialLogs = useCallback(() => {
    return onClearSerialLogs?.();
  }, [onClearSerialLogs]);

  const handleFlowChange = useCallback((val: number) => {
    if (!canControl) return;
    setLocalFlow(val);
    if (flowTimerRef.current !== null) window.clearTimeout(flowTimerRef.current);
    flowTimerRef.current = window.setTimeout(() => {
      flowTimerRef.current = null;
      onSetFlow(val);
    }, 250);
  }, [onSetFlow, canControl]);

  const flushFlow = useCallback((val: number) => {
    if (!canControl) return;
    if (flowTimerRef.current !== null) {
      window.clearTimeout(flowTimerRef.current);
      flowTimerRef.current = null;
      onSetFlow(val);
    }
  }, [onSetFlow, canControl]);

  const handleFanChange = useCallback((val: number) => {
    if (!canControl) return;
    setLocalFan(val);
    if (fanTimerRef.current !== null) window.clearTimeout(fanTimerRef.current);
    fanTimerRef.current = window.setTimeout(() => {
      fanTimerRef.current = null;
      onSetFan(val);
    }, 250);
  }, [onSetFan, canControl]);

  const flushFan = useCallback((val: number) => {
    if (!canControl) return;
    if (fanTimerRef.current !== null) {
      window.clearTimeout(fanTimerRef.current);
      fanTimerRef.current = null;
      onSetFan(val);
    }
  }, [onSetFan, canControl]);

  // Reset stream error when tab becomes active or camera changes
  useEffect(() => {
    if (isActive) {
      setStreamError(false);
    }
  }, [isActive, activeCamId]);

  // Fetch available cameras
  useEffect(() => {
    const controller = new AbortController();
    getAvailableCameras(controller.signal)
      .then((d) => {
        if (d.cameras) setCameras(d.cameras);
        if (d.active_camera !== undefined) setActiveCamId(d.active_camera);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setCameraError(error instanceof Error ? error.message : 'Unable to load cameras.');
      });
    return () => controller.abort();
  }, []);

  const handleSwitchCamera = async (camId: number) => {
    setSwitchingCamera(true);
    setCameraError(null);
    try {
      await switchCamera(camId);
      setActiveCamId(camId);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : 'Unable to switch camera.');
    } finally { setSwitchingCamera(false); }
  };

  const riskPct = Math.round((aiStatus?.risk || 0) * 100);
  const isHighRisk = riskPct >= 55;

  const meshRows = Array.isArray(bedMesh) ? bedMesh.filter((r) => Array.isArray(r) && r.length > 0) : [];
  const meshFlat = meshRows.flat().filter((v): v is number => typeof v === 'number' && isFinite(v));
  const hasBedMesh = meshFlat.length > 0;
  const meshCols = meshRows[0]?.length || 5;
  const meshMin = hasBedMesh ? Math.min(...meshFlat) : 0;
  const meshMax = hasBedMesh ? Math.max(...meshFlat) : 0;

  const hasActiveJob = Boolean(job?.filename);
  const jobCompletion = typeof job?.completion === 'number' ? Math.max(0, Math.min(100, job.completion)) : 0;
  const jobElapsed = formatElapsedTime(job?.elapsed_seconds ?? job?.elapsed);

  return (
    <div className="h-[calc(100vh-68px)] bg-fc-canvas text-fc-textPrimary p-4 overflow-y-auto">
      <div className="max-w-[1600px] mx-auto space-y-4">
        {/* Simulator Warning Banner */}
        {simulator && (
          <div className="bg-amber-500/15 border border-amber-500/40 text-amber-300 rounded-fc-card px-4 py-2 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>SIMULATOR — telemetry is simulated</span>
          </div>
        )}

        {!canControl && <div role="status" className="bg-fc-layer1 border border-fc-borderStrong rounded-fc-card px-4 py-2 text-xs text-fc-textSecondary flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-fc-warning shrink-0" />
          <span>{printerState === 'CANCELLING' ? 'Waiting for the printer to finish cancelling.' : `Printer ${printerState.toLowerCase()}. Connect to a ready printer to enable machine controls.`}
            {serialStats?.last_error && <span className="block text-fc-danger mt-1 break-words">{serialStats.last_error}</span>}
          </span>
        </div>}

        {/* Current Job Strip */}
        <div className="bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight px-4 py-2.5 shadow-md flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode className="w-4 h-4 text-fc-accentBright shrink-0" />
            <span className="font-bold text-fc-textSecondary uppercase tracking-wider text-[10px] font-mono shrink-0">Current Job</span>
            {hasActiveJob ? (
              <span className="font-semibold text-fc-textPrimary truncate" title={job.filename}>
                {job.filename}
              </span>
            ) : (
              <span className="text-fc-textMuted">No active job</span>
            )}
          </div>
          {hasActiveJob && (
            <div className="flex items-center gap-4 flex-1 max-w-md justify-end">
              <div className="flex-1 bg-fc-input border border-fc-borderSubtle h-2 rounded-full overflow-hidden min-w-[100px]">
                <div
                  className="h-full bg-fc-accent transition-all duration-300"
                  style={{ width: `${jobCompletion}%` }}
                />
              </div>
              <span className="font-bold text-fc-accentBright fc-tabular shrink-0">{jobCompletion.toFixed(1)}%</span>
              <span className="text-fc-textSecondary fc-tabular shrink-0">Elapsed: {jobElapsed}</span>
            </div>
          )}
        </div>

        {/* Top Deck: Live Camera AI Stream + Bambu Print Status */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Camera Feed with Obico Radar & Camera Switching */}
          <div
            data-tour="device-camera"
            className="lg:col-span-7 bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-4 shadow-xl flex flex-col justify-between"
          >
            <div className="flex items-center justify-between pb-3 border-b border-fc-borderSubtle">
              <div className="flex items-center gap-2">
                <Camera className="w-5 h-5 text-fc-accentBright" />
                <h3 className="font-bold text-sm text-fc-textPrimary">Live Vision & Obico AI Radar</h3>
              </div>

              {/* Camera Switcher Dropdown */}
              <div className="flex items-center gap-2">
                <div className="relative">
                  <select
                    value={activeCamId ?? ''}
                    disabled={switchingCamera}
                    onChange={(e) => handleSwitchCamera(parseInt(e.target.value))}
                    className="bg-fc-input border border-fc-borderStrong text-xs text-fc-textPrimary rounded-fc-input px-2.5 py-1.5 focus:outline-none focus:border-fc-accent font-medium"
                  >
                    {activeCamId === null && <option value="">No camera selected</option>}
                    {cameras.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={() => onToggleAi(!aiStatus.enabled)}
                  className={`px-3 py-1.5 rounded-fc-btn text-xs font-semibold flex items-center gap-1.5 transition-all ${
                    aiStatus.enabled
                      ? 'bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg'
                      : 'bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary'
                  }`}
                >
                  {aiStatus.enabled ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5 text-fc-textMuted" />}
                  {aiStatus.enabled ? 'AI Guard Active' : 'AI Off'}
                </button>
              </div>
            </div>

            {cameraError && <p role="alert" className="text-xs text-fc-danger mt-2">{cameraError}</p>}

            {/* Video Stream Frame with HUD */}
            <div className="relative my-3 rounded-fc-card overflow-hidden bg-fc-input aspect-video flex items-center justify-center border border-fc-borderSubtle shadow-inner">
              {activeCamId === null ? (
                <div className="text-center p-6 text-xs text-fc-textMuted space-y-2"><VideoOff className="w-8 h-8 mx-auto" /><p>No camera selected</p></div>
              ) : !isActive ? (
                <div className="w-full h-full bg-fc-input flex flex-col items-center justify-center text-fc-textMuted gap-2 p-6 text-center">
                  <VideoOff className="w-8 h-8 text-fc-textMuted" />
                  <span className="text-xs font-medium text-fc-textSecondary">Live stream paused while Device tab is inactive</span>
                </div>
              ) : streamError ? (
                <div className="w-full h-full bg-fc-input flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <VideoOff className="w-8 h-8 text-fc-danger" />
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-fc-textPrimary">Camera Stream Unavailable</p>
                    <p className="text-[11px] text-fc-textMuted">Could not connect to camera feed #{activeCamId}.</p>
                  </div>
                  <button
                    onClick={() => {
                      setStreamError(false);
                      setStreamRetryKey((k) => k + 1);
                    }}
                    className="px-3 py-1.5 rounded-fc-btn text-xs font-semibold bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary flex items-center gap-1.5 transition-all"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry Stream
                  </button>
                </div>
              ) : (
                <img
                  key={`${activeCamId}-${streamRetryKey}`}
                  src={`/api/ai/stream?cam=${activeCamId}`}
                  alt="Printer Live Stream"
                  className="w-full h-full object-contain"
                  onError={() => setStreamError(true)}
                />
              )}
            </div>

            {/* AI Risk Probability Bar */}
            <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card p-3 flex items-center justify-between gap-4 text-xs">
              <span className="flex items-center gap-1.5 text-fc-textSecondary font-sans">
                {isHighRisk ? <ShieldAlert className="w-4 h-4 text-fc-danger" /> : <ShieldCheck className="w-4 h-4 text-fc-success" />}
                Obico AI Failure Risk:
              </span>
              <div className="flex-1 bg-fc-input border border-fc-borderSubtle h-2.5 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    isHighRisk ? 'bg-fc-danger' : riskPct >= 35 ? 'bg-fc-warning' : 'bg-fc-success'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(3, riskPct))}%` }}
                />
              </div>
              <span className={`font-bold fc-tabular ${isHighRisk ? 'text-fc-danger' : 'text-fc-success'}`}>{riskPct}%</span>
            </div>
          </div>

          {/* Right: Bambu Print Status Deck & Speed Selector */}
          <fieldset
            data-tour="device-controls"
            aria-label="Machine controls"
            disabled={!canControl}
            className="min-w-0 lg:col-span-5 bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-4 shadow-xl flex flex-col justify-between space-y-4 disabled:opacity-60"
          >
            <div className="border-b border-fc-borderSubtle pb-3 flex items-center justify-between">
              <h3 className="font-bold text-sm text-fc-textPrimary flex items-center gap-2">
                <Gauge className="w-5 h-5 text-fc-accentBright" /> Machine Control Deck
              </h3>
              <span className="text-xs fc-tabular text-fc-textMuted">{printerState}</span>
            </div>

            {/* 4-Tier Bambu Speed Modes */}
            <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card p-3 space-y-2">
              <span className="text-xs font-semibold text-fc-textSecondary block">Print Speed Profile (M220):</span>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: 'Silent', pct: 50, icon: '🐢' },
                  { label: 'Standard', pct: 100, icon: '🟢' },
                  { label: 'Sport', pct: 125, icon: '⚡' },
                  { label: 'Ludicrous', pct: 166, icon: '🚀' },
                ].map((mode) => (
                  <button
                    key={mode.pct}
                    onClick={() => onSetSpeed(mode.pct)}
                    className={`py-2 px-1 rounded-fc-btn text-xs font-bold transition-all flex flex-col items-center justify-center ${
                      isConnected && speedFactor === mode.pct
                        ? 'bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg shadow-md'
                        : 'bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary'
                    }`}
                  >
                    <span>{mode.icon}</span>
                    <span className="mt-0.5">{mode.label}</span>
                    <span className={`text-[10px] fc-tabular ${isConnected && speedFactor === mode.pct ? 'text-fc-accentFg/90' : 'text-fc-textMuted'}`}>{mode.pct}%</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Babystepping Z-Offset & Extrusion Flow */}
            <div className="grid grid-cols-2 gap-3">
              {/* Babystepping */}
              <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card p-3 space-y-2">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-fc-textSecondary">Live Z-Offset:</span>
                  <span className="fc-tabular text-fc-accentBright font-bold">{isConnected ? `${zOffset.toFixed(3)}mm` : '—'}</span>
                </div>
                <div className="grid grid-cols-4 gap-1 text-[11px] fc-tabular">
                  <button onClick={() => onSetBabystep(-0.05)} className="p-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn">-0.05</button>
                  <button onClick={() => onSetBabystep(-0.02)} className="p-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn">-0.02</button>
                  <button onClick={() => onSetBabystep(0.02)} className="p-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn">+0.02</button>
                  <button onClick={() => onSetBabystep(0.05)} className="p-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn">+0.05</button>
                </div>
              </div>

              {/* Extrusion Flow Multiplier (Debounced / Pointer-Up) */}
              <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card p-3 space-y-2">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-fc-textSecondary">Extrusion Flow:</span>
                  <span className="fc-tabular text-fc-accentBright font-bold">{isConnected ? `${localFlow}%` : '—'}</span>
                </div>
                <input
                  type="range"
                  min="80"
                  max="130"
                  step="1"
                  value={localFlow}
                  onChange={(e) => handleFlowChange(parseInt(e.target.value, 10))}
                  onPointerUp={() => flushFlow(localFlow)}
                  onKeyUp={() => flushFlow(localFlow)}
                  className="w-full accent-[var(--fc-accent)] mt-1 cursor-pointer"
                />
              </div>
            </div>

            {/* Quick Macro Sequence Buttons */}
            <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
              <button
                onClick={() => onSendCommand('G28 X Y')}
                className="py-2 px-3 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn transition-all flex items-center justify-center gap-1.5"
              >
                <Home className="w-3.5 h-3.5 text-fc-info" /> Home X & Y
              </button>
              <button
                onClick={() => onSendCommand('G28 Z')}
                className="py-2 px-3 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn transition-all flex items-center justify-center gap-1.5"
              >
                <Home className="w-3.5 h-3.5 text-fc-success" /> Home Z
              </button>
              <button
                onClick={() => onSendCommand('M500')}
                className="py-2 px-3 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn transition-all"
              >
                Save EEPROM (M500)
              </button>
              <button
                onClick={() => onSendCommand('M84')}
                className="py-2 px-3 bg-fc-danger/15 border border-fc-danger/40 text-fc-danger hover:bg-fc-danger/25 rounded-fc-btn transition-all"
              >
                Disable Motors (M84)
              </button>
            </div>
          </fieldset>
        </div>

        {/* Bottom Deck: Thermals + Motion + Bed Mesh Heatmap */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* 1. Thermal Station */}
          <fieldset
            data-tour="device-temps"
            aria-label="Heaters and fan controls"
            disabled={!canControl}
            className="min-w-0 bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-4 shadow-xl flex flex-col justify-between space-y-3 disabled:opacity-60"
          >
            <h4 className="font-bold text-xs text-fc-textPrimary flex items-center gap-1.5 border-b border-fc-borderSubtle pb-2">
              <Flame className="w-4 h-4 text-fc-danger" /> Heaters & Fan
            </h4>

            <TemperatureControl heater="tool0" actual={temperatures.tool0.actual} target={temperatures.tool0.target}
              connected={isConnected} enabled={canControl} logs={resolvedSerialLogs}
              waitingFor={serialStats?.waiting_for_ack ? serialStats.current_gcode : null}
              onSet={value => onSetTemperature(value, undefined)} />
            <TemperatureControl heater="bed" actual={temperatures.bed.actual} target={temperatures.bed.target}
              connected={isConnected} enabled={canControl} logs={resolvedSerialLogs}
              waitingFor={serialStats?.waiting_for_ack ? serialStats.current_gcode : null}
              onSet={value => onSetTemperature(undefined, value)} />

            {/* Fan (Debounced / Pointer-Up) */}
            <div>
              <div className="flex justify-between text-[11px] text-fc-textSecondary mb-1">
                <span className="flex items-center gap-1"><Wind className="w-3.5 h-3.5 text-fc-info" /> Part Cooling Fan:</span>
                <span className="text-fc-textPrimary fc-tabular">{isConnected ? `${Math.round((localFan / 255) * 100)}%` : '—'}</span>
              </div>
              <input
                type="range"
                min="0"
                max="255"
                value={localFan}
                onChange={(e) => handleFanChange(parseInt(e.target.value, 10))}
                onPointerUp={() => flushFan(localFan)}
                onKeyUp={() => flushFan(localFan)}
                className="w-full accent-[var(--fc-accent)] cursor-pointer"
              />
            </div>
          </fieldset>

          {/* 2. Motion / Jog Pad */}
          <fieldset aria-label="Axis motion controls" disabled={!canControl} className="min-w-0 bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-4 shadow-xl flex flex-col justify-between space-y-3 disabled:opacity-60">
            <div className="flex justify-between items-center border-b border-fc-borderSubtle pb-2">
              <h4 className="font-bold text-xs text-fc-textPrimary">Axis Motion</h4>
              <div className="flex bg-fc-input border border-fc-borderSubtle rounded-fc-btn p-0.5 gap-0.5 text-[10px] fc-tabular">
                {[1, 10, 50].map((s) => (
                  <button
                    key={s} onClick={() => setJogStep(s)}
                    className={`px-1.5 py-0.5 rounded-fc-btn transition-all ${
                      jogStep === s
                        ? 'bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg'
                        : 'bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {/* Live Position Readout */}
            <div className="grid grid-cols-4 gap-1 bg-fc-layer2 border border-fc-borderSubtle rounded-fc-input px-2 py-1.5 text-[10px] fc-tabular text-center">
              <div>
                <span className="text-fc-textMuted block">X</span>
                <span className="font-bold text-fc-textPrimary">{isConnected ? position?.x.toFixed(1) ?? '—' : '—'}</span>
              </div>
              <div>
                <span className="text-fc-textMuted block">Y</span>
                <span className="font-bold text-fc-textPrimary">{isConnected ? position?.y.toFixed(1) ?? '—' : '—'}</span>
              </div>
              <div>
                <span className="text-fc-textMuted block">Z</span>
                <span className="font-bold text-fc-textPrimary">{isConnected ? position?.z.toFixed(2) ?? '—' : '—'}</span>
              </div>
              <div>
                <span className="text-fc-textMuted block">E</span>
                <span className="font-bold text-fc-textPrimary">{isConnected ? position?.e.toFixed(1) ?? '—' : '—'}</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 w-44 mx-auto my-1">
              <div />
              <button onClick={() => onJog(undefined, jogStep)} className="p-2 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn flex items-center justify-center"><ArrowUp className="w-4 h-4" /></button>
              <div />
              <button onClick={() => onJog(-jogStep)} className="p-2 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn flex items-center justify-center"><ArrowLeft className="w-4 h-4" /></button>
              <button onClick={() => onHome('X Y')} className="p-2 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn flex items-center justify-center"><Home className="w-4 h-4" /></button>
              <button onClick={() => onJog(jogStep)} className="p-2 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn flex items-center justify-center"><ArrowRight className="w-4 h-4" /></button>
              <div />
              <button onClick={() => onJog(undefined, -jogStep)} className="p-2 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn flex items-center justify-center"><ArrowDown className="w-4 h-4" /></button>
              <div />
            </div>

            <div className="flex gap-2">
              <button onClick={() => onJog(undefined, undefined, jogStep)} className="flex-1 py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs fc-tabular font-semibold">Z+{jogStep}</button>
              <button onClick={() => onJog(undefined, undefined, -jogStep)} className="flex-1 py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs fc-tabular font-semibold">Z-{jogStep}</button>
            </div>
            <div aria-label="Filament controls" className="border-t border-fc-borderSubtle pt-3 space-y-2">
              <h5 className="font-semibold text-xs text-fc-textPrimary">Filament</h5>
              <div className="grid grid-cols-2 gap-2">
                <button disabled={!canMoveFilament} onClick={() => onExtrude(5)} className="py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs disabled:opacity-40 disabled:cursor-not-allowed">Extrude 5 mm</button>
                <button disabled={!canMoveFilament} onClick={() => onExtrude(-5)} className="py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs disabled:opacity-40 disabled:cursor-not-allowed">Retract 5 mm</button>
              </div>
              <button disabled={!canMoveFilament} onClick={onChangeFilament} className="w-full py-1.5 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-xs disabled:opacity-40 disabled:cursor-not-allowed">Change filament (M600)</button>
              <p className="text-[10px] leading-relaxed text-fc-textMuted">Idle printer only. Heat the hotend to the filament's printing temperature (at least 170°C). M600 requires firmware support; follow the printer's prompts.</p>
            </div>
          </fieldset>

          {/* 3. Bed Mesh Heatmap Matrix */}
          <fieldset aria-label="Bed mesh controls" disabled={!canControl} className="min-w-0 bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight p-4 shadow-xl flex flex-col justify-between space-y-3 disabled:opacity-60">
            <div className="flex justify-between items-center border-b border-fc-borderSubtle pb-2">
              <h4 className="font-bold text-xs text-fc-textPrimary flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-fc-info" /> Bed Mesh (G29)
              </h4>
              <button
                onClick={onCalibrateMesh}
                className="text-[10px] bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary px-2 py-0.5 rounded-fc-btn fc-tabular"
              >
                Probe G29
              </button>
            </div>

            {hasBedMesh ? (
              <div className="space-y-2">
                <div
                  className="grid gap-1 aspect-square bg-fc-layer2 p-2 rounded-fc-card border border-fc-borderSubtle"
                  style={{ gridTemplateColumns: `repeat(${meshCols}, minmax(0, 1fr))` }}
                >
                  {meshFlat.map((val, idx) => (
                    <div
                      key={idx}
                      style={{ backgroundColor: getMeshCellColor(val, meshMin, meshMax) }}
                      className="text-white rounded flex items-center justify-center fc-tabular text-[9px] font-bold shadow-sm"
                      title={`Point ${idx}: ${val.toFixed(3)}mm`}
                    >
                      {val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2)}
                    </div>
                  ))}
                </div>
                {/* Continuous Scale Legend */}
                <div className="flex items-center justify-between gap-2 text-[10px] fc-tabular text-fc-textSecondary">
                  <span>{meshMin.toFixed(3)} mm</span>
                  <div
                    className="flex-1 h-2 rounded-full border border-fc-borderSubtle"
                    style={{ background: 'linear-gradient(90deg, rgb(59,130,246) 0%, rgb(16,185,129) 50%, rgb(239,68,68) 100%)' }}
                  />
                  <span>{meshMax.toFixed(3)} mm</span>
                </div>
              </div>
            ) : (
              <div className="flex-1 min-h-[150px] bg-fc-layer2 rounded-fc-card border border-fc-borderSubtle flex flex-col items-center justify-center p-4 text-center text-xs text-fc-textMuted">
                No bed mesh yet — run Probe G29
              </div>
            )}
          </fieldset>
        </div>

        {/* Full-Width Live Marlin Serial Monitor */}
        <SerialMonitor
          logs={resolvedSerialLogs}
          errors={serialErrors ?? []}
          stats={serialStats}
          printerState={printerState}
          simulator={simulator}
          port={printerPort}
          baudrate={printerBaudrate}
          temperatures={temperatures}
          position={position}
          job={job}
          speedFactor={speedFactor}
          flowFactor={flowFactor}
          zOffset={zOffset}
          fanSpeed={fanSpeed}
          onSendCommand={onSendCommand}
          onClearLogs={stableClearSerialLogs}
        />
      </div>
    </div>
  );
});
