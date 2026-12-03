export interface PrinterSettings {
  connection: 'serial' | 'simulator';
  port: string | null;
  baudrate: number;
  auto_connect: boolean;
  brand: string | null;
  model: string | null;
  bed_x: number;
  bed_y: number;
  bed_z: number;
  nozzle_diameter: number;
}

export interface CameraSettings {
  id: number | null;
}

export interface AiSettings {
  enabled: boolean;
}

export interface AppSettings {
  setup_completed: boolean;
  tutorial_completed: boolean;
  printer: PrinterSettings;
  camera: CameraSettings;
  ai: AiSettings;
}

export interface PartialAppSettings {
  setup_completed?: boolean;
  tutorial_completed?: boolean;
  printer?: Partial<PrinterSettings>;
  camera?: Partial<CameraSettings>;
  ai?: Partial<AiSettings>;
}

export interface SerialPortInfo {
  device: string;
  description: string;
  hwid: string;
}

// Keep aligned with backend.config.app_settings.VALID_BAUDRATES.
export const SERIAL_BAUDRATES = [115200, 250000, 57600, 38400, 230400, 500000, 1000000, 19200, 9600] as const;

export interface PrinterConnectRequest {
  port?: string | null;
  baudrate?: number;
  simulator?: boolean;
}

export interface PrinterConnectResponse {
  success: boolean;
  state: string;
  port?: string | null;
  baudrate?: number;
  simulator?: boolean;
  error?: string | null;
}

export interface SlicerPrinterProfile {
  id: string;
  name: string;
  bed_x?: number;
  bed_y?: number;
  bed_z?: number;
  nozzle_diameter?: number;
  max_layer_height?: number;
  default_filament?: string;
  default_process?: string;
}

export interface CameraInfo {
  id: number;
  name: string;
  available?: boolean;
}

export interface SystemStatusResponse {
  status: string;
  printer_state?: string;
  simulator?: boolean;
  port?: string | null;
  ai_enabled?: boolean;
  ai_risk?: number;
  ai_halted?: boolean;
}

async function readJsonSafe<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) {
    return {} as T;
  }
  return JSON.parse(text) as T;
}

export async function getSystemStatus(signal?: AbortSignal): Promise<SystemStatusResponse> {
  const res = await fetch('/api/status', { signal });
  if (!res.ok) {
    throw new Error(`Status check failed (HTTP ${res.status})`);
  }
  return readJsonSafe<SystemStatusResponse>(res);
}

export async function getAppSettings(signal?: AbortSignal): Promise<AppSettings> {
  const res = await fetch('/api/app/settings', { signal });
  if (!res.ok) {
    throw new Error(`Failed to load app settings (HTTP ${res.status})`);
  }
  return readJsonSafe<AppSettings>(res);
}

export async function updateAppSettings(patch: PartialAppSettings): Promise<AppSettings> {
  const res = await fetch('/api/app/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const data = await readJsonSafe<{ detail?: string; error?: string }>(res).catch(() => ({} as { detail?: string; error?: string }));
    throw new Error(data.detail || data.error || `Failed to save settings (HTTP ${res.status})`);
  }
  return readJsonSafe<AppSettings>(res);
}

export async function getSerialPorts(signal?: AbortSignal): Promise<SerialPortInfo[]> {
  const res = await fetch('/api/serial/ports', { signal });
  if (!res.ok) {
    throw new Error(`Failed to list serial ports (HTTP ${res.status})`);
  }
  const data = await readJsonSafe<{ ports?: SerialPortInfo[] }>(res);
  return Array.isArray(data.ports) ? data.ports : [];
}

export async function connectPrinter(
  payload: PrinterConnectRequest = {}
): Promise<PrinterConnectResponse> {
  const res = await fetch('/api/printer/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const parsed = await readJsonSafe<unknown>(res).catch(() => null);
  const data = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Partial<PrinterConnectResponse> & { detail?: string } : {};
  const state = typeof data.state === 'string' && data.state ? data.state : 'ERROR';
  const firmwareReady = ['OPERATIONAL', 'PRINTING', 'PAUSED'].includes(state);
  const unexpectedSimulator = payload.simulator === false && data.simulator === true;
  const success = res.ok && data.success === true && firmwareReady && !unexpectedSimulator;
  const reportedError = typeof data.error === 'string' ? data.error :
    typeof data.detail === 'string' ? data.detail : null;
  return {
    success,
    state,
    port: data.port ?? payload.port ?? null,
    baudrate: data.baudrate ?? payload.baudrate,
    simulator: data.simulator ?? payload.simulator,
    error: success ? null : reportedError || (unexpectedSimulator
      ? 'USB connection returned a simulator instead of the selected printer.'
      : !res.ok ? `Connection failed (HTTP ${res.status})`
      : `Printer connection was not confirmed ready (${state}). Check the port and firmware baud rate.`),
  };
}

export async function getSlicerBrands(signal?: AbortSignal): Promise<string[]> {
  const res = await fetch('/api/slicer/brands', { signal });
  if (!res.ok) {
    throw new Error(`Failed to load printer brands (HTTP ${res.status})`);
  }
  const data = await readJsonSafe<{ brands?: string[] }>(res);
  return Array.isArray(data.brands) ? data.brands : [];
}

export async function getSlicerPrinters(
  brand: string,
  signal?: AbortSignal
): Promise<SlicerPrinterProfile[]> {
  const res = await fetch(`/api/slicer/printers/${encodeURIComponent(brand)}`, { signal });
  if (!res.ok) {
    throw new Error(`Failed to load printers for ${brand} (HTTP ${res.status})`);
  }
  const data = await readJsonSafe<{ printers?: SlicerPrinterProfile[] } | SlicerPrinterProfile[]>(res);
  if (Array.isArray(data)) {
    return data;
  }
  return Array.isArray(data.printers) ? data.printers : [];
}

export async function getAvailableCameras(
  signal?: AbortSignal
): Promise<{ cameras: CameraInfo[]; active_camera: number | null }> {
  const res = await fetch('/api/ai/cameras', { signal });
  if (!res.ok) {
    throw new Error(`Failed to list cameras (HTTP ${res.status})`);
  }
  const data = await readJsonSafe<{ cameras?: CameraInfo[]; active_camera?: number | null }>(res);
  return {
    cameras: Array.isArray(data.cameras) ? data.cameras : [],
    active_camera: data.active_camera ?? null,
  };
}

export async function switchCamera(cameraId: number): Promise<{ status: string; active_camera: number }> {
  const res = await fetch(`/api/ai/camera/switch?camera_id=${encodeURIComponent(String(cameraId))}`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(`Failed to switch camera (HTTP ${res.status})`);
  }
  return readJsonSafe<{ status: string; active_camera: number }>(res);
}

export async function toggleAiGuard(enabled: boolean): Promise<{ status: string; enabled: boolean }> {
  const res = await fetch(`/api/ai/toggle?enabled=${encodeURIComponent(String(enabled))}`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(`Failed to toggle AI Guard (HTTP ${res.status})`);
  }
  return readJsonSafe<{ status: string; enabled: boolean }>(res);
}
