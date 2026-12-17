import type { Config } from 'tailwindcss';

// Same token names as the ERP's POS screens (hsl(var(--x))), so the diner app looks like part of the Shareat family.
export default {
  darkMode: ['class'],
  content: ['./src/components/**/*.{ts,tsx}', './src/app/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        card: { DEFAULT: 'hsl(var(--card))', foreground: 'hsl(var(--card-foreground))' },
        primary: { DEFAULT: 'hsl(var(--primary))', foreground: 'hsl(var(--primary-foreground))', tint: 'hsl(var(--primary-tint))' },
        secondary: { DEFAULT: 'hsl(var(--secondary))', foreground: 'hsl(var(--secondary-foreground))' },
        muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },
        accent: { DEFAULT: 'hsl(var(--accent))', foreground: 'hsl(var(--accent-foreground))' },
        destructive: { DEFAULT: 'hsl(var(--destructive))', foreground: 'hsl(var(--destructive-foreground))' },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        gold: { DEFAULT: 'hsl(var(--gold))', tint: 'hsl(var(--gold-tint))' },
        ok: { DEFAULT: 'hsl(var(--ok))', tint: 'hsl(var(--ok-tint))' },
        warn: { DEFAULT: 'hsl(var(--warn))', tint: 'hsl(var(--warn-tint))' },
        thumb: { DEFAULT: 'hsl(var(--thumb))', foreground: 'hsl(var(--thumb-foreground))' },
      },
      fontFamily: {
        // T-738 rule 3: Baloo 2 for headings, Inter for body, both self-hosted by next/font at build time (no runtime call to Google).
        display: ['var(--font-display)', 'Inter', 'system-ui', 'sans-serif'],
        body: ['var(--font-body)', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
    },
  },
  plugins: [],
} satisfies Config;
