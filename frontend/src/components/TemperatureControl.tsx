import React, { useEffect, useRef, useState } from 'react';
import type { SerialLogEntry } from './SerialMonitor';

interface TemperatureControlProps {
  heater: 'tool0' | 'bed';
  actual: number;
  target: number;
  connected: boolean;
  enabled: boolean;
  logs: SerialLogEntry[];
  waitingFor?: string | null;
  onSet: (target: number) => boolean | Promise<boolean>;
}

type RequestState = {
  phase: 'idle' | 'sending' | 'queued' | 'accepted' | 'error';
  value: number;
  afterSeq: number;
  error?: string;
};

export const TemperatureControl: React.FC<TemperatureControlProps> = ({
  heater, actual, target, connected, enabled, logs, waitingFor, onSet,
}) => {
  const hotend = heater === 'tool0';
  const label = hotend ? 'Hotend' : 'Bed';
  const maximum = hotend ? 300 : 130;
  const preset = hotend ? 215 : 60;
  const command = hotend ? 'M104' : 'M140';
  const [draft, setDraft] = useState(String(target > 0 ? target : preset));
  const [request, setRequest] = useState<RequestState>({ phase: 'idle', value: 0, afterSeq: 0 });
  const [validationError, setValidationError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const sendingRef = useRef(false);
  const requestRef = useRef(request);
  requestRef.current = request;
  const generationRef = useRef(0);

  useEffect(() => {
    if (!dirtyRef.current && !['sending', 'queued'].includes(requestRef.current.phase)) {
      const requestedOff = requestRef.current.phase === 'accepted' && requestRef.current.value === 0;
      setDraft(String(target > 0 ? target : requestedOff ? 0 : preset));
    }
  }, [target, preset]);

  useEffect(() => {
    if (enabled) return;
    generationRef.current += 1;
    sendingRef.current = false;
    setRequest(previous => ['sending', 'queued'].includes(previous.phase)
      ? { ...previous, phase: 'error', error: 'Request not confirmed. Check the connection and live target.' }
      : previous);
  }, [enabled]);

  useEffect(() => {
    if (request.phase !== 'queued') return;
    const transmittedLines = new Set<number>();
    const acknowledged = logs.some(entry => {
      if (entry.seq <= request.afterSeq || entry.line_number === null) return false;
      const match = (entry.gcode || '').match(/^(M104|M140)\s+S([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s|$)/i);
      if (!match || match[1].toUpperCase() !== command || Number(match[2]) !== request.value) return false;
      if (entry.direction === 'TX') transmittedLines.add(entry.line_number);
      return entry.direction === 'RX' && entry.acknowledged === true && transmittedLines.has(entry.line_number);
    });
    if (acknowledged) setRequest(previous => previous === request ? { ...previous, phase: 'accepted' } : previous);
  }, [logs, request, command]);

  const queuedSame = (value: number) => request.phase === 'queued' && request.value === value;

  const submit = async (text: string, updateDraft = false) => {
    if (!enabled || sendingRef.current) return;
    const value = text.trim() === '' ? NaN : Number(text);
    if (!Number.isFinite(value) || value < 0 || value > maximum) {
      setValidationError(`Enter a temperature from 0 to ${maximum}°C.`);
      return;
    }
    setValidationError(null);
    if (updateDraft) setDraft(String(value));
    if (queuedSame(value)) return;
    dirtyRef.current = false;
    // Off must still be sent when an earlier heating request is unconfirmed.
    if (value !== 0 && target === value && ['idle', 'accepted'].includes(request.phase)) {
      setRequest({ phase: 'accepted', value, afterSeq: 0 });
      return;
    }
    const afterSeq = logs.reduce((latest, entry) => Math.max(latest, entry.seq), 0);
    const generation = ++generationRef.current;
    sendingRef.current = true;
    setRequest({ phase: 'sending', value, afterSeq });
    try {
      const accepted = await onSet(value);
      if (generation !== generationRef.current) return;
      setRequest({ phase: accepted ? 'queued' : 'error', value, afterSeq,
        ...(!accepted ? { error: 'Request not confirmed. Check the connection and live target before retrying.' } : {}) });
    } catch (error) {
      if (generation === generationRef.current) setRequest({ phase: 'error', value, afterSeq,
        error: error instanceof Error ? error.message : 'Temperature request failed.' });
    } finally {
      if (generation === generationRef.current) sendingRef.current = false;
    }
  };

  const draftValue = draft.trim() === '' ? NaN : Number(draft);
  const sending = request.phase === 'sending';
  const status = validationError || (request.phase === 'sending' ? `Sending ${request.value}°C…`
    : request.phase === 'queued' ? `Queued ${request.value}°C — ${waitingFor ? `waiting for ${waitingFor}` : 'awaiting printer acknowledgement'}`
    : request.phase === 'accepted' ? `Target ${request.value}°C accepted`
    : request.phase === 'error' ? request.error : '');
  const hasError = Boolean(validationError) || request.phase === 'error';

  return (
    <div aria-label={`${label} temperature controls`} className="bg-fc-layer2 p-2.5 rounded-fc-card border border-fc-borderSubtle space-y-2 text-xs">
      <div className="flex items-center justify-between">
        <div>
          <span className="text-fc-textMuted block text-[10px] font-mono">{hotend ? 'HOTEND' : 'HEATED BED'}</span>
          <span className={`${hotend ? 'text-fc-danger' : 'text-fc-info'} font-bold text-base fc-tabular`}>{connected ? actual.toFixed(0) : '—'}</span>
          <span className="text-fc-textMuted fc-tabular">/{connected ? target.toFixed(0) : '—'}°C</span>
        </div>
        <div className="flex gap-1">
          <button type="button" disabled={sending || queuedSame(preset)} onClick={() => void submit(String(preset), true)} className="px-2 py-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-[10px] fc-tabular disabled:opacity-50">{preset}</button>
          <button type="button" disabled={sending || queuedSame(0)} onClick={() => void submit('0', true)} className="px-2 py-1 bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary rounded-fc-btn text-[10px] disabled:opacity-50">Off</button>
        </div>
      </div>
      <form noValidate onSubmit={event => { event.preventDefault(); void submit(draft); }} className="flex items-center gap-1">
        <input type="number" min={0} max={maximum} step="any" required value={draft}
          onChange={event => { dirtyRef.current = true; setValidationError(null); setDraft(event.target.value); }}
          aria-label={`${label} target temperature`}
          className="w-full h-6 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-[11px] text-fc-textPrimary fc-tabular focus:outline-none focus:border-fc-accent" />
        <button type="submit" aria-label={`Set ${label.toLowerCase()} target temperature`} disabled={sending || queuedSame(draftValue)}
          className="h-6 px-2.5 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg rounded-fc-btn text-[10px] font-semibold cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-wait">
          {sending ? 'Sending…' : queuedSame(draftValue) ? 'Queued' : 'Set'}
        </button>
      </form>
      <p role={hasError ? 'alert' : 'status'} aria-live="polite" className={`min-h-[14px] text-[10px] leading-relaxed ${hasError ? 'text-fc-danger' : 'text-fc-textMuted'}`}>{status}</p>
    </div>
  );
};
