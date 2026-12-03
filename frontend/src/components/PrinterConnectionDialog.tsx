import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Plug, RefreshCw, X } from 'lucide-react';
import {
  connectPrinter, getAppSettings, getSerialPorts, SERIAL_BAUDRATES,
} from '../api/appSettings';
import type { PrinterConnectResponse, SerialPortInfo } from '../api/appSettings';
import { FcButton } from './ui/FcPrimitives';

interface PrinterConnectionDialogProps {
  open: boolean;
  onClose: () => void;
  onConnected: (response: PrinterConnectResponse) => void;
}

export const PrinterConnectionDialog: React.FC<PrinterConnectionDialogProps> = ({ open, onClose, onConnected }) => {
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [port, setPort] = useState('');
  const [baudrate, setBaudrate] = useState<number>(115200);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const refreshIdRef = useRef(0);
  const connectingRef = useRef(false);
  const baudEditedRef = useRef(false);

  const refreshPorts = useCallback(async () => {
    const requestId = ++refreshIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await getSerialPorts();
      if (requestId !== refreshIdRef.current) return;
      setPorts(list);
      setPort((current) => list.some((item) => item.device === current) ? current : '');
    } catch (err) {
      if (requestId === refreshIdRef.current) {
        setPorts([]);
        setPort('');
        setError(err instanceof Error ? err.message : 'Unable to list serial ports.');
      }
    } finally {
      if (requestId === refreshIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const controller = new AbortController();
    setError(null);
    setPort('');
    baudEditedRef.current = false;
    void refreshPorts();
    // Settings seed the selectors; connection always remains an explicit USB action.
    void getAppSettings(controller.signal).then((settings) => {
      if (controller.signal.aborted) return;
      if (!baudEditedRef.current && !connectingRef.current && SERIAL_BAUDRATES.includes(settings.printer.baudrate as typeof SERIAL_BAUDRATES[number])) {
        setBaudrate(settings.printer.baudrate);
      }
    }).catch(() => { /* Available ports and standard firmware baud choices remain usable. */ });
    dialogRef.current?.focus();
    return () => {
      controller.abort();
      ++refreshIdRef.current;
      previousFocus?.focus();
    };
  }, [open, refreshPorts]);

  const handleConnect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (connectingRef.current || loading || !ports.some((item) => item.device === port)) return;
    connectingRef.current = true;
    setConnecting(true);
    setError(null);
    try {
      const response = await connectPrinter({ port, baudrate, simulator: false });
      if (!response.success) {
        setError(response.error || `Connection failed (${response.state}).`);
        return;
      }
      onConnected(response);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach the printer service.');
    } finally {
      connectingRef.current = false;
      setConnecting(false);
    }
  };

  if (!open) return null;
  const portAvailable = ports.some((item) => item.device === port);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="printer-connect-title"
        aria-describedby="printer-connect-description" tabIndex={-1} data-testid="printer-connection-dialog"
        className="w-full max-w-lg bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl text-fc-textPrimary outline-none"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !connecting) onClose();
          if (event.key === 'Tab') {
            const controls = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), [href]');
            if (!controls?.length) return;
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
              event.preventDefault(); last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault(); first.focus();
            }
          }
        }}>
        <div className="px-5 py-4 border-b border-fc-borderSubtle flex items-center justify-between gap-3">
          <h2 id="printer-connect-title" className="text-sm font-semibold flex items-center gap-2">
            <Plug className="w-4 h-4 text-fc-accentBright" /> Connect USB printer
          </h2>
          <FcButton variant="ghost" size="xs" onClick={onClose} disabled={connecting} aria-label="Close printer connection">
            <X className="w-4 h-4" />
          </FcButton>
        </div>
        <form onSubmit={(event) => void handleConnect(event)} className="p-5 space-y-4">
          <p id="printer-connect-description" className="text-xs text-fc-textSecondary leading-relaxed">
            Connect the printer's USB-B data cable, select its serial port, and match the baud rate configured in Marlin firmware.
          </p>
          <div className="space-y-1.5">
            <label htmlFor="printer-connect-port" className="text-xs font-medium text-fc-textSecondary">Serial port</label>
            <div className="flex items-center gap-2">
              <select id="printer-connect-port" value={portAvailable ? port : ''} disabled={loading || connecting || !ports.length}
                onChange={(event) => { setPort(event.target.value); setError(null); }}
                className="flex-1 min-w-0 h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs disabled:opacity-50">
                <option value="">{loading ? 'Scanning serial ports…' : ports.length ? 'Select the printer serial port' : 'No serial ports detected'}</option>
                {ports.map((item) => <option key={item.device} value={item.device}>{item.device}{item.description ? ` — ${item.description}` : ''}</option>)}
              </select>
              <FcButton onClick={() => void refreshPorts()} disabled={loading || connecting} title="Refresh serial ports">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </FcButton>
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="printer-connect-baud" className="text-xs font-medium text-fc-textSecondary">Firmware baud rate</label>
            <select id="printer-connect-baud" value={baudrate} disabled={connecting}
              onChange={(event) => { baudEditedRef.current = true; setBaudrate(Number(event.target.value)); setError(null); }}
              className="w-full h-8 bg-fc-input border border-fc-borderStrong rounded-fc-input px-2 text-xs fc-tabular disabled:opacity-50">
              {SERIAL_BAUDRATES.map((value) => <option key={value} value={value}>{value} baud</option>)}
            </select>
          </div>
          {!loading && !ports.length && <p className="text-xs text-fc-textMuted leading-relaxed">
            Check printer power, the USB data cable, and the board's USB driver. Close other printer applications that may hold the port, then refresh.
          </p>}
          {!!ports.length && <p className="text-xs text-fc-textMuted leading-relaxed">Select the USB printer by its description. Bluetooth and Intel management ports are usually unrelated to the printer.</p>}
          {error && <div role="alert" className="flex items-start gap-2 rounded-fc-input bg-fc-danger/10 border border-fc-danger/40 px-3 py-2 text-xs text-fc-danger break-words">
            <AlertTriangle className="w-4 h-4 shrink-0" /><span>{error}</span>
          </div>}
          {connecting && <p role="status" className="text-xs text-fc-textSecondary">Waiting for Marlin firmware to respond on {port} at {baudrate} baud…</p>}
          <div className="pt-2 flex justify-end gap-2">
            <FcButton onClick={onClose} disabled={connecting}>Cancel</FcButton>
            <FcButton type="submit" variant="primary" disabled={connecting || loading || !portAvailable}>
              {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
              {connecting ? 'Connecting…' : 'Connect'}
            </FcButton>
          </div>
        </form>
      </div>
    </div>
  );
};
