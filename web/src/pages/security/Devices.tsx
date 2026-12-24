import { useCallback, useEffect, useState } from "react";
import { Notice } from "../../components/Notice";
import { Section } from "../../components/PageHeader";
import { StatusText } from "../../components/StatusBadge";
import { authClient } from "../../lib/auth-client";
import { formatDateTime } from "../../lib/format";
import { relativeTime } from "../../lib/time";

interface SessionRow {
  id: string;
  token: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const BROWSERS: Array<[RegExp, string]> = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\/|Chromium\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** "Firefox on macOS" from a user agent string; the raw string goes in a tooltip. */
function deviceName(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? ua.split(/[\s/]/)[0] ?? "Unknown device";
}

const isoOf = (d: Date | string) => new Date(d).toISOString();

/** Browsers signed in to this account, with a way to sign each one out. */
export function Devices({ version }: { version: number }) {
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, current] = await Promise.all([authClient.listSessions(), authClient.getSession()]);
      if (list.error) throw new Error(list.error.message);
      setError(null);
      setCurrentId(current.data?.session.id ?? null);
      setSessions(
        [...((list.data ?? []) as unknown as SessionRow[])].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        ),
      );
    } catch (err) {
      setSessions((prev) => prev ?? []);
      setError((err instanceof Error && err.message) || "Could not load the signed-in devices");
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` changes when a password change signed devices out
  useEffect(() => {
    void load();
  }, [load, version]);

  const signOut = async (row: SessionRow | "others") => {
    setBusy(row === "others" ? "others" : row.id);
    try {
      const res =
        row === "others" ? await authClient.revokeOtherSessions() : await authClient.revokeSession({ token: row.token });
      if (res.error) throw new Error(res.error.message);
      await load();
    } catch (err) {
      setError((err instanceof Error && err.message) || "Could not sign out that device");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      id="devices-title"
      title="Signed-in devices"
      aside={
        sessions &&
        sessions.length > 1 && (
          <button
            type="button"
            onClick={() => signOut("others")}
            disabled={busy !== null}
            className="pg-btn pg-btn--secondary"
          >
            {busy === "others" ? "Signing out" : "Sign out all others"}
          </button>
        )
      }
    >
      {error && (
        <div className="mb-3">
          <Notice
            tone="down"
            action={
              <button type="button" onClick={load} className="pg-btn pg-btn--secondary pg-btn--compact">
                Try again
              </button>
            }
          >
            {error}
          </Notice>
        </div>
      )}
      {sessions === null ? (
        <div className="pg-skeleton h-36" role="status" aria-label="Loading devices" />
      ) : (
        sessions.length > 0 && (
          <div className="pg-panel overflow-hidden">
            <table className="pg-table pg-table--stack">
              <thead>
                <tr>
                  <th scope="col">Device</th>
                  <th scope="col">IP address</th>
                  <th scope="col">Signed in</th>
                  <th scope="col">Last active</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((row) => (
                  <tr key={row.id}>
                    <td className="font-semibold" title={row.userAgent ?? undefined}>
                      {deviceName(row.userAgent)}
                    </td>
                    <td data-label="IP address" className="pg-num">
                      {row.ipAddress || "Unknown"}
                    </td>
                    <td data-label="Signed in" title={formatDateTime(isoOf(row.createdAt))}>
                      {relativeTime(isoOf(row.createdAt))}
                    </td>
                    <td data-label="Last active" title={formatDateTime(isoOf(row.updatedAt))}>
                      {relativeTime(isoOf(row.updatedAt))}
                    </td>
                    <td className="pg-right">
                      {row.id === currentId ? (
                        <StatusText state="up" label="This device" />
                      ) : (
                        <button
                          type="button"
                          onClick={() => signOut(row)}
                          disabled={busy !== null}
                          aria-label={`Sign out ${deviceName(row.userAgent)}, last active ${relativeTime(isoOf(row.updatedAt))}`}
                          className="pg-btn pg-btn--compact"
                        >
                          Sign out
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </Section>
  );
}
