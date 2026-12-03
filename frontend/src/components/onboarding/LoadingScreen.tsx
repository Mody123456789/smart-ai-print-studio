import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react';
import {
  AppSettings,
  CameraInfo,
  SystemStatusResponse,
  getAppSettings,
  getAvailableCameras,
  getSlicerBrands,
  getSystemStatus,
} from '../../api/appSettings';
import { LogoMark } from '../brand/Logo';
import { FcButton } from '../ui/FcPrimitives';

export interface LoadingBootMeta {
  brands: string[];
  cameras: CameraInfo[];
  status?: SystemStatusResponse;
}

export interface LoadingScreenProps {
  onReady: (settings: AppSettings, meta?: LoadingBootMeta) => void;
}

type StepStatus = 'pending' | 'running' | 'done' | 'warning' | 'error';

interface BootStepState {
  id: 'backend' | 'settings' | 'profiles' | 'cameras';
  label: string;
  status: StepStatus;
  detail: string;
}

const INITIAL_STEPS: BootStepState[] = [
  { id: 'backend', label: 'Backend server', status: 'pending', detail: 'Waiting to connect' },
  { id: 'settings', label: 'Load app settings', status: 'pending', detail: 'Queued' },
  { id: 'profiles', label: 'Printer profiles', status: 'pending', detail: 'Queued' },
  { id: 'cameras', label: 'Cameras', status: 'pending', detail: 'Queued' },
];

