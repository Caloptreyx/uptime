import { type ReactNode, useId } from "react";
import { BAR_STYLES, COLOR_THEMES, type ColorThemeOption, LAYOUT_THEMES } from "../../lib/status-themes";
import "../../styles/days.css";

export type LayoutId = "classic" | "signal" | "flat" | "spark";
export type BarStyleId = "bars" | "signal" | "blocks";

export function layoutMeta(id: string | null | undefined) {
  return LAYOUT_THEMES.find((l) => l.id === id) ?? LAYOUT_THEMES[0];
}

export function paletteMeta(id: string | null | undefined): ColorThemeOption {
  return COLOR_THEMES.find((c) => c.id === id) ?? COLOR_THEMES[0];
}

const LIGHT = paletteMeta("light");
const DARK = paletteMeta("forest");

type Ink = Pick<ColorThemeOption, "bg" | "surface" | "ink" | "accent">;

/** One layout as a sketch on a 160 by 100 canvas, in the palette's own colours. */
function Scene({ layout, c }: { layout: LayoutId; c: Ink }) {
  const mark = (x: number, y: number, w: number, h: number, fill: string, o = 1, r = 1) => (
    <rect x={x} y={y} width={w} height={h} rx={r} fill={fill} opacity={o} />
  );
  const history = (x: number, y: number, w: number, n: number, h: number, fill = c.accent) =>
    Array.from({ length: n }, (_, i) => {
      const step = w / n;
      const tall = i % 11 === 7;
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: static sketch
        <rect key={i} x={x + i * step} y={tall ? y - 1.4 : y} width={step - 0.7} height={tall ? h + 1.4 : h} fill={fill} />
      );
    });
  const head = (
    <>
      {mark(8, 7, 7, 7, c.accent, 1, 1.6)}
      {mark(18, 8, 34, 3, c.ink)}
      {mark(18, 12.4, 22, 1.4, c.ink, 0.5)}
      {mark(130, 7, 22, 7, c.accent, 1, 1.6)}
    </>
  );
  switch (layout) {
    case "signal":
      return (
        <>
          {mark(0, 0, 160, 100, c.bg, 1, 0)}
          {head}
          {mark(8, 20, 144, 74, "#0c0c0d", 1, 3)}
          {mark(8, 20, 144, 3, "#3ad07f", 1, 1.5)}
          {mark(14, 28, 48, 7, "#ffffff")}
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              {mark(8, 41 + i * 10.4, 144, 0.5, "#ffffff", 0.25, 0)}
              {mark(14, 44.6 + i * 10.4, 26 + ((i * 9) % 16), 2.8, "#ffffff", 0.9)}
              {mark(70, 45.1 + i * 10.4, 56, 1.9, "#3ad07f")}
              {i % 2 === 1 && mark(98, 43.4 + i * 10.4, 4, 5.4, "#ff6b61", 1, 0.5)}
              {mark(132, 44.6 + i * 10.4, 14, 2.8, "#3ad07f")}
            </g>
          ))}
        </>
      );
    case "flat":
      return (
        <>
          {mark(0, 0, 160, 100, c.bg, 1, 0)}
          {mark(0, 0, 72, 100, c.accent, 1, 0)}
          {mark(6, 7, 26, 3, c.bg)}
          {mark(6, 46, 50, 9, c.bg)}
          {mark(6, 58, 36, 9, c.bg)}
          {mark(6, 72, 44, 2, c.bg, 0.75)}
          {mark(6, 91, 20, 2, c.bg, 0.75)}
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              {mark(80, 14 + i * 16.6, 72, i === 0 ? 1.4 : 0.6, c.ink, i === 0 ? 1 : 0.3, 0)}
              {mark(80, 18.6 + i * 16.6, 20 + ((i * 7) % 14), 2.4, c.ink, 0.85)}
              {history(80, 24 + i * 16.6, 72, 22, 3.6)}
            </g>
          ))}
        </>
      );
    case "spark":
      return (
        <>
          {mark(0, 0, 160, 100, c.bg, 1, 0)}
          {head}
          <circle cx="14" cy="27" r="4.6" fill="none" stroke={c.ink} strokeWidth="2.4" />
          {mark(23, 23.4, 66, 7, c.ink)}
          {[0, 1].map((k) => (
            <g key={k}>
              {mark(8 + k * 74, 38, 70, 56, c.surface, 1, 2.6)}
              {mark(13 + k * 74, 42, 24, 3, c.ink)}
              {mark(14.6 + k * 74, 51, 2.8, 32, c.accent, 1, 0)}
              {[0, 1, 2].map((i) => (
                <g key={i}>
                  <circle cx={16 + k * 74} cy={52 + i * 15.6} r="3" fill={c.surface} stroke={c.ink} strokeWidth="1.5" />
                  {mark(22 + k * 74, 50.6 + i * 15.6, 20, 2.4, c.ink, 0.85)}
                  {Array.from({ length: 24 }, (_, d) => (
                    <circle
                      // biome-ignore lint/suspicious/noArrayIndexKey: static sketch
                      key={d}
                      cx={23 + k * 74 + (d % 12) * 4.2}
                      cy={56.6 + i * 15.6 + Math.floor(d / 12) * 4}
                      r="1.4"
                      fill={c.accent}
                    />
                  ))}
                </g>
              ))}
            </g>
          ))}
        </>
      );
    default:
      return (
        <>
          {mark(0, 0, 160, 100, c.bg, 1, 0)}
          {head}
          {mark(8, 20, 144, 32, c.accent, 1, 3.4)}
          {mark(14, 26, 82, 10, c.bg)}
          {mark(14, 41, 60, 2.2, c.bg, 0.8)}
          {mark(8, 57, 144, 1.4, c.ink, 1, 0)}
          {mark(8, 62, 144, 32, c.surface, 1, 2.6)}
          {[0, 1, 2].map((i) => (
            <g key={i}>
              {i > 0 && mark(8, 62 + i * 10.7, 144, 0.5, c.ink, 0.25, 0)}
              {mark(13, 66 + i * 10.7, 20 + i * 5, 2.6, c.ink, 0.85)}
              {history(46, 65.4 + i * 10.7, 82, 26, 4)}
              {mark(134, 66 + i * 10.7, 13, 2.6, c.accent)}
            </g>
          ))}
        </>
      );
  }
}

