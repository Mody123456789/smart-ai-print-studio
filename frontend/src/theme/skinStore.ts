import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type AccentPresetId =
  | 'fluent-cyan'
  | 'refined-teal'
  | 'carbon-blue'
  | 'amber-industrial'
  | 'custom';

export type ButtonShapeId = 'fluent' | 'rounded' | 'pill' | 'carbon';
export type CardRadiusId = 'soft' | 'crisp' | 'sharp';
export type ViewportToneId = 'carbon' | 'obsidian' | 'studio';

export interface SkinConfig {
  accentPreset: AccentPresetId;
  customHex: string;
  buttonShape: ButtonShapeId;
  cardRadius: CardRadiusId;
  viewportTone: ViewportToneId;
}

export interface AccentPresetDefinition {
  id: Exclude<AccentPresetId, 'custom'>;
  label: string;
  accent: string;
  hover: string;
  bright: string;
  subtle: string;
  border: string;
  fg: string;
}

export const ACCENT_PRESETS: Record<Exclude<AccentPresetId, 'custom'>, AccentPresetDefinition> = {
  'fluent-cyan': {
    id: 'fluent-cyan',
    label: 'Fluent Cyan-Blue',
    accent: '#0078D4',
    hover: '#1084d8',
    bright: '#38BDF8',
    subtle: 'rgba(0, 120, 212, 0.16)',
    border: 'rgba(56, 189, 248, 0.45)',
    fg: '#ffffff',
  },
  'refined-teal': {
    id: 'refined-teal',
    label: 'Refined Teal',
    accent: '#00A896',
    hover: '#0ab8a5',
    bright: '#2DD4BF',
    subtle: 'rgba(0, 168, 150, 0.16)',
    border: 'rgba(45, 212, 191, 0.45)',
    fg: '#ffffff',
  },
  'carbon-blue': {
    id: 'carbon-blue',
    label: 'Carbon Blue',
    accent: '#0F62FE',
    hover: '#2570ff',
    bright: '#78A9FF',
    subtle: 'rgba(15, 98, 254, 0.18)',
    border: 'rgba(120, 169, 255, 0.45)',
    fg: '#ffffff',
  },
  'amber-industrial': {
    id: 'amber-industrial',
    label: 'Amber Industrial',
    accent: '#D97706',
    hover: '#e58612',
    bright: '#FBBF24',
    subtle: 'rgba(217, 119, 6, 0.18)',
    border: 'rgba(251, 191, 36, 0.45)',
    fg: '#ffffff',
  },
};

export const BUTTON_SHAPES: Record<ButtonShapeId, { id: ButtonShapeId; label: string; radius: string }> = {
  fluent: { id: 'fluent', label: 'Fluent (6px)', radius: '6px' },
  rounded: { id: 'rounded', label: 'Rounded (10px)', radius: '10px' },
  pill: { id: 'pill', label: 'Pill (Full)', radius: '9999px' },
  carbon: { id: 'carbon', label: 'Carbon (2px)', radius: '2px' },
};

export const CARD_RADII: Record<CardRadiusId, { id: CardRadiusId; label: string; radius: string }> = {
  soft: { id: 'soft', label: 'Soft (8px)', radius: '8px' },
  crisp: { id: 'crisp', label: 'Crisp (4px)', radius: '4px' },
  sharp: { id: 'sharp', label: 'Sharp (2px)', radius: '2px' },
};

export const VIEWPORT_TONES: Record<
  ViewportToneId,
  { id: ViewportToneId; label: string; bg: string; isLight: boolean }
> = {
  carbon: { id: 'carbon', label: 'Carbon Slate', bg: '#1a1a1d', isLight: false },
  obsidian: { id: 'obsidian', label: 'Obsidian Black', bg: '#121214', isLight: false },
  studio: { id: 'studio', label: 'Studio Light', bg: '#d6d8dc', isLight: true },
};

export const STORAGE_KEY = 'smartprint_fc_skin_v1';

export const DEFAULT_SKIN: SkinConfig = {
  accentPreset: 'fluent-cyan',
  customHex: '#0078D4',
  buttonShape: 'fluent',
  cardRadius: 'soft',
  viewportTone: 'carbon',
};

