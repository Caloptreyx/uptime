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
    bg: "#0a130e",
    surface: "#15241b",
    ink: "#e9f2eb",
    accent: "#5bd993",
    description: "Deep green ground with a green accent",
  },
  {
    id: "dark",
    label: "Obsidian",
    mode: "dark",
    bg: "#0f1012",
    surface: "#1d1f22",
    ink: "#f1f3f4",
    accent: "#3ecf8e",
    description: "Neutral charcoal with emerald status colours",
  },
  {
    id: "slate",
    label: "Midnight slate",
    mode: "dark",
    bg: "#0a1320",
    surface: "#162335",
    ink: "#ecf2f9",
    accent: "#6cbeff",
    description: "Navy slate with a sky blue accent",
  },
  {
    id: "terminal",
    label: "Amber terminal",
    mode: "dark",
    bg: "#0f0d08",
    surface: "#1f1c13",
    ink: "#f6f0df",
    accent: "#ffc738",
    description: "Warm near-black with an amber accent",
  },
  {
    id: "light",
    label: "Paper light",
    mode: "light",
    bg: "#ecece6",
    surface: "#ffffff",
    ink: "#14181a",
    accent: "#146b3a",
    description: "Warm off-white with a deep green accent",
  },
  {
    id: "minimal-light",
    label: "Pure white",
    mode: "light",
    bg: "#ffffff",
    surface: "#f2f3f5",
    ink: "#111213",
    accent: "#1a4be0",
    description: "Crisp white with a blue accent",
  },
  {
    id: "system",
    label: "Match system",
    mode: "system",
    bg: "#0a130e",
    surface: "#ecece6",
    ink: "#e9f2eb",
    accent: "#5bd993",
    description: "Forest or Paper light, following each visitor's setting",
  },
];

export const LAYOUT_THEMES: LayoutThemeOption[] = [
  {
    id: "classic",
    label: "Board",
    summary: "One large sign in the state's colour, then incidents and components",
  },
  {
    id: "signal",
    label: "Departures",
    summary: "A black board with one dense row per component, for many services",
  },
  {
    id: "flat",
    label: "Poster",
    summary: "The state fills one half of the screen, the facts scroll beside it",
  },
  {
    id: "spark",
    label: "Line map",
    summary: "Each section is a line, each component a stop with a mark per day",
  },
];

export const BAR_STYLES: BarStyleOption[] = [
  {
    id: "bars",
    label: "Bars",
    summary: "One bar per day, taller when something was wrong",
  },
  {
    id: "signal",
    label: "Ribbon",
    summary: "One continuous line that thickens on bad days",
  },
  {
    id: "blocks",
    label: "Blocks",
    summary: "One square per day, split or slit on bad days",
  },
];

export function isLightColorTheme(theme: string): boolean {
  return theme === "light" || theme === "minimal-light";
}

export function resolveDataThemeAttr(
  theme: string | undefined,
  systemPrefersLight: boolean,
): string {
  const t = (theme || "forest").toLowerCase();
  if (t === "system") return systemPrefersLight ? "light" : "forest";
  return t;
}
