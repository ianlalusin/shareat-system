// Season skin switch (WP-S3). The base site is timeless; a season is a removable
// decor layer rendered by src/components/SeasonLayer.astro from src/seasons/<season>/.
//
// To change the season: set PUBLIC_SEASON in .env (e.g. PUBLIC_SEASON=none) and rebuild,
// or change DEFAULT_SEASON below. Unknown values fall back to DEFAULT_SEASON.
//
// Adding a season: add its name to `Season`, create src/seasons/<name>/Layer.astro that
// accepts the same `at` prop as ber-christmas/Layer.astro, and register it in SeasonLayer.astro.
export type Season = "none" | "ber-christmas";

export const SEASONS: readonly Season[] = ["none", "ber-christmas"] as const;

// Ber-months → Christmas is on by default (Ian, 2026-09-25).
const DEFAULT_SEASON: Season = "ber-christmas";

const raw = import.meta.env.PUBLIC_SEASON as string | undefined;
export const SEASON: Season = (SEASONS as readonly string[]).includes(raw ?? "") ? (raw as Season) : DEFAULT_SEASON;

export const isSeason = (s: Season) => SEASON === s;

// Every slot SeasonLayer can render into. A season's Layer.astro may ignore any of them.
export type SeasonSlot =
  | "header-brand"    // next to the wordmark (e.g. parol)
  | "header-actions"  // in the header button group (e.g. music toggle)
  | "hero"            // corner accents inside the homepage hero
  | "page"            // fixed/full-page effects mounted once in BaseLayout (e.g. snow, audio)
  | "footer-brand"    // beside the footer logo
  | "footer-block";   // a full-width block above the footer's legal line (e.g. countdown)

// Season-specific homepage hero. Returns a key that src/lib/hero-image.ts maps to an
// imported image (astro:assets), or null → the timeless default.
export type HeroKey = "christmas";
export function seasonHeroKey(): HeroKey | null {
  if (SEASON === "ber-christmas") return "christmas";
  return null;
}

// Ambient ember/smoke particles clash with heavy decor; seasons can switch them off.
export const AMBIENT_FIRESMOKE_ENABLED = SEASON === "none";
