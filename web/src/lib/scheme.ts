import { useCallback, useEffect, useState } from "react";

/** Dashboard colour scheme: follow the system (default) or a fixed choice the user picked. */
export type SchemePreference = "system" | "light" | "dark";

const KEY = "uptime.scheme";
const query = "(prefers-color-scheme: dark)";

function readPreference(): SchemePreference {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function resolve(pref: SchemePreference): "light" | "dark" {
  if (pref !== "system") return pref;
  return typeof matchMedia !== "undefined" && matchMedia(query).matches ? "dark" : "light";
}

/** The saved preference, the scheme in effect, and a setter that persists and applies it. */
export function useScheme() {
  const [preference, setPreference] = useState<SchemePreference>(readPreference);
  const [scheme, setScheme] = useState<"light" | "dark">(() => resolve(readPreference()));

  useEffect(() => {
    const apply = () => {
      const next = resolve(preference);
      document.documentElement.dataset.scheme = next;
      setScheme(next);
    };
    apply();
    if (preference !== "system") return;
    const mq = matchMedia(query);
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [preference]);

  const choose = useCallback((next: SchemePreference) => {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Private mode: the choice lasts for this page view.
    }
    setPreference(next);
  }, []);

  return { preference, scheme, setPreference: choose };
}