function normalizeHex(hex: string): string {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return (
      '#' +
      cleaned
        .split('')
        .map((c) => c + c)
        .join('')
        .toLowerCase()
    );
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  return '#0078d4';
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const norm = normalizeHex(hex).slice(1);
  return {
    r: parseInt(norm.slice(0, 2), 16),
    g: parseInt(norm.slice(2, 4), 16),
    b: parseInt(norm.slice(4, 6), 16),
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function mixWithWhite(hex: string, ratio: number): string {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const nr = clamp(r + (255 - r) * ratio);
  const ng = clamp(g + (255 - g) * ratio);
  const nb = clamp(b + (255 - b) * ratio);
  return `#${[nr, ng, nb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function getContrastFg(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  // Relative luminance heuristic for crisp button label legibility
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.68 ? '#161616' : '#ffffff';
}

export function applySkinToDocument(skin: SkinConfig): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;

  if (skin.accentPreset === 'custom') {
    const baseHex = normalizeHex(skin.customHex);
    const brightHex = mixWithWhite(baseHex, 0.28);
    const hoverHex = mixWithWhite(baseHex, 0.1);
    rootStyle.setProperty('--fc-accent', baseHex);
    rootStyle.setProperty('--fc-accent-hover', hoverHex);
    rootStyle.setProperty('--fc-accent-bright', brightHex);
    rootStyle.setProperty('--fc-accent-subtle', hexToRgba(baseHex, 0.16));
    rootStyle.setProperty('--fc-accent-border', hexToRgba(brightHex, 0.45));
    rootStyle.setProperty('--fc-accent-fg', getContrastFg(baseHex));
  } else {
    const preset = ACCENT_PRESETS[skin.accentPreset] ?? ACCENT_PRESETS['fluent-cyan'];
    rootStyle.setProperty('--fc-accent', preset.accent);
    rootStyle.setProperty('--fc-accent-hover', preset.hover);
    rootStyle.setProperty('--fc-accent-bright', preset.bright);
    rootStyle.setProperty('--fc-accent-subtle', preset.subtle);
    rootStyle.setProperty('--fc-accent-border', preset.border);
    rootStyle.setProperty('--fc-accent-fg', preset.fg);
  }

  const btnShape = BUTTON_SHAPES[skin.buttonShape] ?? BUTTON_SHAPES.fluent;
  const cardRad = CARD_RADII[skin.cardRadius] ?? CARD_RADII.soft;
  const vpTone = VIEWPORT_TONES[skin.viewportTone] ?? VIEWPORT_TONES.carbon;

  rootStyle.setProperty('--fc-radius-btn', btnShape.radius);
  rootStyle.setProperty('--fc-radius-card', cardRad.radius);
  rootStyle.setProperty('--fc-radius-input', btnShape.id === 'pill' ? '8px' : btnShape.radius);
  rootStyle.setProperty('--fc-viewport-bg', vpTone.bg);
}

function loadStoredSkin(): SkinConfig {
  if (typeof window === 'undefined') return DEFAULT_SKIN;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SKIN;
    const parsed = JSON.parse(raw) as Partial<SkinConfig>;
    const accentPreset: AccentPresetId =
      parsed.accentPreset === 'custom' || (parsed.accentPreset && parsed.accentPreset in ACCENT_PRESETS)
        ? parsed.accentPreset
        : DEFAULT_SKIN.accentPreset;
    const buttonShape: ButtonShapeId =
      parsed.buttonShape && parsed.buttonShape in BUTTON_SHAPES
        ? parsed.buttonShape
        : DEFAULT_SKIN.buttonShape;
    const cardRadius: CardRadiusId =
      parsed.cardRadius && parsed.cardRadius in CARD_RADII
        ? parsed.cardRadius
        : DEFAULT_SKIN.cardRadius;
    const viewportTone: ViewportToneId =
      parsed.viewportTone && parsed.viewportTone in VIEWPORT_TONES
        ? parsed.viewportTone
        : DEFAULT_SKIN.viewportTone;
    const customHex =
      typeof parsed.customHex === 'string' ? normalizeHex(parsed.customHex) : DEFAULT_SKIN.customHex;

    return {
      accentPreset,
      customHex,
      buttonShape,
      cardRadius,
      viewportTone,
    };
  } catch {
    return DEFAULT_SKIN;
  }
}

export interface SkinContextValue {
  skin: SkinConfig;
  setSkin: React.Dispatch<React.SetStateAction<SkinConfig>>;
  updateSkin: (patch: Partial<SkinConfig>) => void;
  resetSkin: () => void;
}

const SkinContext = createContext<SkinContextValue | null>(null);

export const SkinProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [skin, setSkin] = useState<SkinConfig>(() => {
    const initial = loadStoredSkin();
    applySkinToDocument(initial);
    return initial;
  });

  useEffect(() => {
    applySkinToDocument(skin);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(skin));
    } catch {
      // Ignore storage quota or private mode restrictions
    }
  }, [skin]);

  const updateSkin = useCallback((patch: Partial<SkinConfig>) => {
    setSkin((prev) => {
      const next: SkinConfig = {
        ...prev,
        ...patch,
        customHex: patch.customHex !== undefined ? normalizeHex(patch.customHex) : prev.customHex,
      };
      applySkinToDocument(next);
      return next;
    });
  }, []);

  const resetSkin = useCallback(() => {
    applySkinToDocument(DEFAULT_SKIN);
    setSkin(DEFAULT_SKIN);
  }, []);

  const value = useMemo<SkinContextValue>(
    () => ({ skin, setSkin, updateSkin, resetSkin }),
    [skin, updateSkin, resetSkin]
  );

  return React.createElement(SkinContext.Provider, { value }, children);
};

export function useSkin(): SkinContextValue {
  const ctx = useContext(SkinContext);
  if (!ctx) {
    throw new Error('useSkin must be used within a SkinProvider');
  }
  return ctx;
}
