import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { PageHeader } from "../components/PageHeader";
import { type MonitorGroupItem, api } from "../lib/api";
import { MONITOR_TYPES } from "../lib/monitor-types";

const FAMILIES = [
  ["Web & Synthetic", "Web and synthetic"],
  ["Network & Protocol", "Network"],
  ["Game Servers", "Game servers"],
  ["Security & Push", "Security and push"],
] as const;

const HTTP_TYPES = ["http", "http_keyword", "http_json"];
const HOST_PORT_TYPES = [
  "tcp",
  "udp",
  "tls",
  "minecraft_java",
  "minecraft_bedrock",
  "source_a2s",
  "fivem",
];

/** Absolute http(s) URL with a host part. */
const isHttpUrl = (v: string) => /^https?:\/\/[^\s/]+/i.test(v.trim());

type FieldA11y = {
  id: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
};

interface SyntheticStepDraft {
  name: string;
  method: string;
  url: string;
  body: string;
  keyword: string;
  extractName: string;
  extractSource: string;
  extractSelector: string;
}

export function NewMonitorPage() {
  const navigate = useNavigate();
  const [selectedType, setSelectedType] = useState("http");
  const [name, setName] = useState("");
  const [intervalSecs, setIntervalSecs] = useState(60);
  const [timeoutMs, setTimeoutMs] = useState(10000);
  const [quorumMin, setQuorumMin] = useState(1);
  const [confirmFailures, setConfirmFailures] = useState(2);
  const [regionsCsv, setRegionsCsv] = useState("");
  const [tagsCsv, setTagsCsv] = useState("");
  const [groups, setGroups] = useState<MonitorGroupItem[]>([]);
  const [groupId, setGroupId] = useState("");

  // External status feed fields
  const [extUrl, setExtUrl] = useState(
    "https://www.githubstatus.com/api/v2/status.json",
  );
  const [extProvider, setExtProvider] = useState("auto");
  const [extComponent, setExtComponent] = useState("");

  useEffect(() => {
    api<MonitorGroupItem[]>("/api/v1/groups").then(setGroups).catch(() => {});
  }, []);

  // Shared HTTP fields
  const [url, setUrl] = useState("https://");
  const [method, setMethod] = useState("GET");
  const [httpBody, setHttpBody] = useState("");
  const [expectedStatuses, setExpectedStatuses] = useState(
    "200,201,204,301,302",
  );
  const [verifyTls, setVerifyTls] = useState(true);
  const [checkTlsDays, setCheckTlsDays] = useState("14");
  const [keyword, setKeyword] = useState("");
  const [keywordInvert, setKeywordInvert] = useState(false);
  const [jsonPath, setJsonPath] = useState("status");
  const [jsonOp, setJsonOp] = useState("eq");
  const [jsonExpected, setJsonExpected] = useState("ok");

  // Multi-step synthetic
  const [steps, setSteps] = useState<SyntheticStepDraft[]>([
    {
      name: "Step 1: health check",
      method: "GET",
      url: "https://api.example.com/health",
      body: "",
      keyword: "",
      extractName: "",
      extractSource: "json",
      extractSelector: "",
    },
  ]);

  // Host/Port/Network/Game/TLS/RDAP/gRPC/DNS/Heartbeat
  const [host, setHost] = useState("");
  const [port, setPort] = useState(443);
  const [useTls, setUseTls] = useState(false);
  const [tcpSend, setTcpSend] = useState("");
  const [tcpExpect, setTcpExpect] = useState("");
  const [udpPayload, setUdpPayload] = useState("ping");
  const [udpExpect, setUdpExpect] = useState("");
  const [icmpCount, setIcmpCount] = useState(3);
  const [grpcEndpoint, setGrpcEndpoint] = useState("https://");
  const [grpcService, setGrpcService] = useState("");
  const [dnsHostname, setDnsHostname] = useState("");
  const [dnsRecordType, setDnsRecordType] = useState("A");
  const [dnsNameserver, setDnsNameserver] = useState("");
  const [dnsExpected, setDnsExpected] = useState("");
  const [hbInterval, setHbInterval] = useState(300);
  const [hbGrace, setHbGrace] = useState(60);
  const [warnDays, setWarnDays] = useState(14);
  const [critDays, setCritDays] = useState(3);
  const [rdapDomain, setRdapDomain] = useState("");
  const [expectedMotd, setExpectedMotd] = useState("");
  const [expectedMap, setExpectedMap] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const selectType = (t: string) => {
    setSelectedType(t);
    if (t === "minecraft_java") setPort(25565);
    else if (t === "minecraft_bedrock") setPort(19132);
    else if (t === "source_a2s") setPort(27015);
    else if (t === "fivem") setPort(30120);
    else if (t === "tls") setPort(443);
    else if (t === "tcp") setPort(443);
    else if (t === "udp") setPort(53);
  };

  const buildConfig = (): Record<string, unknown> => {
    const statuses = expectedStatuses
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => !Number.isNaN(n) && n > 0);
    const baseHttp = {
      url: url.trim(),
      method,
      headers: {},
      body: httpBody.trim() ? httpBody : null,
      expected_status_codes: statuses.length ? statuses : [200],
      follow_redirects: true,
      verify_tls: verifyTls,
      check_tls_expiry_days: checkTlsDays.trim() ? Number(checkTlsDays) : null,
    };

    switch (selectedType) {
      case "http":
        return { type: "http", ...baseHttp };
      case "http_keyword":
        return {
          type: "http_keyword",
          ...baseHttp,
          keyword,
          invert: keywordInvert,
          case_sensitive: false,
          is_regex: false,
        };
      case "http_json": {
        let parsedExpected: unknown = jsonExpected;
        try {
          parsedExpected = JSON.parse(jsonExpected);
        } catch {
          // keep as string
        }
        return {
          type: "http_json",
          ...baseHttp,
          assertions: [
            { path: jsonPath, op: jsonOp, expected: parsedExpected },
          ],
        };
      }
      case "http_synthetic":
        return {
          type: "http_synthetic",
          verify_tls: verifyTls,
          follow_redirects: true,
          steps: steps.map((s) => ({
            name: s.name || "Step",
            method: s.method,
            url: s.url,
            headers: {},
            body: s.body.trim() ? s.body : null,
            expected_status_codes: [200, 201, 204],
            assertions: [],
            keyword: s.keyword.trim() ? s.keyword : null,
            extract:
              s.extractName.trim() && s.extractSelector.trim()
                ? [
                    {
                      name: s.extractName.trim(),
                      source: s.extractSource,
                      selector: s.extractSelector.trim(),
                    },
                  ]
                : [],
          })),
        };
      case "tcp":
        return {
          type: "tcp",
          host: host.trim(),
          port: Number(port),
          use_tls: useTls,
          send: tcpSend.trim() || null,
          expect: tcpExpect.trim() || null,
        };
      case "udp":
        return {
          type: "udp",
          host: host.trim(),
          port: Number(port),
          payload: udpPayload || null,
          expect: udpExpect.trim() || null,
          require_response: true,
        };
      case "icmp":
        return {
          type: "icmp",
          host: host.trim(),
          count: Number(icmpCount),
          max_packet_loss_pct: 20,
        };
      case "grpc":
        return {
          type: "grpc",
          endpoint: grpcEndpoint.trim(),
          service: grpcService.trim(),
          verify_tls: verifyTls,
        };
      case "dns":
        return {
          type: "dns",
          hostname: dnsHostname.trim(),
          record_type: dnsRecordType,
          nameserver: dnsNameserver.trim() || null,
          expected_value: dnsExpected.trim() || null,
        };
      case "heartbeat":
        return {
          type: "heartbeat",
          expected_interval_secs: Number(hbInterval),
          grace_secs: Number(hbGrace),
        };
      case "tls":
        return {
          type: "tls",
          host: host.trim(),
          port: Number(port),
          warn_days: Number(warnDays),
          critical_days: Number(critDays),
        };
      case "rdap":
        return {
          type: "rdap",
          domain: rdapDomain.trim(),
          warn_days: Number(warnDays),
          critical_days: Number(critDays),
        };
      case "minecraft_java":
        return {
          type: "minecraft_java",
          host: host.trim(),
          port: Number(port),
          expected_motd: expectedMotd.trim() || null,
        };
      case "minecraft_bedrock":
        return {
          type: "minecraft_bedrock",
          host: host.trim(),
          port: Number(port),
          expected_motd: expectedMotd.trim() || null,
        };
      case "source_a2s":
        return {
          type: "source_a2s",
          host: host.trim(),
          port: Number(port),
          expected_map: expectedMap.trim() || null,
        };
      case "fivem":
        return {
          type: "fivem",
          host: host.trim(),
          port: Number(port),
          use_https: useTls,
          expected_hostname: expectedMotd.trim() || null,
        };
      case "external_status":
        return {
          type: "external_status",
          url: extUrl.trim(),
          provider: extProvider,
          component_name: extComponent.trim() || null,
        };
      default:
        return { type: "http", ...baseHttp };
    }
  };

  /** Inline validation, keyed by field id, in the order fields appear. */
  const validate = (): Record<string, string> => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs["mon-name"] = "Give the monitor a name.";
    if (HTTP_TYPES.includes(selectedType)) {
      if (!isHttpUrl(url)) errs["http-url"] = "Enter a full URL starting with http:// or https://.";
      if (selectedType === "http_keyword" && !keyword.trim()) {
        errs["http-keyword"] = "Enter the text to look for.";
      }
      if (selectedType === "http_json" && !jsonPath.trim()) {
        errs["json-path"] = "Enter a dot-path such as data.status.";
      }
    }
    if (selectedType === "http_synthetic") {
      steps.forEach((s, i) => {
        if (!s.url.trim()) errs[`step-url-${i}`] = "Enter the URL for this step.";
      });
    }
    if (HOST_PORT_TYPES.includes(selectedType)) {
      if (!host.trim()) errs["net-host"] = "Enter a hostname or IP address.";
      if (!(port >= 1 && port <= 65535)) errs["net-port"] = "Use a port from 1 to 65535.";
    }
    if (selectedType === "icmp") {
      if (!host.trim()) errs["icmp-host"] = "Enter a hostname or IP address.";
      if (!(icmpCount >= 1 && icmpCount <= 10)) errs["icmp-count"] = "Send between 1 and 10 packets.";
    }
    if (selectedType === "grpc" && !isHttpUrl(grpcEndpoint)) {
      errs["grpc-ep"] = "Enter the endpoint as a full URL, for example https://grpc.example.com:443.";
    }
    if (selectedType === "dns" && !dnsHostname.trim()) errs["dns-host"] = "Enter the hostname to resolve.";
    if (selectedType === "rdap" && !rdapDomain.trim()) errs["rdap-domain"] = "Enter a domain name.";
    if (selectedType === "external_status" && !isHttpUrl(extUrl)) {
      errs["ext-url"] = "Enter the feed URL starting with https://.";
    }
    if (selectedType === "heartbeat" && !(hbInterval >= 10)) {
      errs["hb-interval"] = "Use at least 10 seconds.";
    }
    if (!(intervalSecs >= 5)) errs["sched-interval"] = "Use at least 5 seconds.";
    if (!(timeoutMs >= 500)) errs["sched-timeout"] = "Use at least 500 ms.";
    if (!(confirmFailures >= 1)) errs["sched-confirm"] = "Use 1 or more.";
    if (!(quorumMin >= 1)) errs["sched-quorum"] = "Use 1 or more.";
    return errs;
  };

  const a11y = (id: string, hint?: boolean): FieldA11y => ({
    id,
    "aria-invalid": fieldErrors[id] ? true : undefined,
    "aria-describedby": fieldErrors[id] ? `${id}-error` : hint ? `${id}-hint` : undefined,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const errs = validate();
    setFieldErrors(errs);
    const firstInvalid = Object.keys(errs)[0];
    if (firstInvalid) {
      document.getElementById(firstInvalid)?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const assigned_regions = regionsCsv
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const tags = tagsCsv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const created = await api<{ id: string }>("/api/v1/monitors", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          config: buildConfig(),
          interval_secs: Number(intervalSecs),
          timeout_ms: Number(timeoutMs),
          quorum_min_regions: Number(quorumMin),
          confirm_failures: Number(confirmFailures),
          assigned_regions,
          tags,
          group_id: groupId || null,
        }),
      });
      navigate(`/monitors/${created.id}`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create monitor",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const selectedMeta = MONITOR_TYPES.find((t) => t.type === selectedType) ?? MONITOR_TYPES[0];
  const updateStep = (i: number, patch: Partial<SyntheticStepDraft>) =>
    setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        eyebrow={
          <Link to="/monitors" className="pg-link text-[14px]">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Monitors</span>
          </Link>
        }
        title="Add monitor"
        description="Choose what to check, point it at a target and set how often probes run it. Connected probes pick up the new monitor right away."
      />

      <form
        onSubmit={handleSubmit}
        noValidate
        className="pg-panel overflow-hidden"
        onInput={(e) => {
          const id = (e.target as HTMLElement).id;
          if (id && fieldErrors[id]) {
            setFieldErrors(({ [id]: _cleared, ...rest }) => rest);
          }
        }}
      >
        {/* Check type */}
        <fieldset className="px-5 py-6 sm:px-6">
          <legend className="sr-only">Check type</legend>
          <h2 className="pg-section-title" aria-hidden="true">
            Check type
          </h2>
          <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
            17 check types in four families. The fields below change with your choice.
          </p>
          <div className="mt-5 space-y-5">
            {FAMILIES.map(([family, familyLabel]) => (
              <div key={family} role="group" aria-labelledby={`family-${family}`}>
                <h3
                  id={`family-${family}`}
                  className="mb-2 text-[13px] font-medium"
                  style={{ color: "var(--p-muted)" }}
                >
                  {familyLabel}
                </h3>
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-4">
                  {MONITOR_TYPES.filter((t) => t.category === family).map((t) => {
                    const active = selectedType === t.type;
                    return (
                      <label
                        key={t.type}
                        className="relative flex cursor-pointer flex-col rounded-[var(--r-md)] border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--p-action)] sm:p-3.5"
                        style={{
                          borderColor: active ? "var(--p-accent)" : "var(--p-line)",
                          backgroundColor: active ? "var(--p-active)" : "var(--p-bg)",
                        }}
                      >
                        <input
                          type="radio"
                          name="monitor_type"
                          value={t.type}
                          checked={active}
                          onChange={() => selectType(t.type)}
                          className="sr-only"
                          aria-describedby={`type-desc-${t.type}`}
                        />
                        <span className="flex items-start justify-between gap-2">
                          <span
                            className="text-[14px] font-medium leading-snug"
                            style={{ color: active ? "var(--p-accent)" : "var(--p-ink)" }}
                          >
                            {t.label}
                          </span>
                          <span className="pg-chip hidden sm:inline-flex" aria-hidden="true">
                            {t.shortCode}
                          </span>
                        </span>
                        <span
                          id={`type-desc-${t.type}`}
                          className="mt-1.5 hidden text-[13px] leading-[1.45] sm:line-clamp-2"
                          style={{ color: "var(--p-muted)" }}
                        >
                          {t.description}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </fieldset>

        <FormSection
          title="Basics"
          description="How the monitor shows up in lists, filters and alerts."
        >
          <div className={`grid grid-cols-1 gap-4 ${groups.length > 0 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
            <Field id="mon-name" label="Monitor name" error={fieldErrors["mon-name"]}>
              <input
                {...a11y("mon-name")}
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Production API"
                className="pg-input"
              />
            </Field>
            <Field id="mon-tags" label="Tags" hint="Optional, separated by commas.">
              <input
                {...a11y("mon-tags", true)}
                type="text"
                value={tagsCsv}
                onChange={(e) => setTagsCsv(e.target.value)}
                placeholder="prod, eu, game"
                className="pg-input font-mono"
              />
            </Field>
            {groups.length > 0 && (
              <Field id="mon-group" label="Group">
                <select
                  id="mon-group"
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="pg-select"
                >
                  <option value="">Ungrouped</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        </FormSection>

        <FormSection
          title="Target"
          description={
            <>
              <span className="font-medium" style={{ color: "var(--p-ink)" }}>
                {selectedMeta.label}.
              </span>{" "}
              {selectedMeta.description}
            </>
          }
        >
          {/* HTTP / Keyword / JSON */}
          {HTTP_TYPES.includes(selectedType) && (
            <>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <Field id="http-method" label="Method">
                  <select
                    id="http-method"
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                    className="pg-select font-mono"
                  >
                    {["GET", "POST", "PUT", "PATCH", "HEAD", "DELETE"].map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </Field>
                <Field
                  id="http-url"
                  label="URL"
                  error={fieldErrors["http-url"]}
                  className="md:col-span-3"
                >
                  <input
                    {...a11y("http-url")}
                    type="url"
                    required
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://api.company.example/health"
                    className="pg-input font-mono"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <Field
                  id="http-statuses"
                  label="Expected status codes"
                  hint="Comma-separated. Defaults to 200."
                >
                  <input
                    {...a11y("http-statuses", true)}
                    type="text"
                    value={expectedStatuses}
                    onChange={(e) => setExpectedStatuses(e.target.value)}
                    className="pg-input font-mono"
                  />
                </Field>
                <Field
                  id="http-tls-days"
                  label="Certificate warning, days"
                  hint="Optional. Leave blank to skip."
                >
                  <input
                    {...a11y("http-tls-days", true)}
                    type="number"
                    value={checkTlsDays}
                    onChange={(e) => setCheckTlsDays(e.target.value)}
                    className="pg-input font-mono"
                  />
                </Field>
                <CheckboxField
                  checked={verifyTls}
                  onChange={setVerifyTls}
                  label="Verify TLS certificate"
                />
              </div>

              {selectedType === "http_keyword" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <Field
                    id="http-keyword"
                    label="Keyword to match"
                    error={fieldErrors["http-keyword"]}
                    className="md:col-span-2"
                  >
                    <input
                      {...a11y("http-keyword")}
                      type="text"
                      required
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder="healthy"
                      className="pg-input font-mono"
                    />
                  </Field>
                  <CheckboxField
                    checked={keywordInvert}
                    onChange={setKeywordInvert}
                    label="Fail if the keyword is present"
                  />
                </div>
              )}

              {selectedType === "http_json" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <Field id="json-path" label="JSON dot-path" error={fieldErrors["json-path"]}>
                    <input
                      {...a11y("json-path")}
                      type="text"
                      required
                      value={jsonPath}
                      onChange={(e) => setJsonPath(e.target.value)}
                      placeholder="data.status"
                      className="pg-input font-mono"
                    />
                  </Field>
                  <Field id="json-op" label="Comparison">
                    <select
                      id="json-op"
                      value={jsonOp}
                      onChange={(e) => setJsonOp(e.target.value)}
                      className="pg-select"
                    >
                      <option value="eq">Equals (==)</option>
                      <option value="ne">Not equals (!=)</option>
                      <option value="gt">Greater than (&gt;)</option>
                      <option value="lt">Less than (&lt;)</option>
                      <option value="contains">Contains</option>
                      <option value="exists">Exists</option>
                    </select>
                  </Field>
                  <Field
                    id="json-expected"
                    label="Expected value"
                    hint="Parsed as JSON when possible."
                  >
                    <input
                      {...a11y("json-expected", true)}
                      type="text"
                      value={jsonExpected}
                      onChange={(e) => setJsonExpected(e.target.value)}
                      placeholder="ok"
                      className="pg-input font-mono"
                    />
                  </Field>
                </div>
              )}

              {method !== "GET" && method !== "HEAD" && (
                <Field id="http-body" label="Request body">
                  <textarea
                    id="http-body"
                    rows={3}
                    value={httpBody}
                    onChange={(e) => setHttpBody(e.target.value)}
                    placeholder='{"ping": true}'
                    className="pg-textarea font-mono text-[13px]"
                  />
                </Field>
              )}
            </>
          )}

          {/* Multi-step synthetic */}
          {selectedType === "http_synthetic" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                  Steps run in order. Use extracted values in later steps as{" "}
                  <code className="pg-chip">{"{{name}}"}</code>.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      {
                        name: `Step ${prev.length + 1}`,
                        method: "GET",
                        url: "https://",
                        body: "",
                        keyword: "",
                        extractName: "",
                        extractSource: "json",
                        extractSelector: "",
                      },
                    ])
                  }
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add step</span>
                </button>
              </div>

              <ol className="space-y-3">
                {steps.map((step, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: steps have no stable id
                    key={i}
                    className="space-y-3 rounded-[var(--r-md)] border p-4"
                    style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
                  >
                    <div className="flex items-end justify-between gap-2">
                      <Field id={`step-name-${i}`} label={`Step ${i + 1} name`} className="max-w-xs flex-1">
                        <input
                          id={`step-name-${i}`}
                          type="text"
                          value={step.name}
                          onChange={(e) => updateStep(i, { name: e.target.value })}
                          className="pg-input font-medium"
                        />
                      </Field>
                      {steps.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove step ${i + 1}`}
                          title="Remove step"
                          onClick={() => setSteps(steps.filter((_, idx) => idx !== i))}
                          className="pg-icon-btn"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                      <Field id={`step-method-${i}`} label="Method">
                        <select
                          id={`step-method-${i}`}
                          value={step.method}
                          onChange={(e) => updateStep(i, { method: e.target.value })}
                          className="pg-select font-mono"
                        >
                          {["GET", "POST", "PUT", "DELETE"].map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      </Field>
                      <Field
                        id={`step-url-${i}`}
                        label="Request URL"
                        error={fieldErrors[`step-url-${i}`]}
                        className="md:col-span-3"
                      >
                        <input
                          {...a11y(`step-url-${i}`)}
                          type="text"
                          required
                          value={step.url}
                          onChange={(e) => updateStep(i, { url: e.target.value })}
                          placeholder="https://api.example.com/resource?token={{auth_token}}"
                          className="pg-input font-mono"
                        />
                      </Field>
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <Field id={`step-var-${i}`} label="Save value as">
                        <input
                          id={`step-var-${i}`}
                          type="text"
                          value={step.extractName}
                          onChange={(e) => updateStep(i, { extractName: e.target.value })}
                          placeholder="auth_token"
                          className="pg-input font-mono"
                        />
                      </Field>
                      <Field id={`step-src-${i}`} label="Read it from">
                        <select
                          id={`step-src-${i}`}
                          value={step.extractSource}
                          onChange={(e) => updateStep(i, { extractSource: e.target.value })}
                          className="pg-select"
                        >
                          <option value="json">JSON path</option>
                          <option value="header">HTTP header</option>
                          <option value="regex">Regex capture group</option>
                        </select>
                      </Field>
                      <Field id={`step-sel-${i}`} label="Selector">
                        <input
                          id={`step-sel-${i}`}
                          type="text"
                          value={step.extractSelector}
                          onChange={(e) => updateStep(i, { extractSelector: e.target.value })}
                          placeholder="data.access_token"
                          className="pg-input font-mono"
                        />
                      </Field>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}

          {/* Host and port based checks */}
          {HOST_PORT_TYPES.includes(selectedType) && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Field
                id="net-host"
                label="Hostname or IP address"
                error={fieldErrors["net-host"]}
                className="md:col-span-2"
              >
                <input
                  {...a11y("net-host")}
                  type="text"
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="play.example.com"
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="net-port" label="Port" error={fieldErrors["net-port"]}>
                <input
                  {...a11y("net-port")}
                  type="number"
                  required
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>

              {selectedType === "tcp" && (
                <>
                  <Field id="tcp-send" label="Payload to send" hint="Optional.">
                    <input
                      {...a11y("tcp-send", true)}
                      type="text"
                      value={tcpSend}
                      onChange={(e) => setTcpSend(e.target.value)}
                      placeholder="PING\r\n"
                      className="pg-input font-mono"
                    />
                  </Field>
                  <Field id="tcp-expect" label="Expected banner text" hint="Optional substring.">
                    <input
                      {...a11y("tcp-expect", true)}
                      type="text"
                      value={tcpExpect}
                      onChange={(e) => setTcpExpect(e.target.value)}
                      placeholder="PONG"
                      className="pg-input font-mono"
                    />
                  </Field>
                  <CheckboxField checked={useTls} onChange={setUseTls} label="Wrap TCP in TLS" />
                </>
              )}

              {selectedType === "udp" && (
                <>
                  <Field
                    id="udp-payload"
                    label="Payload"
                    hint="UTF-8 text, or hex as hex:deadbeef."
                    className="md:col-span-2"
                  >
                    <input
                      {...a11y("udp-payload", true)}
                      type="text"
                      value={udpPayload}
                      onChange={(e) => setUdpPayload(e.target.value)}
                      placeholder="ping"
                      className="pg-input font-mono"
                    />
                  </Field>
                  <Field id="udp-expect" label="Expected reply" hint="Optional.">
                    <input
                      {...a11y("udp-expect", true)}
                      type="text"
                      value={udpExpect}
                      onChange={(e) => setUdpExpect(e.target.value)}
                      placeholder="pong"
                      className="pg-input font-mono"
                    />
                  </Field>
                </>
              )}

              {selectedType === "tls" && (
                <>
                  <Field id="tls-warn" label="Warn at days left">
                    <input
                      id="tls-warn"
                      type="number"
                      value={warnDays}
                      onChange={(e) => setWarnDays(Number(e.target.value))}
                      className="pg-input font-mono"
                    />
                  </Field>
                  <Field id="tls-crit" label="Critical at days left">
                    <input
                      id="tls-crit"
                      type="number"
                      value={critDays}
                      onChange={(e) => setCritDays(Number(e.target.value))}
                      className="pg-input font-mono"
                    />
                  </Field>
                </>
              )}

              {(selectedType === "minecraft_java" ||
                selectedType === "minecraft_bedrock" ||
                selectedType === "fivem") && (
                <Field
                  id="game-motd"
                  label="Expected MOTD or hostname"
                  hint="Optional substring. The check fails when it is missing."
                  className="md:col-span-3"
                >
                  <input
                    {...a11y("game-motd", true)}
                    type="text"
                    value={expectedMotd}
                    onChange={(e) => setExpectedMotd(e.target.value)}
                    placeholder="Survival SMP"
                    className="pg-input"
                  />
                </Field>
              )}

              {selectedType === "source_a2s" && (
                <Field
                  id="game-map"
                  label="Expected map"
                  hint="Optional substring."
                  className="md:col-span-3"
                >
                  <input
                    {...a11y("game-map", true)}
                    type="text"
                    value={expectedMap}
                    onChange={(e) => setExpectedMap(e.target.value)}
                    placeholder="de_dust2"
                    className="pg-input font-mono"
                  />
                </Field>
              )}
            </div>
          )}

          {selectedType === "icmp" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field id="icmp-host" label="Hostname or IP address" error={fieldErrors["icmp-host"]}>
                <input
                  {...a11y("icmp-host")}
                  type="text"
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="1.1.1.1"
                  className="pg-input font-mono"
                />
              </Field>
              <Field
                id="icmp-count"
                label="Ping packets"
                hint="From 1 to 10 per check."
                error={fieldErrors["icmp-count"]}
              >
                <input
                  {...a11y("icmp-count", true)}
                  type="number"
                  min={1}
                  max={10}
                  value={icmpCount}
                  onChange={(e) => setIcmpCount(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
            </div>
          )}

          {selectedType === "grpc" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field id="grpc-ep" label="gRPC endpoint" error={fieldErrors["grpc-ep"]}>
                <input
                  {...a11y("grpc-ep")}
                  type="url"
                  required
                  value={grpcEndpoint}
                  onChange={(e) => setGrpcEndpoint(e.target.value)}
                  placeholder="https://grpc.company.example:443"
                  className="pg-input font-mono"
                />
              </Field>
              <Field
                id="grpc-svc"
                label="Service name"
                hint="Leave blank to check overall server health."
              >
                <input
                  {...a11y("grpc-svc", true)}
                  type="text"
                  value={grpcService}
                  onChange={(e) => setGrpcService(e.target.value)}
                  placeholder="my.package.Service"
                  className="pg-input font-mono"
                />
              </Field>
            </div>
          )}

          {selectedType === "dns" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <Field
                id="dns-host"
                label="Hostname"
                error={fieldErrors["dns-host"]}
                className="md:col-span-2"
              >
                <input
                  {...a11y("dns-host")}
                  type="text"
                  required
                  value={dnsHostname}
                  onChange={(e) => setDnsHostname(e.target.value)}
                  placeholder="example.com"
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="dns-type" label="Record type">
                <select
                  id="dns-type"
                  value={dnsRecordType}
                  onChange={(e) => setDnsRecordType(e.target.value)}
                  className="pg-select font-mono"
                >
                  {["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </Field>
              <Field id="dns-ns" label="Nameserver" hint="Optional.">
                <input
                  {...a11y("dns-ns", true)}
                  type="text"
                  value={dnsNameserver}
                  onChange={(e) => setDnsNameserver(e.target.value)}
                  placeholder="1.1.1.1"
                  className="pg-input font-mono"
                />
              </Field>
              <Field
                id="dns-expected"
                label="Expected value"
                hint="Optional substring of any returned record."
                className="md:col-span-4"
              >
                <input
                  {...a11y("dns-expected", true)}
                  type="text"
                  value={dnsExpected}
                  onChange={(e) => setDnsExpected(e.target.value)}
                  placeholder="93.184.216.34 or v=spf1"
                  className="pg-input font-mono"
                />
              </Field>
            </div>
          )}

          {selectedType === "heartbeat" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field
                id="hb-interval"
                label="Expected ping every, seconds"
                hint="Your job calls the push URL at least this often."
                error={fieldErrors["hb-interval"]}
              >
                <input
                  {...a11y("hb-interval", true)}
                  type="number"
                  min={10}
                  value={hbInterval}
                  onChange={(e) => setHbInterval(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
              <Field
                id="hb-grace"
                label="Grace period, seconds"
                hint="Extra time before a missed ping counts as down."
              >
                <input
                  {...a11y("hb-grace", true)}
                  type="number"
                  min={0}
                  value={hbGrace}
                  onChange={(e) => setHbGrace(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
              <p className="text-[14px] md:col-span-2" style={{ color: "var(--p-muted)" }}>
                The push URL appears on the monitor page after you create it.
              </p>
            </div>
          )}

          {selectedType === "rdap" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Field id="rdap-domain" label="Domain name" error={fieldErrors["rdap-domain"]}>
                <input
                  {...a11y("rdap-domain")}
                  type="text"
                  required
                  value={rdapDomain}
                  onChange={(e) => setRdapDomain(e.target.value)}
                  placeholder="example.com"
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="rdap-warn" label="Warn at days left">
                <input
                  id="rdap-warn"
                  type="number"
                  value={warnDays}
                  onChange={(e) => setWarnDays(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="rdap-crit" label="Critical at days left">
                <input
                  id="rdap-crit"
                  type="number"
                  value={critDays}
                  onChange={(e) => setCritDays(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
            </div>
          )}

          {selectedType === "external_status" && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <Field
                id="ext-url"
                label="Status feed URL"
                error={fieldErrors["ext-url"]}
                className="md:col-span-2"
              >
                <input
                  {...a11y("ext-url")}
                  type="url"
                  required
                  value={extUrl}
                  onChange={(e) => setExtUrl(e.target.value)}
                  placeholder="https://www.githubstatus.com/api/v2/status.json"
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="ext-provider" label="Feed provider">
                <select
                  id="ext-provider"
                  value={extProvider}
                  onChange={(e) => setExtProvider(e.target.value)}
                  className="pg-select"
                >
                  <option value="auto">Detect automatically</option>
                  <option value="statuspage">Atlassian Statuspage</option>
                  <option value="instatus">Instatus</option>
                  <option value="uptime">Uptime or UptimeKit</option>
                </select>
              </Field>
              <Field id="ext-component" label="Component" hint="Optional. Blank tracks the whole page.">
                <input
                  {...a11y("ext-component", true)}
                  type="text"
                  value={extComponent}
                  onChange={(e) => setExtComponent(e.target.value)}
                  placeholder="API Requests"
                  className="pg-input"
                />
              </Field>
              <p className="text-[13px] md:col-span-4" style={{ color: "var(--p-muted)" }}>
                Works with Statuspage <code className="font-mono">/api/v2/status.json</code> or{" "}
                <code className="font-mono">/api/v2/summary.json</code>, Instatus{" "}
                <code className="font-mono">/summary.json</code> and Uptime{" "}
                <code className="font-mono">/summary.json</code> feeds.
              </p>
            </div>
          )}
        </FormSection>

        <FormSection
          title="Schedule and regions"
          description="How often probes run the check and where."
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field
              id="sched-interval"
              label="Interval, seconds"
              hint="Minimum 5."
              error={fieldErrors["sched-interval"]}
            >
              <input
                {...a11y("sched-interval", true)}
                type="number"
                min={5}
                value={intervalSecs}
                onChange={(e) => setIntervalSecs(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </Field>
            <Field
              id="sched-timeout"
              label="Timeout, ms"
              hint="Minimum 500."
              error={fieldErrors["sched-timeout"]}
            >
              <input
                {...a11y("sched-timeout", true)}
                type="number"
                min={500}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </Field>
            <Field
              id="sched-regions"
              label="Regions"
              hint="Comma-separated. Leave blank to use every region."
              className="sm:col-span-2 lg:col-span-1"
            >
              <input
                {...a11y("sched-regions", true)}
                type="text"
                value={regionsCsv}
                onChange={(e) => setRegionsCsv(e.target.value)}
                placeholder="us-east, eu-west"
                className="pg-input font-mono"
              />
            </Field>
          </div>
        </FormSection>

        <FormSection
          title="Alerting"
          description="When a failure becomes an incident and triggers notifications."
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field
              id="sched-confirm"
              label="Confirm failures"
              hint="Consecutive failed checks before alerting."
              error={fieldErrors["sched-confirm"]}
            >
              <input
                {...a11y("sched-confirm", true)}
                type="number"
                min={1}
                value={confirmFailures}
                onChange={(e) => setConfirmFailures(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </Field>
            <Field
              id="sched-quorum"
              label="Region quorum"
              hint="Regions that must agree the target is down."
              error={fieldErrors["sched-quorum"]}
            >
              <input
                {...a11y("sched-quorum", true)}
                type="number"
                min={1}
                value={quorumMin}
                onChange={(e) => setQuorumMin(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </Field>
          </div>
        </FormSection>

        <div
          className="flex flex-col gap-4 border-t px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6"
          style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
        >
          <div className="min-h-[20px] text-[14px]">
            {error ? (
              <p role="alert" style={{ color: "var(--st-down)" }}>
                {error}
              </p>
            ) : Object.keys(fieldErrors).length > 0 ? (
              <p role="alert" style={{ color: "var(--st-down)" }}>
                Fix the highlighted field{Object.keys(fieldErrors).length === 1 ? "" : "s"} to
                continue.
              </p>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Link to="/monitors" className="pg-btn pg-btn--secondary">
              Cancel
            </Link>
            <button type="submit" disabled={submitting} className="pg-btn pg-btn--primary">
              <span>{submitting ? "Creating..." : "Create monitor"}</span>
              {!submitting && <ArrowGlyph />}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className="grid grid-cols-1 gap-5 border-t px-5 py-6 sm:px-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8"
      style={{ borderColor: "var(--p-line)" }}
    >
      <div>
        <h2 className="pg-section-title">{title}</h2>
        <p className="mt-1 text-[14px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
          {description}
        </p>
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

/** Label above the control, then either the inline error or the helper text. */
function Field({
  id,
  label,
  hint,
  error,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`[&_[aria-invalid=true]]:border-[var(--st-down)] ${className ?? ""}`}>
      <label htmlFor={id} className="pg-label">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-[13px]" style={{ color: "var(--st-down)" }}>
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function CheckboxField({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 self-start text-[14px] md:mt-[25px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-[var(--p-accent)]"
      />
      <span>{label}</span>
    </label>
  );
}
