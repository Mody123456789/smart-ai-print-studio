import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Compass, X } from 'lucide-react';
import { FcButton } from '../ui/FcPrimitives';

export type TourTab = 'slicer' | 'preview' | 'device';

export interface GuidedTourProps {
  open: boolean;
  onRequestTab: (tab: TourTab) => void;
  onFinish: () => void;
  onSkip: () => void;
}

interface TourStepDef {
  id: string;
  target: string;
  tab: TourTab;
  title: string;
  body: string;
}

const TOUR_STEPS: TourStepDef[] = [
  {
    id: 'nav-tabs',
    target: 'nav-tabs',
    tab: 'slicer',
    title: 'Workspace Tabs',
    body: 'Switch seamlessly between Prepare (3D plate & slicing), Preview (G-code layers), and Device (live Marlin control & AI camera) without losing 3D context.',
  },
  {
    id: 'nav-telemetry',
    target: 'nav-telemetry',
    tab: 'slicer',
    title: 'Live Hardware Telemetry',
    body: 'Monitor nozzle and heated bed actual/target temperatures, connection state, and simulator status at a glance from anywhere in the app.',
  },
  {
    id: 'nav-connect',
    target: 'nav-connect',
    tab: 'slicer',
    title: 'Printer Connection',
    body: 'Connect or disconnect your Marlin serial printer (or Simulator) with one click.',
  },
  {
    id: 'nav-estop',
    target: 'nav-estop',
    tab: 'slicer',
    title: 'M112 Emergency Stop',
    body: 'Immediately halts all motion and shuts off heaters via Marlin M112 if you spot a mechanical collision or thermal issue.',
  },
  {
    id: 'nav-slice',
    target: 'nav-slice',
    tab: 'slicer',
    title: 'Slice Plate',
    body: 'Generate Marlin G-code using your active Printer, Filament, and Process presets, then inspect toolpaths in Preview.',
  },
  {
    id: 'nav-help',
    target: 'nav-help',
    tab: 'slicer',
    title: 'Help & Printer Setup Guide',
    body: 'Open the Help Center anytime to re-run the Setup Wizard, restart this Guided Tour, or follow the 10-step Marlin calibration checklist.',
  },
  {
    id: 'nav-skin',
    target: 'nav-skin',
    tab: 'slicer',
    title: 'Appearance & Skin Customizer',
    body: 'Customize accent colors, button geometry, card radii, and 3D viewport lighting tone to match your workspace.',
  },
  {
    id: 'slicer-printer',
    target: 'slicer-printer',
    tab: 'slicer',
    title: 'Printer Hardware Card',
    body: 'Select your printer brand, model, and nozzle profile so build volume and bed assets match your machine.',
  },
  {
    id: 'slicer-filament',
    target: 'slicer-filament',
    tab: 'slicer',
    title: 'Filament Profile',
    body: 'Choose your filament material preset (PLA, PETG, ABS, TPU) to configure extrusion temperatures and cooling.',
  },
  {
    id: 'slicer-process',
    target: 'slicer-process',
    tab: 'slicer',
    title: 'Process & Quality Settings',
    body: 'Tune layer height, walls, infill density, speeds, and supports with full OrcaSlicer parameter control.',
  },
  {
    id: 'viewport-toolbar',
    target: 'viewport-toolbar',
    tab: 'slicer',
    title: '3D Viewport Tools',
    body: 'Move, rotate, scale, or use Place-on-Face to snap a flat model surface flush against the build plate.',
  },
  {
    id: 'viewport-add-model',
    target: 'viewport-add-model',
    tab: 'slicer',
    title: 'Add 3D Model',
    body: 'Import STL, 3MF, or OBJ files from disk or pick a built-in calibration benchmark model.',
  },
  {
    id: 'preview-layer-slider',
    target: 'preview-layer-slider',
    tab: 'preview',
    title: 'G-code Layer Slider',
    body: 'Scrub through every sliced layer to verify bridges, overhangs, infill patterns, and first-layer adhesion before printing.',
  },
  {
    id: 'preview-legend',
    target: 'preview-legend',
    tab: 'preview',
    title: 'Toolpath Legend',
    body: 'Color-coded legend distinguishing outer walls, inner walls, infill, supports, and travel moves.',
  },
  {
    id: 'device-camera',
    target: 'device-camera',
    tab: 'device',
    title: 'AI Guard Camera Feed',
    body: 'Live webcam stream overlaid with Obico AI Guard risk scoring and automatic safety pause protection.',
  },
  {
    id: 'device-controls',
    target: 'device-controls',
    tab: 'device',
    title: 'Motion & Homing Controls',
    body: 'Home axes (G28), jog X/Y/Z/E step increments, calibrate your bed mesh (G29), and tune live Z-offset babystepping.',
  },
  {
    id: 'device-temps',
    target: 'device-temps',
    tab: 'device',
    title: 'Temperature Targets & Telemetry',
    body: 'Set hotend and bed targets, monitor real-time thermal curves, and adjust print speed, flow, and fan speeds.',
  },
];

interface HighlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PADDING = 6;

