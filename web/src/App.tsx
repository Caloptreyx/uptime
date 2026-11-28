import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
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
import { AdminPage } from "./pages/AdminPage";
import { AuthPage } from "./pages/AuthPage";
import { IncidentsPage } from "./pages/IncidentsPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { MonitorDetailPage } from "./pages/MonitorDetailPage";
import { MonitorsPage } from "./pages/MonitorsPage";
import { NewMonitorPage } from "./pages/NewMonitorPage";
import { OrganizationPage } from "./pages/OrganizationPage";
import { OverviewPage } from "./pages/OverviewPage";
import { PublicStatusPage } from "./pages/PublicStatusPage";
import { SecurityPage } from "./pages/SecurityPage";
import { StatusPagesPage } from "./pages/StatusPagesPage";
import { WorkersPage } from "./pages/WorkersPage";

function ProtectedApp() {
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [customDomainStatus, setCustomDomainStatus] =
    useState<PublicStatusPayload | null>(null);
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
      // Check if the current Host matches a published custom-domain status page
      if (
        typeof window !== "undefined" &&
        !window.location.pathname.startsWith("/status/") &&
        !window.location.pathname.startsWith("/login") &&
        !window.location.pathname.startsWith("/register")
      ) {
        try {
          const hostRes = await fetch("/api/v1/public/status-by-host", {
            credentials: "include",
          });
          if (hostRes.ok) {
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
          // Not a custom-domain status page; continue to normal app auth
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
    const es = new EventSource("/api/v1/events", { withCredentials: true });
    es.onopen = () => setLiveConnected(true);
    es.onerror = () => setLiveConnected(false);
    es.onmessage = () => {
      setLiveTick((t) => t + 1);
    };
    return () => {
      es.close();
      setLiveConnected(false);
    };
  }, [me?.user.id, me?.active_organization_id]);

  const handleSwitchOrg = async (orgId: string) => {
    setApiOrganizationId(orgId);
    await authClient.organization.setActive({ organizationId: orgId });
    await loadMe();
    setLiveTick((t) => t + 1);
  };

  if (loading) {
    return (
      <div
        className="flex min-h-dvh items-center justify-center gap-3 text-[14px]"
        role="status"
        style={{ backgroundColor: "var(--p-bg)", color: "var(--p-muted)" }}
      >
        <BrandMark size={22} />
        <span>Loading Uptime</span>
      </div>
    );
  }

  if (customDomainStatus || customDomainLocked) {
    return (
      <PublicStatusPage
        initialData={customDomainStatus ?? undefined}
        initialLocked={customDomainLocked ?? undefined}
      />
    );
  }

  return (
    <Routes>
      <Route path="/status/:slug" element={<PublicStatusPage />} />
      <Route
        path="/login"
        element={<AuthPage mode="login" onSuccess={loadMe} />}
      />
      <Route
        path="/register"
        element={<AuthPage mode="register" onSuccess={loadMe} />}
      />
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
              <Routes>
                <Route
                  path="/"
                  element={<OverviewPage liveTick={liveTick} />}
                />
                <Route
                  path="/monitors"
                  element={<MonitorsPage liveTick={liveTick} />}
                />
                <Route path="/monitors/new" element={<NewMonitorPage />} />
                <Route
                  path="/monitors/:id"
                  element={<MonitorDetailPage liveTick={liveTick} />}
                />
                <Route
                  path="/incidents"
                  element={<IncidentsPage liveTick={liveTick} />}
                />
                <Route path="/status-pages" element={<StatusPagesPage />} />
                <Route
                  path="/workers"
                  element={
                    <WorkersPage
                      isServerAdmin={me.is_server_admin}
                      liveTick={liveTick}
                    />
                  }
                />
                <Route path="/integrations" element={<IntegrationsPage />} />
                <Route
                  path="/organization"
                  element={<OrganizationPage me={me} />}
                />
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
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </AppShell>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ProtectedApp />
    </BrowserRouter>
  );
}
