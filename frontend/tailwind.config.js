/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        dark: {
          900: '#0d1117',
          800: '#161b22',
          700: '#21262d',
          600: '#30363d',
        },
        brand: {
          blue: '#3b82f6',
          cyan: '#06b6d4',
          amber: '#f59e0b',
          rose: '#f43f5e',
          emerald: '#10b981',
        },
        fc: {
          canvas: 'var(--fc-bg-canvas)',
          layer1: 'var(--fc-bg-layer-1)',
          layer2: 'var(--fc-bg-layer-2)',
          layer3: 'var(--fc-bg-layer-3)',
          input: 'var(--fc-bg-input)',
          borderSubtle: 'var(--fc-border-subtle)',
          borderStrong: 'var(--fc-border-strong)',
          textPrimary: 'var(--fc-text-primary)',
          textSecondary: 'var(--fc-text-secondary)',
          textMuted: 'var(--fc-text-muted)',
          accent: 'var(--fc-accent)',
          accentHover: 'var(--fc-accent-hover)',
          accentBright: 'var(--fc-accent-bright)',
          accentSubtle: 'var(--fc-accent-subtle)',
          accentBorder: 'var(--fc-accent-border)',
          accentFg: 'var(--fc-accent-fg)',
          success: 'var(--fc-success)',
          warning: 'var(--fc-warning)',
          danger: 'var(--fc-danger)',
          info: 'var(--fc-info)',
        },
      },
      borderRadius: {
        'fc-btn': 'var(--fc-radius-btn)',
        'fc-card': 'var(--fc-radius-card)',
        'fc-input': 'var(--fc-radius-input)',
      },
      fontFamily: {
        sans: ['var(--fc-font-ui)'],
        mono: ['var(--fc-font-mono)'],
      },
    },
  },
  plugins: [],
}