export const GuidedTour: React.FC<GuidedTourProps> = ({
  open,
  onRequestTab,
  onFinish,
  onSkip,
}) => {
  const [stepIndex, setStepIndex] = useState<number>(0);
  const [rect, setRect] = useState<HighlightRect | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  });

  const directionRef = useRef<1 | -1>(1);
  const onRequestTabRef = useRef(onRequestTab);
  onRequestTabRef.current = onRequestTab;
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    if (open) {
      directionRef.current = 1;
      setStepIndex(0);
      setRect(null);
    }
  }, [open]);

  const measureCurrentTarget = useCallback((): HighlightRect | null => {
    const step = TOUR_STEPS[stepIndex];
    if (!step) return null;
    const el = document.querySelector(`[data-tour="${step.target}"]`) as HTMLElement | null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const top = Math.max(0, r.top - PADDING);
    const left = Math.max(0, r.left - PADDING);
    const right = Math.min(vw, r.right + PADDING);
    const bottom = Math.min(vh, r.bottom + PADDING);

    return {
      top,
      left,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }, [stepIndex]);

  // Switch tab & resolve target element; skip gracefully if missing
  useEffect(() => {
    if (!open) return;
    const step = TOUR_STEPS[stepIndex];
    if (!step) {
      onFinishRef.current();
      return;
    }

    let cancelled = false;
    onRequestTabRef.current(step.tab);

    const resolveAfterRender = () => {
      if (cancelled) return;
      const found = measureCurrentTarget();
      if (found) {
        setRect(found);
        return;
      }

      // Skip gracefully in the current direction
      if (directionRef.current === 1) {
        if (stepIndex + 1 < TOUR_STEPS.length) {
          setStepIndex((i) => i + 1);
        } else {
          onFinishRef.current();
        }
      } else {
        if (stepIndex - 1 >= 0) {
          setStepIndex((i) => i - 1);
        } else {
          directionRef.current = 1;
          setStepIndex(0);
        }
      }
    };

    let rafId = 0;
    const timer = window.setTimeout(() => {
      rafId = window.requestAnimationFrame(resolveAfterRender);
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [open, stepIndex, measureCurrentTarget]);

  // Recompute rect on resize and scroll
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      const next = measureCurrentTarget();
      if (next) {
        setRect(next);
      }
    };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, measureCurrentTarget]);

  if (!open || !rect) return null;

  const step = TOUR_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  // Compute popover placement clamped to viewport
  const POPOVER_W = 320;
  const POPOVER_H = 195;
  const GAP = 12;

  const spaceBelow = viewport.height - (rect.top + rect.height);
  const spaceAbove = rect.top;

  let popoverTop = rect.top + rect.height + GAP;
  if (spaceBelow < POPOVER_H + GAP && spaceAbove > spaceBelow) {
    popoverTop = Math.max(12, rect.top - POPOVER_H - GAP);
  }
  popoverTop = Math.min(Math.max(12, popoverTop), Math.max(12, viewport.height - POPOVER_H - 12));

  let popoverLeft = rect.left;
  if (popoverLeft + POPOVER_W > viewport.width - 12) {
    popoverLeft = Math.max(12, viewport.width - POPOVER_W - 12);
  }
  popoverLeft = Math.max(12, popoverLeft);

  const rightStart = rect.left + rect.width;
  const bottomStart = rect.top + rect.height;

  return (
    <div
      data-testid="guided-tour"
      className="fixed inset-0 z-50 pointer-events-auto select-none"
      role="dialog"
      aria-modal="true"
      aria-label={`Guided Tour: ${step.title}`}
    >
      {/* 4 solid bg-black/70 cutout panels (zero backdrop-blur) */}
      <div
        className="fixed bg-black/70"
        style={{ top: 0, left: 0, right: 0, height: rect.top }}
        aria-hidden="true"
      />
      <div
        className="fixed bg-black/70"
        style={{ top: bottomStart, left: 0, right: 0, bottom: 0 }}
        aria-hidden="true"
      />
      <div
        className="fixed bg-black/70"
        style={{ top: rect.top, left: 0, width: rect.left, height: rect.height }}
        aria-hidden="true"
      />
      <div
        className="fixed bg-black/70"
        style={{ top: rect.top, left: rightStart, right: 0, height: rect.height }}
        aria-hidden="true"
      />

      {/* Accent 2px highlight ring */}
      <div
        className="fixed border-2 border-fc-accentBright rounded-fc-btn pointer-events-none transition-all duration-150"
        style={{
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        }}
        aria-hidden="true"
      />

      {/* Popover Card */}
      <div
        className="fixed w-[320px] max-w-[calc(100vw-24px)] bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-2xl p-4 text-fc-textPrimary space-y-3"
        style={{ top: popoverTop, left: popoverLeft }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Compass className="w-4 h-4 text-fc-accentBright shrink-0" />
            <h3 className="text-xs font-semibold text-fc-textPrimary truncate">{step.title}</h3>
          </div>
          <button
            type="button"
            onClick={onSkip}
            title="Skip tour"
            aria-label="Skip tour"
            className="text-fc-textMuted hover:text-fc-textPrimary p-0.5 rounded-fc-btn"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <p className="text-xs text-fc-textSecondary leading-relaxed">{step.body}</p>

        <div className="flex items-center justify-between pt-2 border-t border-fc-borderSubtle">
          <div className="flex items-center gap-2">
            <span className="fc-tabular text-[11px] text-fc-textMuted">
              {stepIndex + 1} / {TOUR_STEPS.length}
            </span>
            <button
              type="button"
              onClick={onSkip}
              className="text-[11px] text-fc-textMuted hover:text-fc-textPrimary underline-offset-2 hover:underline"
            >
              Skip tour
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {!isFirst && (
              <FcButton
                variant="secondary"
                size="xs"
                onClick={() => {
                  directionRef.current = -1;
                  setStepIndex((i) => Math.max(0, i - 1));
                }}
              >
                <ChevronLeft className="w-3 h-3" />
                Back
              </FcButton>
            )}
            <FcButton
              variant="primary"
              size="xs"
              onClick={() => {
                if (isLast) {
                  onFinish();
                } else {
                  directionRef.current = 1;
                  setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
                }
              }}
            >
              {isLast ? 'Finish' : 'Next'}
              {!isLast && <ChevronRight className="w-3 h-3" />}
            </FcButton>
          </div>
        </div>
      </div>
    </div>
  );
};
