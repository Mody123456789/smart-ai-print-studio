import type { SerialLogEntry } from '../components/SerialMonitor';

export type SerialLogFilter = 'ALL' | 'TX' | 'RX' | 'ERR' | 'SYS';

/** A backend restart may reuse seq, but not the event's wall-clock timestamp. */
export function serialLogKey(entry: SerialLogEntry): string {
  return `${entry.timestamp}:${entry.seq}`;
}

export function mergeSerialLogs(
  previous: SerialLogEntry[],
  incoming: SerialLogEntry[],
  { replace = false, limit = 1000 }: { replace?: boolean; limit?: number } = {},
): SerialLogEntry[] {
  const byEvent = new Map<string, SerialLogEntry>();
  if (!replace) for (const entry of previous) byEvent.set(serialLogKey(entry), entry);
  for (const entry of incoming) byEvent.set(serialLogKey(entry), entry);
  const retention = Math.max(0, Math.floor(limit));
  if (!retention) return [];
  return Array.from(byEvent.values())
    .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq)
    .slice(-retention);
}

export function isPrinterConnected(state: string): boolean {
  return ['OPERATIONAL', 'PRINTING', 'PAUSED', 'CANCELLING'].includes(state);
}

function isRoutineM105(entry: SerialLogEntry): boolean {
  // Temperature timeouts and firmware warnings must remain visible with noise hidden.
  if (entry.direction === 'ERR' || entry.direction === 'WARN' ||
      entry.level === 'error' || entry.level === 'warning' || entry.error_code) return false;
  if (/^M105\b/i.test((entry.gcode || '').trim())) return true;
  const message = entry.message.trim();
  return /^(?:TX:\s*)?(?:N\d+\s+)?M105\b/i.test(message) ||
    /^(?:ok\s+)?T(?:\d+)?:\s*-?\d+(?:\.\d+)?\s*\/\s*-?\d/i.test(message);
}

export function filterSerialLogs(
  logs: SerialLogEntry[],
  { filter = 'ALL', hideM105 = false, query = '' }:
    { filter?: SerialLogFilter; hideM105?: boolean; query?: string } = {},
): SerialLogEntry[] {
  const search = query.trim().toLowerCase();
  return logs.filter((entry) => {
    if (hideM105 && isRoutineM105(entry)) return false;
    if (filter === 'TX' && entry.direction !== 'TX') return false;
    if (filter === 'RX' && entry.direction !== 'RX') return false;
    if (filter === 'ERR' && entry.direction !== 'ERR' && entry.level !== 'error' && !entry.error_code) return false;
    if (filter === 'SYS' && entry.direction !== 'SYS' && entry.direction !== 'WARN') return false;
    return !search || [entry.message, entry.gcode || '', entry.error_code || '',
      entry.line_number != null ? `N${entry.line_number}` : '', entry.direction,
      entry.wall_time, entry.level].join(' ').toLowerCase().includes(search);
  });
}

export function serializeSerialLogs(logs: SerialLogEntry[]): string {
  return logs.map((entry) => {
    const line = entry.line_number != null ? `N${entry.line_number} ` : '';
    const job = entry.job_sec != null ? ` [Job @${entry.job_sec.toFixed(3)}s]` : '';
    const error = entry.error_code ? ` [${entry.error_code}]` : '';
    const command = entry.gcode && !entry.message.includes(entry.gcode) ? ` [G-code: ${entry.gcode}]` : '';
    const latency = entry.response_time_ms != null ? ` [${entry.response_time_ms.toFixed(2)} ms]` : '';
    return `[${entry.wall_time}] [@${entry.session_sec.toFixed(3)}s]${job} [${entry.direction}]${error} ${line}${entry.message}${command}${latency}`;
  }).join('\n');
}
