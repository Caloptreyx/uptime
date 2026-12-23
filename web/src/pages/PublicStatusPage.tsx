import { Eye, EyeOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { BrandMark } from "../components/BrandMark";
import type { PublicStatusLockedPayload, PublicStatusPayload } from "../lib/api";
import { capitalize, inkOn } from "../lib/format";
import { COLOR_THEMES, isLightColorTheme, resolveDataThemeAttr } from "../lib/status-themes";
import { PoweredBy, StatusView } from "./public-status/StatusView";

type LoadError = "not_found" | "network" | "unauthorized";

const ERROR_COPY: Record<LoadError, { title: string; body: string }> = {
  not_found: {
    title: "No status page here",
    body: "The link may be mistyped, or the page is no longer published. Check the address with the team that shared it.",
  },
  unauthorized: {
    title: "This page is private",
    body: "Ask the team that runs this service for a link or a password.",
  },
  network: {
    title: "The page did not load",
    body: "The server did not answer. Check your connection and try again.",
  },
};

/** A public status page: loads it by slug or custom domain, asks for its password, keeps it live. */
export function PublicStatusPage({
  initialData,
  initialLocked,
}: {
  initialData?: PublicStatusPayload;
  initialLocked?: PublicStatusLockedPayload;
}) {
  const { slug: routeSlug } = useParams();
  const [data, setData] = useState<PublicStatusPayload | null>(initialData ?? null);
  const [locked, setLocked] = useState<PublicStatusLockedPayload | null>(initialLocked ?? null);
  const [err, setErr] = useState<LoadError | null>(null);
  const [retrying, setRetrying] = useState(false);

  // Theme the visitor picked, over the page's own; "system" pages follow the visitor's setting.
  const [themeOverride, setThemeOverride] = useState<string | null>(null);
  const [systemPrefersLight, setSystemPrefersLight] = useState(
    () => window.matchMedia("(prefers-color-scheme: light)").matches,
  );

  // Re-render once a minute so relative times ("3m ago") stay honest.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((v) => v + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const listener = (e: MediaQueryListEvent) => setSystemPrefersLight(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  /** `silent` refreshes keep the current view on failure instead of showing an error screen. */
  const fetchBySlug = useCallback(async (slug: string, silent = false) => {
    if (!silent) setErr(null);
    try {
      const res = await fetch(`/api/v1/public/status/${slug}`, { credentials: "include" });
      if (res.ok) {
        const payload = (await res.json()) as PublicStatusPayload;
        setLocked(null);
        setData(payload);
      } else if (res.status === 401) {
        const body = (await res.json()) as PublicStatusLockedPayload;
        if (body?.password_required) {
          setData(null);
          setLocked(body);
        } else if (!silent) {
          setErr("unauthorized");
        }
      } else if (res.status === 404) {
        // Unpublished pages: a signed-in member of the page's workspace gets a preview;
        // everyone else (no session, other workspaces) gets the same not-found.
        const preview = await fetch(`/api/v1/status-pages/preview/${encodeURIComponent(slug)}`, {
          credentials: "include",
        });
        // Servers without the preview route answer with the SPA's HTML, so check the type.
        if (preview.ok && preview.headers.get("content-type")?.includes("application/json")) {
          setLocked(null);
          setData((await preview.json()) as PublicStatusPayload);
        } else if (!silent) {
          setErr("not_found");
        }
      } else if (!silent) {
        setErr("not_found");
      }
    } catch {
      if (!silent) setErr("network");
    }
  }, []);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLocked(null);
      return;
    }
    if (initialLocked) {
      setLocked(initialLocked);
      return;
    }
    if (!routeSlug) return;
    fetchBySlug(routeSlug);
  }, [routeSlug, initialData, initialLocked, fetchBySlug]);

  // Keep the page live: refetch every minute while the tab is visible and when it regains focus.
  const refreshSlug = data?.slug ?? null;
  useEffect(() => {
    if (!refreshSlug) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void fetchBySlug(refreshSlug, true);
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshSlug, fetchBySlug]);

  const baseTheme = data?.theme ?? locked?.theme ?? "forest";
  const themeAttr = resolveDataThemeAttr(themeOverride ?? baseTheme, systemPrefersLight);
  const currentlyLight = isLightColorTheme(themeAttr);

  // Document title, description, theme color and favicon for this page. The server injects the
  // same tags into index.html for crawlers; this keeps them right in the SPA and restores the
  // app defaults when the visitor navigates away.
  const metaTitle = data?.title ?? locked?.title;
  const metaDescription =
    (data ? data.description : locked?.description) ??
    (metaTitle ? `Live status, uptime history and incidents for ${metaTitle}.` : "");
  const metaFavicon = data?.favicon_url ?? null;
  const metaThemeColor = COLOR_THEMES.find((c) => c.id === themeAttr)?.bg ?? COLOR_THEMES[0].bg;
  useEffect(() => {
    if (!metaTitle) return;
    const restore: Array<() => void> = [];
    const prevTitle = document.title;
    document.title = metaTitle;
    restore.push(() => {
      document.title = prevTitle;
    });
    const setHeadAttr = (selector: string, make: () => HTMLElement, attr: string, value: string) => {
      let el = document.head.querySelector<HTMLElement>(selector);
      const created = !el;
      if (!el) {
        el = make();
        document.head.appendChild(el);
      }
      const node = el;
      const prev = node.getAttribute(attr);
      node.setAttribute(attr, value);
      restore.push(() => {
        if (created) node.remove();
        else if (prev != null) node.setAttribute(attr, prev);
      });
    };
    const meta = (name: string) => () => {
      const m = document.createElement("meta");
      m.setAttribute("name", name);
      return m;
    };
    setHeadAttr("meta[name='description']", meta("description"), "content", metaDescription);
    setHeadAttr("meta[name='theme-color']", meta("theme-color"), "content", metaThemeColor);
    if (metaFavicon) {
      setHeadAttr(
        "link[rel='icon']",
        () => {
          const l = document.createElement("link");
          l.rel = "icon";
          return l;
        },
        "href",
        metaFavicon,
      );
      // The app icon is declared as SVG; drop the type so a PNG or ICO favicon still applies.
      const icon = document.head.querySelector<HTMLLinkElement>("link[rel='icon']");
      const prevType = icon?.getAttribute("type");
      if (icon && prevType) {
        icon.removeAttribute("type");
        restore.push(() => icon.setAttribute("type", prevType));
      }
    }
    return () => {
      for (const undo of restore.reverse()) undo();
    };
  }, [metaTitle, metaDescription, metaFavicon, metaThemeColor]);

  const toggleLightDark = () => {
    if (currentlyLight) {
      setThemeOverride(!isLightColorTheme(baseTheme) && baseTheme !== "system" ? baseTheme : "forest");
    } else {
      setThemeOverride(isLightColorTheme(baseTheme) ? baseTheme : "light");
    }
  };

  if (err) {
    const copy = ERROR_COPY[err];
    return (
      <div className="ps-root ps-gate">
        <main>
          <h1 className="ps-gate__title">{copy.title}</h1>
          <p className="mt-4 max-w-[48ch] text-[17px]">{copy.body}</p>
          {err === "not_found" && routeSlug && (
            <p className="pg-muted mt-4 break-all font-mono text-[14px]">/status/{routeSlug}</p>
          )}
          {err === "network" && routeSlug && (
            <button
              type="button"
              disabled={retrying}
              className="pg-btn pg-btn--primary mt-6"
              onClick={async () => {
                setRetrying(true);
                await fetchBySlug(routeSlug);
                setRetrying(false);
              }}
            >
              {retrying ? "Loading" : "Try again"}
            </button>
          )}
        </main>
        <footer className="ps-footer">
          <PoweredBy />
        </footer>
      </div>
    );
  }

  if (locked && !data) return <PasswordGate page={locked} theme={themeAttr} onUnlocked={fetchBySlug} />;

  if (!data) {
    return (
      <div className="ps-root" role="status" aria-label="Loading status page">
        <div className="ps-wrap max-w-[1180px]">
          <div className="ps-header">
            <div className="pg-skeleton h-11 w-64" />
            <div className="pg-skeleton h-10 w-40" />
          </div>
          <div className="space-y-3">
            <div className="pg-skeleton h-56 !rounded-[20px]" />
            <div className="pg-skeleton h-72 !rounded-[14px]" />
            <div className="pg-skeleton h-52 !rounded-[14px]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <StatusView data={data} theme={themeAttr} onToggleTheme={{ light: currentlyLight, run: toggleLightDark }} />
  );
}

