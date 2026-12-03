import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Terminal,
  Download,
  Copy,
  Check,
  Trash2,
  X,
  Search,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Send,
  Activity,
  Cpu,
  Flame,
  Compass,
  FileCode,
} from 'lucide-react';
import { filterSerialLogs, isPrinterConnected, serialLogKey, serializeSerialLogs } from '../utils/serialMonitor';
import type { SerialLogFilter } from '../utils/serialMonitor';

export interface SerialLogEntry {
  seq: number;
  timestamp: number;
  wall_time: string;
  session_sec: number;
  job_sec: number | null;
  direction: 'TX' | 'RX' | 'SYS' | 'WARN' | 'ERR';
  level: 'info' | 'warning' | 'error';
  message: string;
  line_number: number | null;
  gcode: string | null;
  response_time_ms: number | null;
  error_code: string | null;
  acknowledged?: boolean;
}

export interface SerialLatencyPoint {
  seq: number;
  ms: number;
  gcode: string;
  session_sec: number;
}

export interface SerialStats {
  tx_count: number;
  rx_count: number;
  error_count: number;
  resend_count: number;
  timeout_count: number;
  last_response_ms: number | null;
  avg_response_ms: number | null;
  min_response_ms: number | null;
  max_response_ms: number | null;
  p95_response_ms: number | null;
  commands_per_sec: number;
  current_gcode: string | null;
  current_line_number: number | null;
  waiting_for_ack: boolean;
  ack_wait_ms: number | null;
  session_uptime_sec: number;
  last_error: string | null;
  last_error_sec: number | null;
  last_error_job_sec: number | null;
  recent_latencies: SerialLatencyPoint[];
  last_seq: number;
  port?: string | null;
  baudrate?: number;
  simulator?: boolean;
  firmware_name?: string | null;
  queue_depth?: number;
  sent_buffer_size?: number;
  bytes_tx?: number;
  bytes_rx?: number;
}

export interface SerialMonitorProps {
  logs: SerialLogEntry[];
  errors: SerialLogEntry[];
  stats: SerialStats | null;
  printerState: string;
  simulator?: boolean;
  port?: string | null;
  baudrate?: number;
  temperatures?: {
    tool0: { actual: number; target: number };
    bed: { actual: number; target: number };
  };
  position?: { x: number; y: number; z: number; e: number };
  job?: {
    filename?: string | null;
    completion?: number;
    current_line?: number;
    total_lines?: number;
    elapsed_seconds?: number;
  } | null;
  speedFactor?: number;
  flowFactor?: number;
  zOffset?: number;
  fanSpeed?: number;
  onSendCommand: (cmd: string) => void | boolean | Promise<void | boolean>;
  onClearLogs: () => void | boolean | Promise<void | boolean>;
  onClose?: () => void;
  compact?: boolean;
}

type LogFilter = SerialLogFilter;

const QUICK_MACROS = ['M105', 'M114', 'M115', 'M119', 'M503', 'G28'];

