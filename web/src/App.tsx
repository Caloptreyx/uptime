import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { BrandMark } from "./components/BrandMark";
import {
  type AuthMeResponse,
  type PublicStatusLockedPayload,
  type PublicStatusPayload,
  api,
  setApiOrganizationId,
} from "./lib/api";
import { authClient } from "./lib/auth-client";

// Route-level code splitting: the public status page and the sign-in screen never download the
// dashboard (charts, editors), and each dashboard view loads on first visit.
const PublicStatusPage = lazy(() =>
  import("./pages/PublicStatusPage").then((m) => ({ default: m.PublicStatusPage })),
);
const AuthPage = lazy(() => import("./pages/AuthPage").then((m) => ({ default: m.AuthPage })));
const PasswordResetPage = lazy(() =>
  import("./pages/PasswordResetPage").then((m) => ({ default: m.PasswordResetPage })),
);
const OverviewPage = lazy(() =>
  import("./pages/OverviewPage").then((m) => ({ default: m.OverviewPage })),
);
const MonitorsPage = lazy(() =>
  import("./pages/MonitorsPage").then((m) => ({ default: m.MonitorsPage })),
);
const NewMonitorPage = lazy(() =>
  import("./pages/NewMonitorPage").then((m) => ({ default: m.NewMonitorPage })),
);
const MonitorDetailPage = lazy(() =>
  import("./pages/MonitorDetailPage").then((m) => ({ default: m.MonitorDetailPage })),
);
const IncidentsPage = lazy(() =>
  import("./pages/IncidentsPage").then((m) => ({ default: m.IncidentsPage })),
);
const StatusPagesPage = lazy(() =>
  import("./pages/StatusPagesPage").then((m) => ({ default: m.StatusPagesPage })),
);
const MaintenancePage = lazy(() =>
  import("./pages/MaintenancePage").then((m) => ({ default: m.MaintenancePage })),
);
const WorkersPage = lazy(() =>
  import("./pages/WorkersPage").then((m) => ({ default: m.WorkersPage })),
);
const IntegrationsPage = lazy(() =>
  import("./pages/IntegrationsPage").then((m) => ({ default: m.IntegrationsPage })),
);
const OrganizationPage = lazy(() =>
  import("./pages/OrganizationPage").then((m) => ({ default: m.OrganizationPage })),
);
const SecurityPage = lazy(() =>
  import("./pages/SecurityPage").then((m) => ({ default: m.SecurityPage })),
);
const AdminPage = lazy(() => import("./pages/AdminPage").then((m) => ({ default: m.AdminPage })));

function FullScreenLoading() {
  return (
    <div className="flex min-h-dvh items-center justify-center gap-4 text-[19px] font-semibold" role="status">
      <BrandMark size={40} />
      Loading Uptime
    </div>
  );
}

/** Unbranded blank ground while a public status page's code loads (it is a customer's page). */
function PublicLoading() {
  return <div className="min-h-dvh" />;
}

/** Placeholder while a dashboard view's code loads: shaped like a page header and a plate. */
function ViewLoading() {
  return (
    <div className="space-y-8" role="status" aria-label="Loading page">
      <div className="pg-skeleton h-11 w-64" />
      <div className="pg-skeleton h-64" />
    </div>
  );
}

function NotFoundView() {
  const { pathname } = useLocation();
  return (
    <section className="pg-board">
      <div className="px-[var(--board-x)] py-9">
        <h1 className="pg-board__title">No page here</h1>
        <p className="mt-4 text-[17px]">
          Nothing lives at <code className="[overflow-wrap:anywhere]">{pathname}</code>. It may have moved or been
          deleted.
        </p>
        <Link to="/" className="pg-btn pg-btn--primary mt-6">
          Go to the overview
        </Link>
      </div>
    </section>
  );
}

