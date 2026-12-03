import React, { useEffect } from 'react';
import { Check, Palette, RotateCcw, X } from 'lucide-react';
import {
  ACCENT_PRESETS,
  AccentPresetId,
  BUTTON_SHAPES,
  ButtonShapeId,
  CARD_RADII,
  CardRadiusId,
  VIEWPORT_TONES,
  ViewportToneId,
  useSkin,
} from '../../theme/skinStore';
import { FcButton } from './FcPrimitives';

export interface SkinCustomizerDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const SkinCustomizerDrawer: React.FC<SkinCustomizerDrawerProps> = ({ open, onClose }) => {
  const { skin, updateSkin, resetSkin } = useSkin();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const presetList = Object.values(ACCENT_PRESETS);
  const buttonShapeList = Object.values(BUTTON_SHAPES);
  const cardRadiusList = Object.values(CARD_RADII);
  const viewportToneList = Object.values(VIEWPORT_TONES);

  const activeAccentHex =
    skin.accentPreset === 'custom'
      ? skin.customHex.toUpperCase()
      : ACCENT_PRESETS[skin.accentPreset].accent.toUpperCase();

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Theme & Skin Customizer"
    >
      {/* Solid dimmed scrim — intentionally zero backdrop-blur */}
      <div
        className="fixed inset-0 bg-black/55"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over drawer panel */}
      <aside className="relative z-10 w-[340px] max-w-full h-full bg-[#1e1e1e] border-l border-[#393939] text-fc-textPrimary flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-fc-borderSubtle bg-fc-layer2/60">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-fc-accentBright" />
            <div>
              <h2 className="text-[13px] font-semibold leading-tight text-fc-textPrimary">
                Appearance &amp; Skin
              </h2>
              <p className="text-[11px] text-fc-textMuted leading-tight">
                Hybrid Fluent-Carbon Tokens
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close appearance drawer"
            className="w-7 h-7 inline-flex items-center justify-center rounded-fc-btn text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer3 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Accent Color Presets + Custom Picker */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-fc-textSecondary">
                Accent Color
              </span>
              <span className="fc-tabular text-[11px] px-1.5 py-0.5 rounded bg-fc-input border border-fc-borderSubtle text-fc-textSecondary">
                {activeAccentHex}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {presetList.map((preset) => {
                const isSelected = skin.accentPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      updateSkin({ accentPreset: preset.id as AccentPresetId })
                    }
                    className={[
                      'flex items-center gap-2 px-2.5 py-2 rounded-fc-btn border text-left transition-colors',
                      isSelected
                        ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                        : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong hover:text-fc-textPrimary',
                    ].join(' ')}
                  >
                    <span
                      className="w-4 h-4 rounded-full shrink-0 border border-white/20 flex items-center justify-center"
                      style={{ backgroundColor: preset.accent }}
                    >
                      {isSelected && <Check className="w-2.5 h-2.5 text-white" />}
                    </span>
                    <span className="text-xs font-medium truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Custom Hex Color Picker */}
            <div
              className={[
                'flex items-center justify-between px-3 py-2 rounded-fc-btn border transition-colors',
                skin.accentPreset === 'custom'
                  ? 'bg-fc-accentSubtle border-fc-accentBorder'
                  : 'bg-fc-layer2 border-fc-borderSubtle',
              ].join(' ')}
            >
              <div className="flex items-center gap-2.5">
                <label
                  htmlFor="fc-custom-accent-picker"
                  className="text-xs font-medium text-fc-textPrimary cursor-pointer"
                >
                  Custom Hex
                </label>
                <span className="fc-tabular text-[11px] text-fc-textMuted">
                  {skin.customHex.toUpperCase()}
                </span>
              </div>
              <input
                id="fc-custom-accent-picker"
                type="color"
                value={skin.customHex}
                onChange={(e) =>
                  updateSkin({
                    accentPreset: 'custom',
                    customHex: e.target.value,
                  })
                }
                aria-label="Custom accent color picker"
                className="w-8 h-6 p-0 bg-transparent border border-fc-borderStrong rounded cursor-pointer"
              />
            </div>
          </section>

          {/* Button Shape Selector */}
          <section className="space-y-2.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-fc-textSecondary">
              Button Shape
            </span>
            <div className="grid grid-cols-2 gap-2">
              {buttonShapeList.map((shape) => {
                const isSelected = skin.buttonShape === shape.id;
                return (
                  <button
                    key={shape.id}
                    type="button"
                    onClick={() =>
                      updateSkin({ buttonShape: shape.id as ButtonShapeId })
                    }
                    className={[
                      'flex flex-col items-start gap-2 p-2.5 rounded-fc-card border text-left transition-colors',
                      isSelected
                        ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                        : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong',
                    ].join(' ')}
                  >
                    {/* Live corner preview pill */}
                    <div className="w-full flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center justify-center px-2.5 py-1 text-[10px] font-semibold bg-fc-accent text-fc-accentFg border border-fc-accentBorder"
                        style={{ borderRadius: shape.radius }}
                      >
                        Action
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-fc-accentBright" />}
                    </div>
                    <span className="text-[11px] font-medium">{shape.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Card Corner Style Selector */}
          <section className="space-y-2.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-fc-textSecondary">
              Card Corner Style
            </span>
            <div className="grid grid-cols-3 gap-2">
              {cardRadiusList.map((cardOpt) => {
                const isSelected = skin.cardRadius === cardOpt.id;
                return (
                  <button
                    key={cardOpt.id}
                    type="button"
                    onClick={() =>
                      updateSkin({ cardRadius: cardOpt.id as CardRadiusId })
                    }
                    className={[
                      'flex flex-col items-center gap-1.5 py-2.5 px-2 rounded-fc-btn border transition-colors',
                      isSelected
                        ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                        : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong',
                    ].join(' ')}
                  >
                    <div
                      className="w-9 h-6 bg-fc-layer3 border border-fc-borderStrong"
                      style={{ borderRadius: cardOpt.radius }}
                    />
                    <span className="text-[11px] font-medium text-center leading-tight">
                      {cardOpt.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 3D Viewport Tone Selector */}
          <section className="space-y-2.5">
            <span className="block text-xs font-semibold uppercase tracking-wider text-fc-textSecondary">
              3D Viewport Tone
            </span>
            <div className="grid grid-cols-3 gap-2">
              {viewportToneList.map((tone) => {
                const isSelected = skin.viewportTone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() =>
                      updateSkin({ viewportTone: tone.id as ViewportToneId })
                    }
                    className={[
                      'flex flex-col items-center gap-1.5 p-2 rounded-fc-btn border transition-colors',
                      isSelected
                        ? 'bg-fc-accentSubtle border-fc-accentBorder text-fc-textPrimary'
                        : 'bg-fc-layer2 border-fc-borderSubtle text-fc-textSecondary hover:border-fc-borderStrong',
                    ].join(' ')}
                  >
                    <span
                      className="w-full h-7 rounded border border-fc-borderStrong flex items-center justify-center"
                      style={{ backgroundColor: tone.bg }}
                    >
                      {isSelected && (
                        <Check
                          className={`w-3.5 h-3.5 ${
                            tone.isLight ? 'text-[#161616]' : 'text-white'
                          }`}
                        />
                      )}
                    </span>
                    <span className="text-[11px] font-medium text-center leading-tight">
                      {tone.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-fc-borderSubtle bg-fc-layer2/60">
          <FcButton variant="ghost" size="sm" onClick={resetSkin}>
            <RotateCcw className="w-3.5 h-3.5" />
            Reset to Defaults
          </FcButton>
          <FcButton variant="primary" size="sm" onClick={onClose}>
            Done
          </FcButton>
        </div>
      </aside>
    </div>
  );
};