/** Miniature public page. "Match system" shows its dark and light halves side by side. */
export function PageThumb({ layout, palette }: { layout: string; palette: string }) {
  const clip = useId();
  const id = layoutMeta(layout).id;
  const p = paletteMeta(palette);
  return (
    <svg viewBox="0 0 160 100" className="pt" aria-hidden="true">
      {p.mode === "system" ? (
        <>
          <clipPath id={clip}>
            <rect x={80} width={80} height={100} />
          </clipPath>
          <Scene layout={id} c={DARK} />
          <g clipPath={`url(#${clip})`}>
            <Scene layout={id} c={LIGHT} />
          </g>
        </>
      ) : (
        <Scene layout={id} c={p} />
      )}
    </svg>
  );
}

function Choice({
  name,
  value,
  checked,
  onSelect,
  label,
  description,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <label className="pick">
      <input type="radio" name={name} value={value} checked={checked} onChange={onSelect} className="sr-only" />
      {children}
      <span className="block px-1 pb-1">
        <b className="block font-semibold">{label}</b>
        <span className="pg-muted block text-[14px] leading-snug">{description}</span>
      </span>
    </label>
  );
}

function Choices({ legend, className, children }: { legend: string; className: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="pg-label">{legend}</legend>
      <div className={`grid gap-2 ${className}`}>{children}</div>
    </fieldset>
  );
}

/** Layout picker drawn in the chosen palette. */
export function LayoutPicker({ value, palette, onChange }: { value: LayoutId; palette: string; onChange: (v: LayoutId) => void }) {
  return (
    <Choices legend="Layout" className="grid-cols-2">
      {LAYOUT_THEMES.map((l) => (
        <Choice
          key={l.id}
          name="sp-layout"
          value={l.id}
          checked={value === l.id}
          onSelect={() => onChange(l.id)}
          label={l.label}
          description={l.summary}
        >
          <PageThumb layout={l.id} palette={palette} />
        </Choice>
      ))}
    </Choices>
  );
}

/** Palette picker drawn in the chosen layout. */
export function PalettePicker({ value, layout, onChange }: { value: string; layout: LayoutId; onChange: (v: string) => void }) {
  return (
    <Choices legend="Palette" className="grid-cols-2 sm:grid-cols-3">
      {COLOR_THEMES.map((c) => (
        <Choice
          key={c.id}
          name="sp-palette"
          value={c.id}
          checked={value === c.id}
          onSelect={() => onChange(c.id)}
          label={c.label}
          description={c.description}
        >
          <PageThumb layout={layout} palette={c.id} />
        </Choice>
      ))}
    </Choices>
  );
}

const SAMPLE: Array<"up" | "warn" | "down"> = Array.from({ length: 22 }, (_, i) =>
  i === 7 || i === 8 ? "warn" : i === 15 ? "down" : "up",
);

export function BarStylePicker({ value, onChange }: { value: BarStyleId; onChange: (v: BarStyleId) => void }) {
  return (
    <Choices legend="Daily history" className="sm:grid-cols-3">
      {BAR_STYLES.map((b) => (
        <Choice
          key={b.id}
          name="sp-bars"
          value={b.id}
          checked={value === b.id}
          onSelect={() => onChange(b.id)}
          label={b.label}
          description={b.summary}
        >
          <span className="pg-inset block px-3 py-3" aria-hidden="true">
            <span className="ps-bars" data-style={b.id} style={{ height: 24, gap: b.id === "signal" ? 0 : b.id === "bars" ? 2 : 1 }}>
              {SAMPLE.map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static sample
                <span key={i} className="ps-day" data-bucket={s} />
              ))}
            </span>
          </span>
        </Choice>
      ))}
    </Choices>
  );
}