function ProtectedApp() {
  const location = useLocation();
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [customDomainStatus, setCustomDomainStatus] = useState<PublicStatusPayload | null>(null);
  const [customDomainLocked, setCustomDomainLocked] =
    useState<PublicStatusLockedPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveTick, setLiveTick] = useState(0);

  const loadMe = useCallback(async () => {
    try {
      const data = await api<AuthMeResponse>("/api/v1/me");
      if (data.active_organization_id) {
        setApiOrganizationId(data.active_organization_id);
      }
      setMe(data);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      // A custom status-page domain serves its page at every path except the auth screens.
      const path = window.location.pathname;
      if (!/^\/(login|register|forgot-password|reset-password)(?:[/?#]|$)/.test(path)) {
        try {
          const hostRes = await fetch("/api/v1/public/status-by-host", {
            credentials: "include",
          });
          // 200: this Host is a published page; 401: it is password protected;
          // 204 (404 on older servers): not a custom domain, continue to the dashboard.
          if (hostRes.status === 200) {
            const payload = (await hostRes.json()) as PublicStatusPayload;
            if (!cancelled) {
              setCustomDomainStatus(payload);
              setLoading(false);
              return;
            }
          } else if (hostRes.status === 401) {
            const locked = (await hostRes.json()) as PublicStatusLockedPayload;
            if (!cancelled && locked?.password_required) {
              setCustomDomainLocked(locked);
              setLoading(false);
              return;
            }
          }
        } catch {
          // Network error: fall through to normal app auth.
        }
      }
      if (!cancelled) {
        await loadMe();
      }
    }
    boot();
    return () => {
      cancelled = true;
    };
  }, [loadMe]);

  useEffect(() => {
    if (!me) return;
    let es: EventSource | null = null;
    const connect = () => {
      es = new EventSource("/api/v1/events", { withCredentials: true });
      es.onopen = () => setLiveConnected(true);
      es.onerror = () => setLiveConnected(false);
      es.onmessage = () => setLiveTick((t) => t + 1);
    };
    const disconnect = () => {
      es?.close();
      setLiveConnected(false);
    };
    // A page kept in the back/forward cache would hold its connection, and a browser opens only
    // six per HTTP/1.1 host: a few full page loads would leave none for the next page.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) connect();
    };
    connect();
    window.addEventListener("pagehide", disconnect);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", disconnect);
      window.removeEventListener("pageshow", onShow);
      disconnect();
    };
  }, [me?.user.id, me?.active_organization_id]);

  const handleSwitchOrg = async (orgId: string) => {
    setApiOrganizationId(orgId);
    await authClient.organization.setActive({ organizationId: orgId });
    await loadMe();
    setLiveTick((t) => t + 1);
  };

  if (loading) return <FullScreenLoading />;

  if (customDomainStatus || customDomainLocked) {
    return (
      <Suspense fallback={<PublicLoading />}>
        <PublicStatusPage
          initialData={customDomainStatus ?? undefined}
          initialLocked={customDomainLocked ?? undefined}
        />
      </Suspense>
    );
  }

  // Workspace-scoped views need an active organization; a user without one (signed up but not
  // invited yet) is sent to /organization, which offers to create or join a workspace.
  const inWorkspace = (view: React.ReactNode) =>
    me?.active_organization_id ? view : <Navigate to="/organization" replace />;

  return (
    <Suspense fallback={<FullScreenLoading />}>
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" onSuccess={loadMe} />} />
        <Route path="/register" element={<AuthPage mode="register" onSuccess={loadMe} />} />
        <Route path="/forgot-password" element={<PasswordResetPage mode="forgot" />} />
        <Route path="/reset-password" element={<PasswordResetPage mode="reset" />} />
        <Route
          path="/*"
          element={
            me ? (
              <AppShell
                me={me}
                liveConnected={liveConnected}
                liveTick={liveTick}
                onRefreshMe={loadMe}
                onSwitchOrg={handleSwitchOrg}
              >
                <Suspense fallback={<ViewLoading />}>
                  <Routes>
                    <Route path="/" element={inWorkspace(<OverviewPage liveTick={liveTick} />)} />
                    <Route
                      path="/monitors"
                      element={inWorkspace(<MonitorsPage liveTick={liveTick} />)}
                    />
                    <Route path="/monitors/new" element={inWorkspace(<NewMonitorPage />)} />
                    <Route path="/monitors/:id/edit" element={inWorkspace(<NewMonitorPage />)} />
                    <Route
                      path="/monitors/:id"
                      element={inWorkspace(<MonitorDetailPage liveTick={liveTick} />)}
                    />
                    <Route
                      path="/incidents"
                      element={inWorkspace(<IncidentsPage liveTick={liveTick} />)}
                    />
                    <Route path="/status-pages" element={inWorkspace(<StatusPagesPage />)} />
                    <Route
                      path="/maintenance"
                      element={inWorkspace(<MaintenancePage />)}
                    />
                    <Route
                      path="/workers"
                      element={inWorkspace(
                        <WorkersPage isServerAdmin={me.is_server_admin} liveTick={liveTick} />,
                      )}
                    />
                    <Route path="/integrations" element={inWorkspace(<IntegrationsPage />)} />
                    <Route path="/organization" element={<OrganizationPage me={me} />} />
                    <Route
                      path="/security"
                      element={<SecurityPage me={me} onRefreshMe={loadMe} />}
                    />
                    <Route
                      path="/admin"
                      element={
                        me.is_server_admin ? (
                          <AdminPage currentUserId={me.user.id} />
                        ) : (
                          <Navigate to="/" replace />
                        )
                      }
                    />
                    <Route path="*" element={<NotFoundView />} />
                  </Routes>
                </Suspense>
              </AppShell>
            ) : (
              <Navigate
                to="/login"
                replace
                state={{ from: location.pathname + location.search + location.hash }}
              />
            )
          }
        />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public status pages render without the dashboard session check. */}
        <Route
          path="/status/:slug"
          element={
            <Suspense fallback={<PublicLoading />}>
              <PublicStatusPage />
            </Suspense>
          }
        />
        <Route path="*" element={<ProtectedApp />} />
      </Routes>
    </BrowserRouter>
  );
}
