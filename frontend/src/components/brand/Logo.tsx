import React from 'react';

export interface LogoMarkProps {
  size?: number;
  className?: string;
  pulseEye?: boolean;
}

export const LogoMark: React.FC<LogoMarkProps> = ({
  size = 24,
  className = '',
  pulseEye = false,
}) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {pulseEye && (
        <style>{`
          @keyframes smartprintEyePulse {
            0%, 100% {
              opacity: 0.72;
              transform: scale(0.92);
            }
            50% {
              opacity: 1;
              transform: scale(1.1);
            }
          }
          .smartprint-eye-pulse {
            transform-box: fill-box;
            transform-origin: center;
            animation: smartprintEyePulse 1.8s ease-in-out infinite;
          }
        `}</style>
      )}
      {/* Rounded-square tile */}
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="22%"
        fill="var(--fc-bg-layer-2)"
        stroke="var(--fc-border-strong)"
        strokeWidth="2"
      />
      {/* Three stacked extrusion bars */}
      <rect x="16" y="13" width="32" height="4.5" rx="2.25" fill="var(--fc-accent)" />
      <rect x="19" y="20.5" width="26" height="4.5" rx="2.25" fill="var(--fc-accent)" />
      <rect x="22" y="28" width="20" height="4.5" rx="2.25" fill="var(--fc-accent)" />

      {/* Inverted-triangle nozzle */}
      <polygon points="17,36 47,36 32,54" fill="var(--fc-accent-bright)" />

      {/* White AI-eye ring + pupil inside the nozzle */}
      <g className={pulseEye ? 'smartprint-eye-pulse' : undefined}>
        <circle
          cx="32"
          cy="42.5"
          r="4.2"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.8"
        />
        <circle cx="32" cy="42.5" r="1.7" fill="#FFFFFF" />
      </g>
    </svg>
  );
};

export interface LogoWordmarkProps {
  size?: number;
  className?: string;
}

export const LogoWordmark: React.FC<LogoWordmarkProps> = ({
  size = 20,
  className = '',
}) => {
  return (
    <div className={`inline-flex items-center gap-1.5 select-none ${className}`}>
      <LogoMark size={size} />
      <span className="text-xs tracking-tight leading-none font-bold text-fc-textPrimary">
        Smart <span style={{ color: 'var(--fc-accent-bright)' }}>AI</span> Print Studio
      </span>
    </div>
  );
};
