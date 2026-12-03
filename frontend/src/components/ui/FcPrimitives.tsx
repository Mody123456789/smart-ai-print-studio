import React from 'react';

export type FcButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
export type FcButtonSize = 'xs' | 'sm' | 'md';

export interface FcButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: FcButtonVariant;
  size?: FcButtonSize;
  active?: boolean;
}

const BUTTON_VARIANTS: Record<FcButtonVariant, string> = {
  primary:
    'bg-fc-accent text-fc-accentFg border border-fc-accentBorder hover:bg-fc-accentHover fc-surface-highlight',
  secondary:
    'bg-fc-layer2 text-fc-textPrimary border border-fc-borderStrong hover:bg-fc-layer3 fc-surface-highlight',
  ghost:
    'bg-transparent text-fc-textSecondary border border-transparent hover:bg-fc-layer2 hover:text-fc-textPrimary',
  danger:
    'bg-fc-danger/15 text-fc-danger border border-fc-danger/40 hover:bg-fc-danger/25',
  subtle:
    'bg-fc-accentSubtle text-fc-accentBright border border-fc-accentBorder hover:bg-fc-accent/25',
};

const BUTTON_ACTIVE_CLASSES: Record<FcButtonVariant, string> = {
  primary: 'ring-1 ring-fc-accentBright bg-fc-accentHover',
  secondary: 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder',
  ghost: 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder',
  danger: 'bg-fc-danger/30 border-fc-danger',
  subtle: 'bg-fc-accent text-fc-accentFg border-fc-accentBorder',
};

const BUTTON_SIZES: Record<FcButtonSize, string> = {
  xs: 'h-6 px-2 text-[11px] gap-1',
  sm: 'h-7 px-2.5 text-xs gap-1.5',
  md: 'h-8 px-3.5 text-[13px] gap-2',
};

export const FcButton = React.forwardRef<HTMLButtonElement, FcButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'sm',
      active = false,
      className = '',
      type = 'button',
      disabled,
      children,
      ...rest
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        aria-pressed={active || undefined}
        className={[
          'inline-flex items-center justify-center font-medium select-none',
          'rounded-fc-btn transition-colors duration-150',
          'focus:outline-none focus-visible:ring-1 focus-visible:ring-fc-accentBright',
          'disabled:opacity-45 disabled:pointer-events-none',
          BUTTON_VARIANTS[variant],
          active ? BUTTON_ACTIVE_CLASSES[variant] : '',
          BUTTON_SIZES[size],
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      >
        {children}
      </button>
    );
  }
);
FcButton.displayName = 'FcButton';

export interface FcCardProps extends React.HTMLAttributes<HTMLDivElement> {
  title?: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  padded?: boolean;
  elevated?: boolean;
}

export const FcCard: React.FC<FcCardProps> = ({
  title,
  subtitle,
  headerRight,
  padded = true,
  elevated = false,
  className = '',
  children,
  ...rest
}) => {
  return (
    <div
      className={[
        elevated ? 'bg-fc-layer2 border-fc-borderStrong' : 'bg-fc-layer1 border-fc-borderSubtle',
        'border rounded-fc-card fc-surface-highlight text-fc-textPrimary',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {(title || subtitle || headerRight) && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-fc-borderSubtle">
          <div className="min-w-0">
            {title && (
              <div className="text-xs font-semibold tracking-wide text-fc-textPrimary truncate">
                {title}
              </div>
            )}
            {subtitle && (
              <div className="text-[11px] text-fc-textMuted truncate">{subtitle}</div>
            )}
          </div>
          {headerRight && <div className="shrink-0 flex items-center gap-1.5">{headerRight}</div>}
        </div>
      )}
      <div className={padded ? 'p-3' : ''}>{children}</div>
    </div>
  );
};

export type FcBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export interface FcBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: FcBadgeTone;
  dot?: boolean;
}

