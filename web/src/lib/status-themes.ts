export interface ColorThemeOption {
  id: string;
  label: string;
  mode: "dark" | "light" | "system";
  bg: string;
  surface: string;
  ink: string;
  accent: string;
  description: string;
}

export interface LayoutThemeOption {
  id: "classic" | "signal" | "flat" | "spark";
  label: string;
  summary: string;
}

export interface BarStyleOption {
  id: "bars" | "signal" | "blocks";
  label: string;
  summary: string;
}

export const COLOR_THEMES: ColorThemeOption[] = [
  {
    id: "forest",
    label: "Forest",
    mode: "dark",
    bg: "#0f1f10",
    surface: "#162a17",
    ink: "#ffffff",
    accent: "#c6f19d",
    description: "Deep green ground with a pale lime accent",
  },
  {
    id: "dark",
    label: "Obsidian",
    mode: "dark",
    bg: "#0b0e10",
    surface: "#13181c",
    ink: "#f4f7f9",
    accent: "#34d399",
    description: "Neutral charcoal with emerald status colors",
  },
  {
    id: "slate",
    label: "Midnight slate",
    mode: "dark",
    bg: "#0d1520",
    surface: "#142030",
    ink: "#f0f6fc",
    accent: "#38bdf8",
    description: "Navy slate with a sky blue accent",
  },
  {
    id: "terminal",
    label: "Amber terminal",
    mode: "dark",
    bg: "#0e0d0a",
    surface: "#171510",
    ink: "#f7f3e8",
    accent: "#f3c969",
    description: "Warm near-black with an amber accent",
  },
  {
    id: "light",
    label: "Paper light",
    mode: "light",
    bg: "#f6f8f5",
    surface: "#ffffff",
    ink: "#0f1f10",
    accent: "#1f5c2e",
    description: "Soft off-white with deep forest ink",
  },
  {
    id: "minimal-light",
    label: "Pure white",
    mode: "light",
    bg: "#ffffff",
    surface: "#f7f9f8",
    ink: "#11181c",
    accent: "#0f766e",
    description: "Crisp white with teal status colors",
  },
  {
    id: "system",
    label: "Match system",
    mode: "system",
    bg: "#0f1f10",
    surface: "#f6f8f5",
    ink: "#ffffff",
    accent: "#c6f19d",
    description: "Follows each visitor's light or dark preference",
  },
];

export const LAYOUT_THEMES: LayoutThemeOption[] = [
  {
    id: "classic",
    label: "Classic",
    summary: "A card per section with full uptime history under every component",
  },
  {
    id: "signal",
    label: "Signal",
    summary: "Dense rows with section rollups; sections collapse to their status",
  },
  {
    id: "flat",
    label: "Flat",
    summary: "No cards: sections separated by thin rules and plenty of space",
  },
  {
    id: "spark",
    label: "Spark",
    summary: "Key numbers up top, then components in a two-column grid",
  },
];

export const BAR_STYLES: BarStyleOption[] = [
  {
    id: "bars",
    label: "Bars",
    summary: "One rounded bar per day",
  },
  {
    id: "signal",
    label: "Ribbon",
    summary: "One continuous strip; days with the same status merge",
  },
  {
    id: "blocks",
    label: "Blocks",
    summary: "Small square blocks for a denser history",
  },
];

export function isLightColorTheme(theme: string): boolean {
  return theme === "light" || theme === "minimal-light";
}

export function resolveDataThemeAttr(
  theme: string | undefined,
  systemPrefersLight: boolean,
): string | undefined {
  const t = (theme || "forest").toLowerCase();
  if (t === "system") {
    return systemPrefersLight ? "light" : undefined;
  }
  if (t === "forest") {
    return undefined; // :root is forest
  }
  return t;
}
