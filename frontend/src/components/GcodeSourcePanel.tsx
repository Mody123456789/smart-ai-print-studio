import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react';

interface SourcePage {
  filename: string;
  start_line: number;
  total_lines: number;
  lines: string[];
}

interface GcodeSourcePanelProps {
  filename: string;
  sourceLineCount?: number;
  layer: number;
  layerData?: any;
  sliceResult?: any;
  isActive?: boolean;
  onClose: () => void;
  onSelectLine?: (line: number) => void;
}

export function normalizeSourcePage(value: any): SourcePage {
  if (!value || typeof value.filename !== 'string' || !value.filename ||
      !Number.isInteger(value.start_line) || value.start_line < 1 ||
      !Number.isInteger(value.total_lines) || value.total_lines < 0 ||
      !Array.isArray(value.lines) || !value.lines.every((line: any) => typeof line === 'string') ||
      value.lines.length > 200 ||
      (value.lines.length > 0 && value.start_line + value.lines.length - 1 > value.total_lines)) {
    throw new Error('The G-code source response is invalid.');
  }
  return { filename: value.filename, start_line: value.start_line,
    total_lines: value.total_lines, lines: value.lines };
}

export function sourcePageStart(line: number, total: number, pageSize = 200): number {
  const count = Number.isFinite(total) && total > 0 ? Math.floor(total) : 1;
  const requested = Number.isFinite(line) ? Math.floor(line) : 1;
  const clamped = Math.min(count, Math.max(1, requested));
  return Math.floor((clamped - 1) / pageSize) * pageSize + 1;
}

export function sourceUrl(filename: string, startLine: number): string {
  return `/api/files/gcode/${encodeURIComponent(filename)}?start_line=${startLine}&limit=200`;
}

export function sourceRange(layerData: any): [number, number] | null {
  const start = layerData?.source_line_start, end = layerData?.source_line_end;
  return Number.isInteger(start) && start > 0 && Number.isInteger(end) && end >= start ? [start, end] : null;
}

export function targetsAtLine(commands: any, sourceLine: number): Array<{ heater: string; target: number; source_line: number }> {
  const current = new Map<string, { heater: string; target: number; source_line: number }>();
  for (const command of Array.isArray(commands) ? commands : []) {
    if (typeof command?.heater === 'string' && Number.isFinite(command.target) &&
        Number.isInteger(command.source_line) && command.source_line > 0 && command.source_line <= sourceLine) {
      current.set(command.heater, { heater: command.heater, target: command.target, source_line: command.source_line });
    }
  }
  return [...current.values()];
}

function dimensionsText(value: any): string | null {
  const values = [value?.width, value?.depth, value?.height];
  return values.every((v) => Number.isFinite(v) && v >= 0)
    ? `${values.map((v) => Number(v.toFixed(2))).join(' × ')} mm` : null;
}