/** A password-protected page before it is unlocked. Wrong tries lock the form for a while. */
function PasswordGate({
  page: locked,
  theme,
  onUnlocked,
}: {
  page: PublicStatusLockedPayload;
  theme: string;
  onUnlocked: (slug: string) => Promise<void>;
}) {
  const [unlockPassword, setUnlockPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [lockNow, setLockNow] = useState(() => Date.now());

  // Lockout countdown on the password page.
  useEffect(() => {
    if (lockedUntil == null) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setLockNow(now);
      if (now >= lockedUntil) {
        setLockedUntil(null);
        setUnlockErr(null);
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockedUntil]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockedUntil != null) return;
    if (!unlockPassword.trim()) {
      setUnlockErr("Enter the access password.");
      return;
    }
    setUnlockErr(null);
    setUnlocking(true);
    try {
      const res = await fetch(`/api/v1/public/status/${locked.slug}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ password: unlockPassword }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = body?.error ? String(body.error) : "";
        if (res.status === 429) {
          const minutes = message.match(/in (\d+) minute/);
          const secs =
            typeof body?.retry_after_secs === "number"
              ? body.retry_after_secs
              : minutes
                ? Number(minutes[1]) * 60
                : null;
          if (secs != null) {
            const now = Date.now();
            setLockNow(now);
            setLockedUntil(now + secs * 1000);
          }
        }
        setUnlockErr(message ? capitalize(message.replace(/\.?$/, ".")) : "That password is not correct.");
        return;
      }
      setUnlockPassword("");
      await onUnlocked(locked.slug);
    } catch {
      setUnlockErr("Could not reach the server. Check your connection and try again.");
    } finally {
      setUnlocking(false);
    }
  };

  const secs = lockedUntil != null ? Math.max(0, Math.ceil((lockedUntil - lockNow) / 1000)) : 0;
  const errText =
    lockedUntil != null
      ? `Too many failed attempts. Try again in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}.`
      : unlockErr;
  const accent = locked.accent_color
    ? ({
        "--p-accent": locked.accent_color,
        "--p-action": locked.accent_color,
        "--p-action-ink": inkOn(locked.accent_color),
      } as React.CSSProperties)
    : undefined;

  return (
    <div data-theme={theme} className="ps-root ps-gate" style={accent}>
      <main>
        {locked.logo_url ? (
          <img src={locked.logo_url} alt="" className="h-14 w-14 object-contain" />
        ) : (
          <BrandMark size={52} />
        )}
        <h1 className="ps-gate__title mt-6">{locked.title}</h1>
        <p className="mt-4 max-w-[48ch] text-[17px]">
          {locked.description ? `${locked.description.replace(/\.?$/, ".")} ` : ""}
          This status page needs a password.
        </p>
        <form onSubmit={handleUnlock} noValidate className="mt-7 max-w-[420px] space-y-3">
          <div>
            <label htmlFor="sp-unlock-pw" className="pg-label">
              Password
            </label>
            <div className="relative">
              <input
                id="sp-unlock-pw"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                autoFocus
                value={unlockPassword}
                onChange={(e) => {
                  setUnlockPassword(e.target.value);
                  if (lockedUntil == null) setUnlockErr(null);
                }}
                aria-invalid={errText ? true : undefined}
                aria-describedby={errText ? "sp-unlock-err" : undefined}
                className="pg-input pr-12"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="pg-icon-btn absolute right-0.5 top-1/2 -translate-y-1/2"
              >
                {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </div>
            {errText && (
              <p id="sp-unlock-err" role={lockedUntil != null ? undefined : "alert"} className="pg-field-error">
                {errText}
              </p>
            )}
          </div>
          <button type="submit" disabled={unlocking || lockedUntil != null} className="pg-btn pg-btn--primary">
            {unlocking ? "Checking" : "Open status page"}
          </button>
        </form>
      </main>
      {(locked.footer_text || !locked.hide_powered_by) && (
        <footer className="ps-footer">
          {locked.footer_text && <p>{locked.footer_text}</p>}
          {!locked.hide_powered_by && <PoweredBy />}
        </footer>
      )}
    </div>
  );
}
