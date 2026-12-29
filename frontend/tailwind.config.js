/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', '"Noto Sans SC"', 'system-ui', 'sans-serif'],
      },
      colors: {
        brand: {
          50: 'rgb(var(--jx-accent-soft) / <alpha-value>)',
          100: 'rgb(var(--jx-accent-ring) / <alpha-value>)',
          200: 'rgb(var(--jx-accent-ring) / <alpha-value>)',
          300: 'rgb(var(--jx-accent-ring) / <alpha-value>)',
          400: 'rgb(var(--jx-accent) / <alpha-value>)',
          500: 'rgb(var(--jx-accent) / <alpha-value>)',
          600: 'rgb(var(--jx-accent) / <alpha-value>)',
          700: 'rgb(var(--jx-accent-hover) / <alpha-value>)',
          800: 'rgb(var(--jx-accent-ink) / <alpha-value>)',
          900: 'rgb(var(--jx-accent-ink) / <alpha-value>)',
        },
        jx: {
          bg: 'rgb(var(--jx-bg) / <alpha-value>)',
          surface: 'rgb(var(--jx-surface) / <alpha-value>)',
          muted: 'rgb(var(--jx-surface-muted) / <alpha-value>)',
          border: 'rgb(var(--jx-border) / <alpha-value>)',
          text: 'rgb(var(--jx-text) / <alpha-value>)',
          subtle: 'rgb(var(--jx-text-muted) / <alpha-value>)',
          accent: 'rgb(var(--jx-accent) / <alpha-value>)',
          accentHover: 'rgb(var(--jx-accent-hover) / <alpha-value>)',
          accentSoft: 'rgb(var(--jx-accent-soft) / <alpha-value>)',
          accentInk: 'rgb(var(--jx-accent-ink) / <alpha-value>)',
        },
      },
      borderRadius: {
        card: 'var(--jx-radius-card)',
      },
      boxShadow: {
        card: 'var(--jx-shadow-card)',
      },
    },
  },
  plugins: [],
}