export const GcodeSourcePanel: React.FC<GcodeSourcePanelProps> = ({
  filename, sourceLineCount, layer, layerData, sliceResult, isActive = true, onClose, onSelectLine,
}) => {
  const range = sourceRange(layerData);
  const [startLine, setStartLine] = useState(1);
  const [page, setPage] = useState<SourcePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [followLayer, setFollowLayer] = useState(true);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [jump, setJump] = useState('');
  const [retry, setRetry] = useState(0);
  const codeRef = useRef<HTMLDivElement>(null);
  const total = page?.total_lines ?? sourceLineCount ?? 0;

  useEffect(() => {
    setPage(null);
    setError(null);
    setStartLine(1);
    setSelectedLine(null);
    setFollowLayer(true);
    setJump('');
  }, [filename]);

  useEffect(() => {
    if (!followLayer || !range) return;
    setStartLine(sourcePageStart(range[0], sourceLineCount || total || range[1]));
    setSelectedLine(range[0]);
  }, [filename, range?.[0], range?.[1], sourceLineCount, followLayer]);

  useEffect(() => {
    if (!isActive || !filename) return;
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    setPage(null);
    fetch(sourceUrl(filename, startLine), { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.detail || `Could not load G-code source (HTTP ${response.status}).`);
        }
        return normalizeSourcePage(await response.json());
      })
      .then((value) => { if (!abort.signal.aborted) setPage(value); })
      .catch((failure) => {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load G-code source.');
      })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [filename, startLine, retry, isActive]);

  useEffect(() => {
    if (selectedLine != null && page) {
      codeRef.current?.querySelector(`[data-source-line="${selectedLine}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedLine, page]);

  const feedrates = useMemo(() => Object.values(layerData?.path_metadata || {})
    .flatMap((items: any) => Array.isArray(items) ? items : [])
    .map((metadata: any) => metadata?.[6])
    .filter((value: any) => Number.isFinite(value) && value > 0), [layerData]);
  const feedrateText = feedrates.length
    ? `${(feedrates.reduce((minimum: number, value: number) => Math.min(minimum, value), Infinity) / 60).toFixed(1)}–${(feedrates.reduce((maximum: number, value: number) => Math.max(maximum, value), 0) / 60).toFixed(1)} mm/s` : null;
  const bounds = dimensionsText(sliceResult?.model_dimensions || sliceResult?.dimensions);
  const deposition = dimensionsText(sliceResult?.deposition_dimensions);
  const temperatureLine = selectedLine ?? range?.[0] ?? sourceLineCount ?? Infinity;
  const temperatures = targetsAtLine(sliceResult?.temperature_commands, temperatureLine);

  const moveTo = (line: number) => {
    const clamped = Math.max(1, Math.min(total || 1, Math.floor(line)));
    setFollowLayer(false);
    setStartLine(sourcePageStart(clamped, total));
    setSelectedLine(clamped);
    setJump(String(clamped));
    onSelectLine?.(clamped);
  };

  return (
    <aside aria-label="G-code source" className="w-[min(42vw,440px)] min-w-[300px] max-w-[50vw] shrink-0 border-l border-fc-borderStrong bg-fc-layer1 flex flex-col min-h-0 text-xs select-text">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5 border-b border-fc-borderSubtle">
        <div className="min-w-0">
          <h3 className="font-semibold text-fc-textPrimary">G-code source</h3>
          <p className="text-[11px] text-fc-textMuted truncate" title={filename}>{filename}</p>
        </div>
        <button type="button" aria-label="Close G-code source" onClick={onClose} className="p-1 rounded hover:bg-white/10 text-fc-textSecondary"><X className="w-4 h-4" /></button>
      </div>
      <div className="px-3 py-2 border-b border-fc-borderSubtle space-y-1.5 text-[11px] text-fc-textSecondary">
        <div className="flex flex-wrap justify-between gap-2">
          <span>{total ? `${total.toLocaleString()} original lines` : 'Original file lines'}</span>
          <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={followLayer} onChange={(event) => setFollowLayer(event.target.checked)} className="accent-[var(--fc-accent)]" />Follow layer</label>
        </div>
        <p className="text-fc-textPrimary">Layer {layer}{range ? `: lines ${range[0].toLocaleString()}–${range[1].toLocaleString()}` : ': source range unavailable'}</p>
        {bounds && <p>{sliceResult?.model_dimensions ? 'Model toolpaths' : 'Deposited toolpaths'}: {bounds}</p>}
        {deposition && deposition !== bounds && <p>All deposited paths: {deposition}</p>}
        {feedrateText && <p>Deposition feedrate: {feedrateText}</p>}
        {temperatures.length > 0 && <p>Targets at line {Number.isFinite(temperatureLine) ? temperatureLine.toLocaleString() : 'end'}: {temperatures.map((command) => `${command.heater === 'bed' ? 'Bed' : command.heater.replace('tool', 'Tool ')} ${command.target} °C`).join(', ')}</p>}
        {Array.isArray(sliceResult?.warnings) && sliceResult.warnings.length > 0 && (
          <div className="text-amber-400 max-h-16 overflow-y-auto" role="status">{sliceResult.warnings.map((warning: any, index: number) => <p key={index}>{typeof warning === 'string' ? warning : `${warning.source_line ? `Line ${warning.source_line}: ` : ''}${warning.message || 'Unsupported G-code command'}`}</p>)}</div>
        )}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); const line = Number(jump); if (Number.isFinite(line) && line >= 1) moveTo(line); }} className="flex items-center gap-2 px-3 py-2 border-b border-fc-borderSubtle">
        <label htmlFor="gcode-source-jump" className="shrink-0 text-fc-textSecondary">Go to line</label>
        <input id="gcode-source-jump" type="number" min="1" max={total || undefined} value={jump} onChange={(event) => setJump(event.target.value)} className="min-w-0 w-24 flex-1 px-2 py-1 rounded border border-fc-borderStrong bg-fc-canvas text-fc-textPrimary outline-none focus:border-fc-accent" />
        <button type="submit" disabled={!jump || !total} className="px-2.5 py-1 rounded bg-fc-accent text-fc-accentFg disabled:opacity-40">Go</button>
      </form>
      <div className="flex-1 min-h-0 overflow-auto bg-fc-canvas font-mono text-[11px] leading-5" ref={codeRef} aria-busy={loading} data-testid="gcode-source-lines">
        {loading && <p className="px-3 py-4 text-fc-textMuted font-sans">Loading original G-code…</p>}
        {error && <div role="alert" className="px-3 py-4 font-sans text-fc-danger"><p>{error}</p><button type="button" onClick={() => setRetry((value) => value + 1)} className="mt-2 inline-flex items-center gap-1 text-fc-textPrimary"><RefreshCw className="w-3 h-3" />Retry</button></div>}
        {page?.lines.map((line, index) => {
          const number = page.start_line + index;
          const inLayer = !!range && number >= range[0] && number <= range[1];
          return <div key={number} data-source-line={number} aria-current={number === selectedLine ? 'true' : undefined} onClick={() => { setSelectedLine(number); setFollowLayer(false); onSelectLine?.(number); }} className={`flex min-w-max cursor-text ${number === selectedLine ? 'bg-fc-accent/20' : inLayer ? 'bg-fc-accent/5' : ''}`}>
            <span className={`sticky left-0 w-14 pr-3 pl-2 text-right shrink-0 select-none ${inLayer ? 'text-fc-accentBright bg-fc-layer2' : 'text-fc-textMuted bg-fc-layer1'}`}>{number}</span>
            <code className={`whitespace-pre pr-4 ${line.trimStart().startsWith(';') ? 'text-fc-textMuted' : 'text-fc-textPrimary'}`}>{line}</code>
          </div>;
        })}
        {page && page.lines.length === 0 && <p className="px-3 py-4 font-sans text-fc-textMuted">This file has no source lines.</p>}
      </div>
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-fc-borderSubtle text-fc-textSecondary">
        <button type="button" aria-label="Previous G-code page" disabled={loading || startLine <= 1} onClick={() => { setFollowLayer(false); setStartLine(Math.max(1, startLine - 200)); }} className="p-1 rounded hover:bg-white/10 disabled:opacity-30"><ChevronLeft className="w-4 h-4" /></button>
        <span className="fc-tabular">{page?.lines.length ? `${page.start_line.toLocaleString()}–${(page.start_line + page.lines.length - 1).toLocaleString()} of ${page.total_lines.toLocaleString()}` : '200 lines per page'}</span>
        <button type="button" aria-label="Next G-code page" disabled={loading || !page || startLine + 200 > total} onClick={() => { setFollowLayer(false); setStartLine(startLine + 200); }} className="p-1 rounded hover:bg-white/10 disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
      </div>
    </aside>
  );
};