const BADGE_TONES: Record<FcBadgeTone, string> = {
  neutral: 'bg-fc-layer2 text-fc-textSecondary border-fc-borderStrong',
  accent: 'bg-fc-accentSubtle text-fc-accentBright border-fc-accentBorder',
  success: 'bg-fc-success/15 text-fc-success border-fc-success/35',
  warning: 'bg-fc-warning/15 text-fc-warning border-fc-warning/35',
  danger: 'bg-fc-danger/15 text-fc-danger border-fc-danger/35',
  info: 'bg-fc-info/15 text-fc-info border-fc-info/35',
};

const BADGE_DOT_TONES: Record<FcBadgeTone, string> = {
  neutral: 'bg-fc-textMuted',
  accent: 'bg-fc-accentBright',
  success: 'bg-fc-success',
  warning: 'bg-fc-warning',
  danger: 'bg-fc-danger',
  info: 'bg-fc-info',
};

export const FcBadge: React.FC<FcBadgeProps> = ({
  tone = 'neutral',
  dot = false,
  className = '',
  children,
  ...rest
}) => {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium leading-tight',
        'border rounded-full select-none',
        BADGE_TONES[tone],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {dot && <span className={`w-1.5 h-1.5 rounded-full ${BADGE_DOT_TONES[tone]}`} />}
      {children}
    </span>
  );
};

export interface FcTelemetryProps extends React.HTMLAttributes<HTMLDivElement> {
  label: string;
  value: string | number;
  unit?: string;
  tone?: FcBadgeTone;
  compact?: boolean;
}

const TELEMETRY_VALUE_TONES: Record<FcBadgeTone, string> = {
  neutral: 'text-fc-textPrimary',
  accent: 'text-fc-accentBright',
  success: 'text-fc-success',
  warning: 'text-fc-warning',
  danger: 'text-fc-danger',
  info: 'text-fc-info',
};

export const FcTelemetry: React.FC<FcTelemetryProps> = ({
  label,
  value,
  unit,
  tone = 'neutral',
  compact = false,
  className = '',
  ...rest
}) => {
  return (
    <div
      className={[
        'flex flex-col justify-center bg-fc-layer2/70 border border-fc-borderSubtle rounded-fc-input',
        compact ? 'px-2 py-1' : 'px-2.5 py-1.5',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      <span className="text-[10px] uppercase tracking-wider text-fc-textMuted leading-none mb-1">
        {label}
      </span>
      <div className="flex items-baseline gap-1 leading-none">
        <span
          className={[
            'fc-tabular font-semibold',
            compact ? 'text-xs' : 'text-sm',
            TELEMETRY_VALUE_TONES[tone],
          ].join(' ')}
        >
          {value}
        </span>
        {unit && <span className="text-[10px] text-fc-textMuted font-mono">{unit}</span>}
      </div>
    </div>
  );
};

export interface FcSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export const FcSwitch: React.FC<FcSwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  size = 'md',
  className = '',
}) => {
  const trackSize = size === 'sm' ? 'w-7 h-4' : 'w-9 h-5';
  const thumbSize = size === 'sm' ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5';
  const thumbShift = size === 'sm' ? 'translate-x-3.5' : 'translate-x-4';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={[
        'inline-flex items-center gap-2 select-none group',
        'focus:outline-none disabled:opacity-45 disabled:pointer-events-none',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span
        className={[
          'relative inline-flex items-center shrink-0 rounded-full border transition-colors duration-150',
          trackSize,
          checked
            ? 'bg-fc-accent border-fc-accentBorder'
            : 'bg-fc-input border-fc-borderStrong group-hover:border-fc-textMuted',
        ].join(' ')}
      >
        <span
          className={[
            'inline-block rounded-full transition-transform duration-150 ml-0.5',
            thumbSize,
            checked ? `${thumbShift} bg-fc-accentFg` : 'translate-x-0 bg-fc-textSecondary',
          ].join(' ')}
        />
      </span>
      {label && <span className="text-xs text-fc-textSecondary">{label}</span>}
    </button>
  );
};