function formatMs(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)} ms`;
}

function formatDurationHMS(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatKb(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  return (bytes / 1024).toFixed(1);
}

function getLatencyColorClass(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'text-fc-textMuted';
  if (ms < 20) return 'text-emerald-400';
  if (ms <= 100) return 'text-amber-400';
  return 'text-rose-400';
}

function getLatencyBarFill(ms: number): string {
  if (ms < 20) return '#34d399';
  if (ms <= 100) return '#fbbf24';
  return '#fb7185';
}

export const SerialMonitor: React.FC<SerialMonitorProps> = ({
  logs,
  errors,
  stats,
  printerState,
  simulator = false,
  port = null,
  baudrate,
  temperatures,
  position,
  job,
  speedFactor,
  flowFactor,
  zOffset,
  fanSpeed,
  onSendCommand,
  onClearLogs,
  onClose,
  compact = false,
}) => {
  const [activeFilter, setActiveFilter] = useState<LogFilter>('ALL');
  const [hideM105, setHideM105] = useState<boolean>(true);
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [commandInput, setCommandInput] = useState<string>('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [copied, setCopied] = useState<boolean>(false);
  const [errorTimelineCollapsed, setErrorTimelineCollapsed] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const sendingRef = useRef(false);
  const isConnected = isPrinterConnected(printerState);
  const canSend = isConnected && printerState !== 'CANCELLING';

  const logStreamRef = useRef<HTMLDivElement | null>(null);

  const filteredLogs = useMemo(() => filterSerialLogs(logs, {
    hideM105, filter: activeFilter, query: searchQuery,
  }), [logs, hideM105, activeFilter, searchQuery]);

  const visibleLogs = useMemo(() => filteredLogs.slice(-400), [filteredLogs]);

  useEffect(() => {
    if (autoScroll && logStreamRef.current) {
      logStreamRef.current.scrollTop = logStreamRef.current.scrollHeight;
    }
  }, [visibleLogs, autoScroll]);

  const showErrorTimeline = errors.length > 0 || activeFilter === 'ERR';

  const handleCopyFiltered = async () => {
    const text = serializeSerialLogs(filteredLogs);
    setActionError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setActionError(err instanceof Error ? `Copy failed: ${err.message}` : 'Clipboard is unavailable. Use Export .log to save the serial history.');
    }
  };

  const submitCommand = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed || sendingRef.current) return;
    if (!canSend) { setActionError('Connect to a ready printer before sending commands.'); return; }
    if (/[\r\n]/.test(trimmed)) { setActionError('Send one G-code command at a time.'); return; }
    sendingRef.current = true;
    setSending(true);
    setActionError(null);
    try {
      const accepted = await onSendCommand(trimmed);
      if (accepted === false) {
        setActionError('Command was not accepted. See the application error.');
        return;
      }
      setCmdHistory((prev) => prev[0] === trimmed ? prev : [trimmed, ...prev].slice(0, 50));
      setHistoryIndex(-1);
      setCommandInput((current) => current.trim() === trimmed ? '' : current);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Command failed. Check the printer connection and serial errors.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleClearLogs = async () => {
    setClearing(true);
    setActionError(null);
    try {
      const cleared = await onClearLogs();
      if (cleared === false) setActionError('Serial logs were not cleared. See the application error.');
    }
    catch (err) { setActionError(err instanceof Error ? err.message : 'Unable to clear serial logs.'); }
    finally { setClearing(false); }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitCommand(commandInput);
  };

  const handleCommandKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (cmdHistory.length === 0) return;
      e.preventDefault();
      const nextIdx = Math.min(cmdHistory.length - 1, historyIndex + 1);
      setHistoryIndex(nextIdx);
      setCommandInput(cmdHistory[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      if (historyIndex < 0) return;
      e.preventDefault();
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      setCommandInput(nextIdx < 0 ? '' : cmdHistory[nextIdx]);
    }
  };

  const lastResponseMs = stats?.last_response_ms ?? null;
  const avgResponseMs = stats?.avg_response_ms ?? null;
  const p95ResponseMs = stats?.p95_response_ms ?? null;
  const minResponseMs = stats?.min_response_ms ?? null;
  const maxResponseMs = stats?.max_response_ms ?? null;
  const commandsPerSec = stats?.commands_per_sec ?? 0;
  const txCount = stats?.tx_count ?? 0;
  const rxCount = stats?.rx_count ?? 0;
  const errorCount = stats?.error_count ?? errors.length;
  const lastErrorSec = stats?.last_error_sec ?? null;
  const lastErrorJobSec = stats?.last_error_job_sec ?? null;
  const latencies = stats?.recent_latencies ?? [];

  const maxSparkMs = useMemo(() => {
    if (latencies.length === 0) return 50;
    const peak = Math.max(...latencies.map((pt) => pt.ms));
    return Math.max(20, peak);
  }, [latencies]);

  const sparklinePoints = useMemo(() => {
    if (latencies.length === 0) return '';
    const w = 320;
    const h = 36;
    const count = latencies.length;
    return latencies
      .map((pt, idx) => {
        const x = count === 1 ? w / 2 : (idx / (count - 1)) * (w - 8) + 4;
        const y = h - 4 - (Math.min(pt.ms, maxSparkMs) / maxSparkMs) * (h - 10);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [latencies, maxSparkMs]);

  const activeGcodeLabel = stats?.current_gcode
    ? `${stats.current_line_number !== null ? `N${stats.current_line_number} ` : ''}${stats.current_gcode}`
    : 'Idle';

  const effectivePort = port ?? stats?.port ?? null;
  const effectiveSimulator = simulator || Boolean(stats?.simulator);
  const effectiveBaudrate = baudrate ?? stats?.baudrate;
  const firmwareLabel = stats?.firmware_name
    ? stats.firmware_name
    : isConnected
    ? 'M115 pending'
    : '—';
  const uptimeLabel =
    isConnected && typeof stats?.session_uptime_sec === 'number'
      ? formatDurationHMS(stats.session_uptime_sec)
      : '—';
  const queueDepth = typeof stats?.queue_depth === 'number' ? stats.queue_depth : null;
  const sentBufSize =
    typeof stats?.sent_buffer_size === 'number' ? stats.sent_buffer_size : null;
  const txKb = formatKb(stats?.bytes_tx);
  const rxKb = formatKb(stats?.bytes_rx);
  const resendCount = typeof stats?.resend_count === 'number' ? stats.resend_count : null;
  const timeoutCount = typeof stats?.timeout_count === 'number' ? stats.timeout_count : null;

  const hasActiveJob = Boolean(job?.filename);
  const jobCompletion =
    typeof job?.completion === 'number' ? Math.max(0, Math.min(100, job.completion)) : 0;

  return (
    <div className="bg-fc-layer1 border border-fc-borderSubtle rounded-fc-card fc-surface-highlight shadow-xl flex flex-col overflow-hidden text-fc-textPrimary">
      {/* 1. Header Bar */}
      <div className="px-4 py-2.5 bg-fc-layer2/70 border-b border-fc-borderSubtle flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-fc-accentBright shrink-0" />
            <h3 className="font-bold text-sm text-fc-textPrimary tracking-tight">
              Marlin Serial Monitor
            </h3>
          </div>

          {/* Connection Pill */}
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-fc-btn bg-fc-input border border-fc-borderStrong text-[10px] fc-tabular">
            <span
              className={`w-2 h-2 rounded-full ${
                printerState === 'PRINTING'
                  ? 'bg-fc-accent animate-pulse'
                  : isConnected
                  ? 'bg-emerald-400'
                  : 'bg-rose-400'
              }`}
            />
            {effectiveSimulator && (
              <span className="text-amber-300 font-bold uppercase">SIMULATOR</span>
            )}
            {effectivePort && (
              <span className="text-fc-textSecondary">{effectivePort}</span>
            )}
            <span className="text-fc-textPrimary font-semibold uppercase">
              {printerState}
            </span>
          </div>

          {/* Active / Last Executed G-Code Badge */}
          <div
            className="flex items-center gap-2 px-2.5 py-0.5 rounded-fc-btn bg-fc-input border border-fc-borderStrong text-[11px] fc-tabular max-w-[260px]"
            title={`Current / Last G-Code: ${activeGcodeLabel}`}
          >
            <span className="text-fc-textMuted text-[10px] uppercase">CMD</span>
            <span className="text-cyan-300 font-semibold truncate">
              {activeGcodeLabel}
            </span>
            {stats?.waiting_for_ack && (
              <span className="px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-500/50 text-amber-300 text-[10px] font-bold animate-pulse shrink-0">
                ACK WAIT {stats.ack_wait_ms !== null ? Math.round(stats.ack_wait_ms) : 0}ms
              </span>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1.5">
          <a
            href="/api/serial/logs/export"
            download="smartprint_serial.log"
            className="px-2.5 py-1 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary text-xs font-medium flex items-center gap-1.5 transition-colors"
            title="Download all entries currently retained by the backend (including hidden temperature polls)"
          >
            <Download className="w-3.5 h-3.5 text-fc-accentBright" />
            <span>Export .log</span>
          </a>

          <button
            type="button"
            onClick={handleCopyFiltered}
            className="px-2.5 py-1 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary text-xs font-medium flex items-center gap-1.5 transition-colors"
            title="Copy filtered logs to clipboard"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-fc-textSecondary" />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleClearLogs()}
            disabled={clearing}
            className="px-2.5 py-1 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary text-xs font-medium flex items-center gap-1.5 transition-colors"
            title="Clear serial log buffer"
          >
            <Trash2 className="w-3.5 h-3.5 text-fc-textSecondary" />
            <span>{clearing ? 'Clearing…' : 'Clear'}</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary transition-colors"
              title="Close Serial Monitor"
              aria-label="Close Serial Monitor"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* 1.5. Live Printer Telemetry & Hardware Diagnostics Ribbon */}
      <div
        data-testid="printer-diagnostics-ribbon"
        className="px-3 py-2.5 bg-fc-layer1/90 border-b border-fc-borderSubtle space-y-2"
      >
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2">
          {/* Connection & Firmware */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 space-y-1">
            <div className="flex items-center justify-between text-[10px] font-sans uppercase tracking-wider text-fc-textMuted">
              <span className="flex items-center gap-1.5 font-semibold text-fc-textSecondary">
                <Cpu className="w-3.5 h-3.5 text-fc-accentBright" />
                Connection &amp; Firmware
              </span>
              <span className="fc-tabular text-fc-textPrimary font-semibold">
                {effectiveSimulator ? 'SIMULATOR' : effectivePort || '—'}
                {typeof effectiveBaudrate === 'number' ? ` · ${effectiveBaudrate} baud` : ''}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] fc-tabular">
              <span className="text-fc-textMuted">Firmware</span>
              <span
                className={`font-semibold truncate max-w-[240px] ${
                  stats?.firmware_name ? 'text-cyan-300' : 'text-fc-textMuted'
                }`}
                title={firmwareLabel}
              >
                {firmwareLabel}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[10px] fc-tabular text-fc-textSecondary">
              <span>
                Uptime: <strong className="text-fc-textPrimary">{uptimeLabel}</strong>
              </span>
              <span>
                Q: <strong className="text-fc-textPrimary">{queueDepth ?? '—'}</strong> · Buf:{' '}
                <strong className="text-fc-textPrimary">
                  {sentBufSize !== null ? `${sentBufSize}/64` : '—'}
                </strong>
              </span>
              <span>
                TX/RX:{' '}
                <strong className="text-fc-textPrimary">
                  {txKb !== '—' && rxKb !== '—' ? `${txKb}/${rxKb} KB` : '—'}
                </strong>
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px] fc-tabular text-fc-textMuted">
              <span>
                Resends:{' '}
                <strong
                  className={
                    resendCount && resendCount > 0 ? 'text-amber-300' : 'text-fc-textPrimary'
                  }
                >
                  {resendCount ?? '—'}
                </strong>
              </span>
              <span>
                Timeouts:{' '}
                <strong
                  className={
                    timeoutCount && timeoutCount > 0 ? 'text-rose-400' : 'text-fc-textPrimary'
                  }
                >
                  {timeoutCount ?? '—'}
                </strong>
              </span>
            </div>
          </div>

          {/* Thermals */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-sans uppercase tracking-wider text-fc-textMuted">
              <span className="flex items-center gap-1.5 font-semibold text-fc-textSecondary">
                <Flame className="w-3.5 h-3.5 text-rose-400" />
                Thermals
              </span>
              <span className="fc-tabular text-fc-textMuted">Heaters &amp; Fan</span>
            </div>
            <div className="grid grid-cols-3 gap-2 fc-tabular">
              <div className="bg-fc-input/70 border border-fc-borderSubtle rounded px-2 py-1">
                <div className="text-[9px] text-fc-textMuted uppercase font-sans">Hotend</div>
                <div className="text-xs font-bold text-rose-400 mt-0.5">
                  {isConnected && temperatures
                    ? `${temperatures.tool0.actual.toFixed(1)}°C`
                    : '—'}
                  {isConnected && temperatures && (
                    <span className="text-[10px] font-normal text-fc-textMuted">
                      {' '}
                      / {temperatures.tool0.target.toFixed(0)}°C
                    </span>
                  )}
                </div>
              </div>
              <div className="bg-fc-input/70 border border-fc-borderSubtle rounded px-2 py-1">
                <div className="text-[9px] text-fc-textMuted uppercase font-sans">Bed</div>
                <div className="text-xs font-bold text-cyan-400 mt-0.5">
                  {isConnected && temperatures
                    ? `${temperatures.bed.actual.toFixed(1)}°C`
                    : '—'}
                  {isConnected && temperatures && (
                    <span className="text-[10px] font-normal text-fc-textMuted">
                      {' '}
                      / {temperatures.bed.target.toFixed(0)}°C
                    </span>
                  )}
                </div>
              </div>
              <div className="bg-fc-input/70 border border-fc-borderSubtle rounded px-2 py-1">
                <div className="text-[9px] text-fc-textMuted uppercase font-sans">Fan</div>
                <div className="text-xs font-bold text-fc-textPrimary mt-0.5">
                  {isConnected && typeof fanSpeed === 'number'
                    ? `${Math.round((fanSpeed / 255) * 100)}%`
                    : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Motion & Kinematics */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-sans uppercase tracking-wider text-fc-textMuted">
              <span className="flex items-center gap-1.5 font-semibold text-fc-textSecondary">
                <Compass className="w-3.5 h-3.5 text-emerald-400" />
                Motion &amp; Kinematics
              </span>
              <span className="fc-tabular text-fc-textMuted">Live Coordinates</span>
            </div>
            <div className="grid grid-cols-4 gap-1 text-center fc-tabular">
              {(
                [
                  { label: 'X', val: position?.x },
                  { label: 'Y', val: position?.y },
                  { label: 'Z', val: position?.z },
                  { label: 'E', val: position?.e },
                ] as const
              ).map((axis) => (
                <div
                  key={axis.label}
                  className="bg-fc-input/70 border border-fc-borderSubtle rounded px-1.5 py-0.5"
                >
                  <div className="text-[9px] text-fc-textMuted font-sans">{axis.label}</div>
                  <div className="text-[11px] font-bold text-fc-textPrimary">
                    {isConnected && typeof axis.val === 'number'
                      ? axis.val.toFixed(2)
                      : '—'}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between text-[10px] fc-tabular text-fc-textSecondary">
              <span>
                Speed:{' '}
                <strong className="text-fc-textPrimary">
                  {isConnected && typeof speedFactor === 'number' ? `${speedFactor}%` : '—'}
                </strong>
              </span>
              <span>
                Flow:{' '}
                <strong className="text-fc-textPrimary">
                  {isConnected && typeof flowFactor === 'number' ? `${flowFactor}%` : '—'}
                </strong>
              </span>
              <span>
                Z-Offset:{' '}
                <strong className="text-fc-accentBright">
                  {isConnected && typeof zOffset === 'number'
                    ? `${zOffset >= 0 ? '+' : ''}${zOffset.toFixed(3)} mm`
                    : '—'}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Active Print Job Strip */}
        {hasActiveJob && (
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-1.5 flex flex-wrap items-center justify-between gap-3 text-[11px] fc-tabular">
            <div className="flex items-center gap-2 min-w-0">
              <FileCode className="w-3.5 h-3.5 text-fc-accentBright shrink-0" />
              <span className="font-semibold text-fc-textPrimary truncate" title={job?.filename || ''}>
                {job?.filename}
              </span>
              <span className="text-fc-textMuted">
                Line {job?.current_line ?? 0} / {job?.total_lines ?? 0}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-1 max-w-md justify-end">
              <div className="flex-1 bg-fc-input border border-fc-borderSubtle h-2 rounded-full overflow-hidden min-w-[90px]">
                <div
                  className="h-full bg-fc-accent transition-all duration-300"
                  style={{ width: `${jobCompletion}%` }}
                />
              </div>
              <span className="font-bold text-fc-accentBright shrink-0">
                {jobCompletion.toFixed(1)}%
              </span>
              <span className="text-fc-textSecondary shrink-0">
                Elapsed {formatDurationHMS(job?.elapsed_seconds)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 2. Response Time & Error Telemetry Strip */}
      <div className="p-3 border-b border-fc-borderSubtle bg-fc-layer1 space-y-2.5">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {/* Last Response */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 fc-tabular">
            <div className="text-[10px] text-fc-textMuted uppercase font-sans">
              Last Response
            </div>
            <div className={`text-sm font-bold mt-0.5 ${getLatencyColorClass(lastResponseMs)}`}>
              {formatMs(lastResponseMs)}
            </div>
          </div>

          {/* Avg / P95 */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 fc-tabular">
            <div className="text-[10px] text-fc-textMuted uppercase font-sans">
              Avg / P95
            </div>
            <div className="text-xs font-bold text-fc-textPrimary mt-1">
              {avgResponseMs !== null ? `${avgResponseMs.toFixed(2)} ms` : '—'}{' '}
              <span className="text-fc-textMuted">/</span>{' '}
              {p95ResponseMs !== null ? `${p95ResponseMs.toFixed(2)} ms` : '—'}
            </div>
          </div>

          {/* Peak / Min */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 fc-tabular">
            <div className="text-[10px] text-fc-textMuted uppercase font-sans">
              Peak / Min
            </div>
            <div className="text-xs font-bold text-fc-textPrimary mt-1">
              {maxResponseMs !== null ? `${maxResponseMs.toFixed(2)} ms` : '—'}{' '}
              <span className="text-fc-textMuted">/</span>{' '}
              {minResponseMs !== null ? `${minResponseMs.toFixed(2)} ms` : '—'}
            </div>
          </div>

          {/* Throughput */}
          <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-2 fc-tabular">
            <div className="text-[10px] text-fc-textMuted uppercase font-sans">
              Throughput
            </div>
            <div className="text-xs font-bold text-fc-accentBright mt-0.5">
              {commandsPerSec.toFixed(1)} cmd/s
            </div>
            <div className="text-[10px] text-fc-textMuted mt-0.5">
              TX {txCount} · RX {rxCount}
            </div>
          </div>

          {/* Errors */}
          <div
            className={`border rounded-fc-card px-3 py-2 fc-tabular ${
              errorCount > 0
                ? 'bg-rose-500/15 border-rose-500/50 text-rose-200'
                : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textPrimary'
            }`}
          >
            <div className="text-[10px] uppercase font-sans flex items-center justify-between">
              <span className={errorCount > 0 ? 'text-rose-300 font-semibold' : 'text-fc-textMuted'}>
                Errors
              </span>
              {errorCount > 0 && <AlertTriangle className="w-3 h-3 text-rose-400" />}
            </div>
            <div className={`text-sm font-bold mt-0.5 ${errorCount > 0 ? 'text-rose-400' : 'text-fc-textPrimary'}`}>
              {errorCount}
            </div>
            <div className="text-[10px] text-fc-textMuted mt-0.5 truncate">
              {lastErrorSec !== null ? (
                <span className="text-rose-300">
                  @ {lastErrorSec.toFixed(3)}s
                  {lastErrorJobSec !== null ? ` · Job @ ${lastErrorJobSec.toFixed(1)}s` : ''}
                </span>
              ) : (
                'No errors'
              )}
            </div>
          </div>
        </div>

        {/* SVG Response Time Sparkline */}
        <div className="bg-fc-layer2 border border-fc-borderSubtle rounded-fc-card px-3 py-1.5 flex items-center gap-3">
          <div className="flex items-center gap-1.5 shrink-0 text-[10px] text-fc-textSecondary fc-tabular">
            <Activity className="w-3.5 h-3.5 text-fc-accentBright" />
            <span className="font-semibold">RT Latency (ms)</span>
            <span className="text-fc-textMuted">
              ({latencies.length} pts · max {maxSparkMs.toFixed(0)}ms)
            </span>
          </div>
          <div className="flex-1 h-9 min-w-[120px]">
            {latencies.length > 0 ? (
              <svg
                viewBox="0 0 320 36"
                preserveAspectRatio="none"
                className="w-full h-full overflow-visible"
                role="img"
                aria-label="RT Latency (ms)"
              >
                {latencies.map((pt, idx) => {
                  const barW = Math.max(2, 312 / Math.max(latencies.length, 1) - 1);
                  const x =
                    latencies.length === 1
                      ? 158
                      : 4 + (idx / (latencies.length - 1)) * (312 - barW);
                  const barH = Math.max(
                    2,
                    (Math.min(pt.ms, maxSparkMs) / maxSparkMs) * 28
                  );
                  const y = 34 - barH;
                  return (
                    <rect
                      key={`${pt.seq}-${idx}`}
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={1}
                      fill={getLatencyBarFill(pt.ms)}
                      opacity={0.75}
                    >
                      <title>{`${pt.gcode}: ${pt.ms.toFixed(2)} ms @ ${pt.session_sec.toFixed(3)}s`}</title>
                    </rect>
                  );
                })}
                {latencies.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.25"
                    points={sparklinePoints}
                  />
                )}
              </svg>
            ) : (
              <div className="h-full flex items-center text-[10px] text-fc-textMuted fc-tabular">
                Awaiting command round-trip latency samples…
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. Error Timeline Card (collapsible; auto-visible when errors.length > 0 or filter === 'ERR') */}
      {showErrorTimeline && (
        <div className="mx-3 mt-3 bg-rose-950/25 border border-rose-500/40 rounded-fc-card overflow-hidden">
          <button
            type="button"
            onClick={() => setErrorTimelineCollapsed((prev) => !prev)}
            className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-rose-200 hover:bg-rose-500/10 transition-colors"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
              <span>Error Timeline</span>
              <span className="px-1.5 py-0.2 rounded bg-rose-500/30 text-rose-200 text-[10px] fc-tabular">
                {errors.length}
              </span>
            </div>
            {errorTimelineCollapsed ? (
              <ChevronDown className="w-4 h-4 text-rose-300" />
            ) : (
              <ChevronUp className="w-4 h-4 text-rose-300" />
            )}
          </button>

          {!errorTimelineCollapsed && (
            <div className="max-h-36 overflow-y-auto border-t border-rose-500/30 divide-y divide-rose-500/20">
              {errors.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-fc-textMuted">
                  No firmware or serial errors recorded in this session.
                </div>
              ) : (
                errors.map((err) => (
                  <div
                    key={serialLogKey(err)}
                    className="px-3 py-1.5 text-[11px] flex flex-wrap items-center gap-2 bg-rose-500/5"
                  >
                    <span className="px-1.5 py-0.2 rounded bg-rose-500/25 border border-rose-500/40 text-rose-200 font-bold fc-tabular">
                      @ {err.session_sec.toFixed(3)}s
                    </span>
                    {err.job_sec !== null && (
                      <span className="px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200 fc-tabular">
                        Job {err.job_sec.toFixed(1)}s
                      </span>
                    )}
                    <span className="text-fc-textMuted fc-tabular text-[10px]">
                      {err.wall_time}
                    </span>
                    <span className="px-1.5 py-0.2 rounded bg-rose-600/30 text-rose-200 font-mono text-[10px] font-bold uppercase">
                      {err.error_code || 'ERROR'}
                    </span>
                    {(err.gcode || err.line_number !== null) && (
                      <span className="px-1.5 py-0.2 rounded bg-fc-input border border-fc-borderStrong text-cyan-300 fc-tabular text-[10px]">
                        {err.line_number !== null ? `N${err.line_number} ` : ''}
                        {err.gcode || ''}
                      </span>
                    )}
                    <span className="text-rose-100 font-mono break-all">
                      {err.message}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Filter & Search Toolbar */}
      <div className="px-3 pt-3 pb-2 flex flex-wrap items-center justify-between gap-2 border-b border-fc-borderSubtle">
        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'TX', label: 'TX (G-Code)' },
              { id: 'RX', label: 'RX (Reply)' },
              { id: 'ERR', label: `Errors (${errors.length})` },
              { id: 'SYS', label: 'System' },
            ] as Array<{ id: LogFilter; label: string }>
          ).map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`px-2.5 py-1 rounded-fc-btn text-xs font-medium transition-colors ${
                  active
                    ? 'bg-fc-accent text-fc-accentFg'
                    : 'bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Toggles + Search */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 text-fc-textSecondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideM105}
              onChange={(e) => setHideM105(e.target.checked)}
              className="accent-[var(--fc-accent)] rounded cursor-pointer"
            />
            <span>Hide M105</span>
          </label>

          <label className="flex items-center gap-1.5 text-fc-textSecondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="accent-[var(--fc-accent)] rounded cursor-pointer"
            />
            <span>Auto-scroll</span>
          </label>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-fc-textMuted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter G-code, line, or error..."
              className="w-52 bg-fc-input border border-fc-borderStrong rounded-fc-input pl-7 pr-2 py-1 text-xs text-fc-textPrimary placeholder:text-fc-textMuted focus:outline-none focus:border-fc-accent"
            />
          </div>
        </div>
      </div>

      {/* 5. Monospace Log Stream */}
      <div className="bg-fc-input/70">
        {/* Column Headers */}
        <div className="grid grid-cols-[78px_86px_54px_1fr_84px] gap-2 px-3 py-1.5 border-b border-fc-borderSubtle bg-fc-layer2/60 text-[10px] font-mono uppercase tracking-wider text-fc-textMuted">
          <span>Wall Time</span>
          <span>Sec</span>
          <span>Dir</span>
          <span>G-Code / Firmware Message</span>
          <span className="text-right">Response</span>
        </div>

        <div
          ref={logStreamRef}
          data-testid="serial-log-stream"
          className={`${compact ? 'h-64' : 'h-80'} overflow-y-auto fc-tabular text-[11px] divide-y divide-fc-borderSubtle/40`}
        >
          {visibleLogs.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-fc-textMuted font-sans p-6">
              No serial traffic matching current filters.
            </div>
          ) : (
            visibleLogs.map((entry) => {
              const isErr = entry.direction === 'ERR' || entry.level === 'error';
              const isWarn = entry.direction === 'WARN' || entry.level === 'warning';
              const isTx = entry.direction === 'TX';
              const isRx = entry.direction === 'RX';

              const rowClass = isErr
                ? 'bg-rose-500/15 text-rose-200 border-l-2 border-rose-500'
                : isWarn
                ? 'bg-amber-500/10 text-amber-200 border-l-2 border-amber-500'
                : isTx
                ? 'text-cyan-300 hover:bg-fc-layer2/40'
                : isRx
                ? 'text-emerald-300 hover:bg-fc-layer2/40'
                : 'text-fc-textSecondary hover:bg-fc-layer2/40';

              const dirBadgeClass = isErr
                ? 'bg-rose-500/25 text-rose-200 border-rose-500/50'
                : isWarn
                ? 'bg-amber-500/25 text-amber-200 border-amber-500/50'
                : isTx
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : isRx
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-fc-layer2 text-fc-textSecondary border-fc-borderStrong';

              return (
                <div
                  key={serialLogKey(entry)}
                  className={`grid grid-cols-[78px_86px_54px_1fr_84px] gap-2 px-3 py-1 items-center ${rowClass}`}
                >
                  <span className="text-fc-textMuted truncate">
                    {entry.wall_time}
                  </span>

                  <span>
                    <span
                      className={`inline-block px-1.5 py-0.2 rounded text-[10px] ${
                        isErr
                          ? 'bg-rose-500/30 text-rose-100 font-bold'
                          : 'bg-fc-layer2 text-fc-textSecondary'
                      }`}
                    >
                      @ {entry.session_sec.toFixed(3)}s
                    </span>
                  </span>

                  <span>
                    <span
                      className={`inline-block px-1.5 py-0.2 rounded border text-[10px] font-bold text-center min-w-[40px] ${dirBadgeClass}`}
                    >
                      {entry.direction}
                    </span>
                  </span>

                  <div className="min-w-0 flex items-center gap-1.5 break-all">
                    {entry.line_number !== null && (
                      <span className="px-1 py-0.2 rounded bg-fc-layer2 border border-fc-borderStrong text-fc-textSecondary text-[10px] shrink-0">
                        N{entry.line_number}
                      </span>
                    )}
                    {entry.error_code && (
                      <span className="px-1 py-0.2 rounded bg-rose-600/30 text-rose-200 text-[10px] font-bold shrink-0">
                        {entry.error_code}
                      </span>
                    )}
                    <span className="whitespace-pre-wrap break-words" title={entry.message}>{entry.message}</span>
                  </div>

                  <span
                    className={`text-right ${
                      entry.response_time_ms !== null
                        ? getLatencyColorClass(entry.response_time_ms)
                        : 'text-fc-textMuted'
                    }`}
                  >
                    {entry.response_time_ms !== null
                      ? `${entry.response_time_ms.toFixed(2)} ms`
                      : '—'}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 6. Command Bar + Quick Macros */}
      <div className="p-3 bg-fc-layer2/50 border-t border-fc-borderSubtle space-y-2">
        {actionError && <p role="alert" className="text-xs text-fc-danger">{actionError}</p>}
        {!canSend && <p className="text-xs text-fc-textMuted">{printerState === 'CANCELLING' ? 'Waiting for print cancellation to finish.' : 'Connect to a ready printer to send G-code. Serial history remains available.'}</p>}
        {stats?.last_error && <p className="text-xs text-fc-danger break-words">Last printer error: {stats.last_error}</p>}
        <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            onKeyDown={handleCommandKeyDown}
            aria-label="Marlin G-code command"
            placeholder="Send Marlin G-code (e.g. M114, G28, M503) — Up/Down for history"
            className="flex-1 bg-fc-input border border-fc-borderStrong rounded-fc-input px-3 py-1.5 text-xs text-fc-textPrimary fc-tabular placeholder:text-fc-textMuted focus:outline-none focus:border-fc-accent"
          />
          <button
            type="submit"
            disabled={!canSend || sending || !commandInput.trim()}
            className="px-3.5 py-1.5 rounded-fc-btn bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? 'Sending…' : 'Send'}</span>
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-mono uppercase text-fc-textMuted mr-1">
            Quick Macros:
          </span>
          {QUICK_MACROS.map((macro) => (
            <button
              key={macro}
              type="button"
              disabled={!canSend || sending}
              onClick={() => void submitCommand(macro)}
              className="px-2 py-0.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-[11px] fc-tabular text-fc-textPrimary transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {macro}
            </button>
          ))}
        </div>
        {filteredLogs.length > visibleLogs.length && <p className="text-[10px] text-fc-textMuted">Showing the newest {visibleLogs.length} of {filteredLogs.length} matching entries. Copy includes all filtered entries; Export includes the backend's retained log.</p>}
      </div>
    </div>
  );
};