const POLL_INTERVAL_MS = 400;
const BACKEND_TIMEOUT_MS = 20_000;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export const LoadingScreen: React.FC<LoadingScreenProps> = ({ onReady }) => {
  const [steps, setSteps] = useState<BootStepState[]>(INITIAL_STEPS);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [runCounter, setRunCounter] = useState<number>(0);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const updateStep = useCallback(
    (id: BootStepState['id'], patch: Partial<BootStepState>) => {
      setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active = true;

    const runBootSequence = async () => {
      setFatalError(null);
      setSteps(INITIAL_STEPS);

      // Step 1: Poll GET /api/status every 400ms until HTTP 200 (20s timeout)
      const startTime = Date.now();
      let attempt = 0;
      let systemStatus: SystemStatusResponse | undefined;

      while (active && !signal.aborted) {
        attempt += 1;
        updateStep('backend', {
          status: 'running',
          detail: `Checking /api/status (attempt ${attempt})`,
        });

        try {
          systemStatus = await getSystemStatus(signal);
          updateStep('backend', {
            status: 'done',
            detail: `Online (attempt ${attempt})`,
          });
          break;
        } catch (err: any) {
          if (signal.aborted || err?.name === 'AbortError') return;
          const elapsed = Date.now() - startTime;
          if (elapsed >= BACKEND_TIMEOUT_MS) {
            const msg = 'Backend server did not respond within 20s.';
            updateStep('backend', {
              status: 'error',
              detail: `${msg} (${attempt} attempts)`,
            });
            setFatalError(msg);
            return;
          }
          try {
            await sleepAbortable(POLL_INTERVAL_MS, signal);
          } catch {
            return;
          }
        }
      }

      if (!active || signal.aborted) return;

      // Step 2: Load app settings
      let settings: AppSettings;
      updateStep('settings', { status: 'running', detail: 'Fetching preferences…' });
      try {
        settings = await getAppSettings(signal);
        updateStep('settings', {
          status: 'done',
          detail: settings.setup_completed ? 'Configuration loaded' : 'First-time setup required',
        });
      } catch (err: any) {
        if (signal.aborted || err?.name === 'AbortError') return;
        const msg = err?.message || 'Unable to load app settings.';
        updateStep('settings', { status: 'error', detail: msg });
        setFatalError(msg);
        return;
      }

      if (!active || signal.aborted) return;

      // Step 3: Printer profiles
      let brands: string[] = [];
      updateStep('profiles', { status: 'running', detail: 'Indexing printer brands…' });
      try {
        brands = await getSlicerBrands(signal);
        updateStep('profiles', {
          status: 'done',
          detail: `${brands.length} brands available`,
        });
      } catch (err: any) {
        if (signal.aborted || err?.name === 'AbortError') return;
        const msg = err?.message || 'Unable to load printer profiles.';
        updateStep('profiles', { status: 'error', detail: msg });
        setFatalError(msg);
        return;
      }

      if (!active || signal.aborted) return;

      // Step 4: Cameras (non-blocking)
      let cameras: CameraInfo[] = [];
      updateStep('cameras', { status: 'running', detail: 'Scanning camera devices…' });
      try {
        const camRes = await getAvailableCameras(signal);
        cameras = camRes.cameras;
        updateStep('cameras', {
          status: 'done',
          detail:
            cameras.length > 0
              ? `${cameras.length} camera source${cameras.length === 1 ? '' : 's'} detected`
              : 'No cameras detected',
        });
      } catch (err: any) {
        if (signal.aborted || err?.name === 'AbortError') return;
        updateStep('cameras', {
          status: 'warning',
          detail: err?.message || 'Camera scan unavailable (continuing without camera)',
        });
      }

      if (!active || signal.aborted) return;

      onReadyRef.current(settings, { brands, cameras, status: systemStatus });
    };

    void runBootSequence();

    return () => {
      active = false;
      controller.abort();
    };
  }, [runCounter, updateStep]);

  const completedCount = steps.filter(
    (s) => s.status === 'done' || s.status === 'warning'
  ).length;
  const progressPct = Math.round((completedCount / steps.length) * 100);

  return (
    <div
      data-testid="loading-screen"
      className="fixed inset-0 z-50 bg-fc-canvas text-fc-textPrimary flex items-center justify-center p-6 select-none"
    >
      <div className="w-full max-w-md bg-fc-layer1 border border-fc-borderStrong rounded-fc-card shadow-2xl p-6 space-y-6">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center gap-3">
          <LogoMark size={84} pulseEye />
          <div>
            <h1 className="text-xl font-bold tracking-tight text-fc-textPrimary">
              SmartPrint <span style={{ color: 'var(--fc-accent-bright)' }}>AI</span>
            </h1>
            <p className="text-xs text-fc-textMuted mt-1">
              Marlin 3D Printer Controller &amp; AI Vision Supervisor
            </p>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-fc-textSecondary fc-tabular">
            <span>Initializing workspace</span>
            <span>
              {completedCount}/{steps.length} ({progressPct}%)
            </span>
          </div>
          <div className="h-2 w-full bg-fc-layer2 border border-fc-borderSubtle rounded-full overflow-hidden">
            <div
              className="h-full bg-fc-accent transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Real Async Checklist */}
        <ul className="space-y-2">
          {steps.map((step) => (
            <li
              key={step.id}
              className="flex items-start justify-between gap-3 px-3 py-2 bg-fc-layer2/70 border border-fc-borderSubtle rounded-fc-input text-xs"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="mt-0.5 shrink-0">
                  {step.status === 'done' && (
                    <CheckCircle2 className="w-4 h-4 text-fc-success" />
                  )}
                  {step.status === 'running' && (
                    <Loader2 className="w-4 h-4 text-fc-accentBright animate-spin" />
                  )}
                  {step.status === 'warning' && (
                    <AlertTriangle className="w-4 h-4 text-fc-warning" />
                  )}
                  {step.status === 'error' && (
                    <XCircle className="w-4 h-4 text-fc-danger" />
                  )}
                  {step.status === 'pending' && (
                    <span className="block w-4 h-4 rounded-full border border-fc-borderStrong bg-fc-input" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="font-medium text-fc-textPrimary">{step.label}</div>
                  <div
                    className={`text-[11px] truncate ${
                      step.status === 'error'
                        ? 'text-fc-danger'
                        : step.status === 'warning'
                        ? 'text-fc-warning'
                        : 'text-fc-textMuted'
                    }`}
                    title={step.detail}
                  >
                    {step.detail}
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>

        {/* Error & Retry */}
        {fatalError && (
          <div className="flex items-center justify-between gap-3 p-3 bg-fc-danger/10 border border-fc-danger/40 rounded-fc-card text-xs">
            <span className="text-fc-danger">{fatalError}</span>
            <FcButton
              variant="primary"
              size="sm"
              onClick={() => setRunCounter((c) => c + 1)}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </FcButton>
          </div>
        )}
      </div>
    </div>
  );
};
