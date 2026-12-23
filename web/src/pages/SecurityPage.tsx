import { useEffect, useState } from "react";
import { CopyButton } from "../components/CopyButton";
import { PageHeader, Section } from "../components/PageHeader";
import { type AuthMeResponse, type AuthProvidersResponse, api } from "../lib/api";
import { Devices } from "./security/Devices";
import { Password } from "./security/Password";
import { Tokens } from "./security/Tokens";
import { TwoFactor } from "./security/TwoFactor";

/** How you sign in, and how scripts and Prometheus do. */
export function SecurityPage({ me, onRefreshMe }: { me: AuthMeResponse; onRefreshMe: () => Promise<void> }) {
  const [passwordLogin, setPasswordLogin] = useState(true);
  const [devicesVersion, setDevicesVersion] = useState(0);
  /** Filled into the CLI example right after a token is created. */
  const [rawToken, setRawToken] = useState<string | null>(null);

  useEffect(() => {
    api<AuthProvidersResponse>("/api/auth/providers")
      .then((res) => setPasswordLogin(res.passwordEnabled !== false))
      .catch(() => {});
  }, []);

  const isOrgAdmin =
    me.is_server_admin || me.active_organization_role === "owner" || me.active_organization_role === "admin";
  const { origin, host } = window.location;

  return (
    <div className="space-y-9">
      <PageHeader title="Security and API" description="How you sign in, and how your scripts do." />

      <div className={passwordLogin ? "grid gap-9 xl:grid-cols-2 xl:gap-4" : undefined}>
        <TwoFactor enabled={!!me.user.twoFactorEnabled} onChanged={onRefreshMe} />
        {passwordLogin && <Password onOthersSignedOut={() => setDevicesVersion((v) => v + 1)} />}
      </div>
      <Devices version={devicesVersion} />
      {isOrgAdmin && <Tokens key={me.active_organization_id} onCreated={setRawToken} />}

      <div className="grid gap-9 xl:grid-cols-2 xl:gap-4">
        <Snippet
          id="cli-title"
          title="Monitors in Git"
          text="Export your setup with the uptime CLI, review changes as a diff, then apply them."
          code={`export UPTIME_URL="${origin}"
export UPTIME_TOKEN="${rawToken ?? "pgk_your_api_token"}"
uptime export --out uptime.json
uptime diff --file uptime.json
uptime apply --file uptime.json`}
        />
        <Snippet
          id="prom-title"
          title="Prometheus"
          text="/metrics carries monitor health, latency per region, 24-hour uptime, probe health and open incidents. Set METRICS_TOKEN on the server to protect it."
          code={`scrape_configs:
  - job_name: uptime
    metrics_path: /metrics
    # authorization:
    #   credentials: "<METRICS_TOKEN>"
    static_configs:
      - targets: ["${host}"]`}
        />
      </div>
    </div>
  );
}

function Snippet({ id, title, text, code }: { id: string; title: string; text: string; code: string }) {
  return (
    <Section id={id} title={title} aside={<CopyButton value={code} label={`Copy: ${title}`} text="Copy" />}>
      <div className="pg-panel space-y-4 p-5">
        <p>{text}</p>
        <pre className="pg-code">{code}</pre>
      </div>
    </Section>
  );
}
