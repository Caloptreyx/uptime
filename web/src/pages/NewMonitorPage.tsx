import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { type MonitorGroupItem, api } from "../lib/api";
import { MONITOR_TYPES } from "../lib/monitor-types";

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
      name: "Step 1 — Health / Auth",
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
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

  const categories = [
    "Web & Synthetic",
    "Network & Protocol",
    "Game Servers",
    "Security & Push",
  ] as const;

  return (
    <div className="pg-enter space-y-6">
      <div className="flex items-start gap-3">
        <Link
          to="/monitors"
          aria-label="Back to monitors"
          className="pg-btn pg-btn--secondary h-11 w-11 p-0"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
            Add monitor
          </h1>
          <p
            className="mt-1.5 text-[15px]"
            style={{ color: "var(--p-muted)" }}
          >
            Select one of 17 native check protocols. Assignments push to
            connected probes over WebSocket immediately.
          </p>
        </div>
      </div>

      {/* Monitor Type Picker */}
      <section aria-label="Protocol selector" className="pg-panel space-y-5 p-6">
        {categories.map((cat) => (
          <div key={cat}>
            <h2
              className="mb-2.5 text-[13px] font-medium"
              style={{ color: "var(--p-muted)" }}
            >
              {cat}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {MONITOR_TYPES.filter((m) => m.category === cat).map((m) => {
                const active = selectedType === m.type;
                return (
                  <button
                    key={m.type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectType(m.type)}
                    className="rounded-[6px] border p-3.5 text-left transition"
                    style={{
                      borderColor: active
                        ? "var(--p-accent)"
                        : "var(--p-line)",
                      backgroundColor: active
                        ? "var(--p-active)"
                        : "var(--p-bg)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[14px] font-medium"
                        style={{
                          color: active ? "var(--p-accent)" : "var(--p-ink)",
                        }}
                      >
                        {m.label}
                      </span>
                      <span className="pg-chip">{m.shortCode}</span>
                    </div>
                    <p
                      className="mt-1.5 line-clamp-2 text-[13px] leading-[1.45]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      {m.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </section>

      <form onSubmit={handleSubmit} className="pg-panel space-y-6 p-6">
        <div
          className={`grid grid-cols-1 gap-4 ${
            groups.length > 0 ? "md:grid-cols-3" : "md:grid-cols-2"
          }`}
        >
          <div>
            <label htmlFor="mon-name" className="pg-label">
              Monitor name
            </label>
            <input
              id="mon-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Production API, Survival SMP, or Nightly Backup"
              className="pg-input"
            />
          </div>

          <div>
            <label htmlFor="mon-tags" className="pg-label">
              Tags (comma-separated)
            </label>
            <input
              id="mon-tags"
              type="text"
              value={tagsCsv}
              onChange={(e) => setTagsCsv(e.target.value)}
              placeholder="prod, eu, game"
              className="pg-input font-mono"
            />
          </div>

          {groups.length > 0 && (
            <div>
              <label htmlFor="mon-group" className="pg-label">
                Monitor group
              </label>
              <select
                id="mon-group"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="pg-input"
              >
                <option value="">Ungrouped</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* HTTP / Keyword / JSON */}
        {(selectedType === "http" ||
          selectedType === "http_keyword" ||
          selectedType === "http_json") && (
          <div
            className="space-y-4 border-t pt-5"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <div>
                <label htmlFor="http-method" className="pg-label">
                  HTTP method
                </label>
                <select
                  id="http-method"
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  className="pg-select font-mono"
                >
                  {["GET", "POST", "PUT", "PATCH", "HEAD", "DELETE"].map(
                    (m) => (
                      <option key={m}>{m}</option>
                    ),
                  )}
                </select>
              </div>
              <div className="md:col-span-3">
                <label htmlFor="http-url" className="pg-label">
                  Target URL
                </label>
                <input
                  id="http-url"
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://api.company.example/health"
                  className="pg-input font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label htmlFor="http-statuses" className="pg-label">
                  Expected status codes
                </label>
                <input
                  id="http-statuses"
                  type="text"
                  value={expectedStatuses}
                  onChange={(e) => setExpectedStatuses(e.target.value)}
                  className="pg-input font-mono"
                />
              </div>
              <div>
                <label htmlFor="http-tls-days" className="pg-label">
                  TLS expiry warn days (optional)
                </label>
                <input
                  id="http-tls-days"
                  type="number"
                  value={checkTlsDays}
                  onChange={(e) => setCheckTlsDays(e.target.value)}
                  className="pg-input font-mono"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={verifyTls}
                    onChange={(e) => setVerifyTls(e.target.checked)}
                  />
                  <span>Verify TLS certificate</span>
                </label>
              </div>
            </div>

            {selectedType === "http_keyword" && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="md:col-span-2">
                  <label htmlFor="http-keyword" className="pg-label">
                    Keyword to match
                  </label>
                  <input
                    id="http-keyword"
                    type="text"
                    required
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="healthy"
                    className="pg-input font-mono"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[14px]">
                    <input
                      type="checkbox"
                      checked={keywordInvert}
                      onChange={(e) => setKeywordInvert(e.target.checked)}
                    />
                    <span>Fail if keyword is present</span>
                  </label>
                </div>
              </div>
            )}

            {selectedType === "http_json" && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label htmlFor="json-path" className="pg-label">
                    JSON dot-path
                  </label>
                  <input
                    id="json-path"
                    type="text"
                    required
                    value={jsonPath}
                    onChange={(e) => setJsonPath(e.target.value)}
                    placeholder="data.status"
                    className="pg-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="json-op" className="pg-label">
                    Comparison operator
                  </label>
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
                </div>
                <div>
                  <label htmlFor="json-expected" className="pg-label">
                    Expected value
                  </label>
                  <input
                    id="json-expected"
                    type="text"
                    value={jsonExpected}
                    onChange={(e) => setJsonExpected(e.target.value)}
                    placeholder="ok"
                    className="pg-input font-mono"
                  />
                </div>
              </div>
            )}

            {method !== "GET" && method !== "HEAD" && (
              <div>
                <label htmlFor="http-body" className="pg-label">
                  Request body
                </label>
                <textarea
                  id="http-body"
                  rows={3}
                  value={httpBody}
                  onChange={(e) => setHttpBody(e.target.value)}
                  placeholder='{"ping": true}'
                  className="pg-textarea font-mono text-[13px]"
                />
              </div>
            )}
          </div>
        )}

        {/* Multi-Step Synthetic */}
        {selectedType === "http_synthetic" && (
          <div
            className="space-y-4 border-t pt-5"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] font-medium">
                Synthetic workflow steps (reference extracted variables as{" "}
                <code className="pg-chip">{"{{var}}"}</code>)
              </span>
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

            {steps.map((step, i) => (
              <div
                key={i}
                className="space-y-3 rounded-[6px] border p-4"
                style={{
                  borderColor: "var(--p-line)",
                  backgroundColor: "var(--p-bg)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex-1 max-w-xs">
                    <label htmlFor={`step-name-${i}`} className="sr-only">
                      Step {i + 1} name
                    </label>
                    <input
                      id={`step-name-${i}`}
                      type="text"
                      value={step.name}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].name = e.target.value;
                        setSteps(copy);
                      }}
                      className="pg-input min-h-[38px] text-[14px] font-medium"
                    />
                  </div>
                  {steps.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() =>
                        setSteps(steps.filter((_, idx) => idx !== i))
                      }
                      className="pg-icon-btn"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <div>
                    <label htmlFor={`step-method-${i}`} className="pg-label">
                      Method
                    </label>
                    <select
                      id={`step-method-${i}`}
                      value={step.method}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].method = e.target.value;
                        setSteps(copy);
                      }}
                      className="pg-select font-mono"
                    >
                      {["GET", "POST", "PUT", "DELETE"].map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor={`step-url-${i}`} className="pg-label">
                      Request URL
                    </label>
                    <input
                      id={`step-url-${i}`}
                      type="text"
                      required
                      value={step.url}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].url = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="https://api.example.com/resource?token={{auth_token}}"
                      className="pg-input font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <label htmlFor={`step-var-${i}`} className="pg-label">
                      Extract variable name
                    </label>
                    <input
                      id={`step-var-${i}`}
                      type="text"
                      value={step.extractName}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractName = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="auth_token"
                      className="pg-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor={`step-src-${i}`} className="pg-label">
                      Extract source
                    </label>
                    <select
                      id={`step-src-${i}`}
                      value={step.extractSource}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractSource = e.target.value;
                        setSteps(copy);
                      }}
                      className="pg-select"
                    >
                      <option value="json">JSON path</option>
                      <option value="header">HTTP header</option>
                      <option value="regex">Regex capture group</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`step-sel-${i}`} className="pg-label">
                      Selector
                    </label>
                    <input
                      id={`step-sel-${i}`}
                      type="text"
                      value={step.extractSelector}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractSelector = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="data.access_token"
                      className="pg-input font-mono"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Host / Port / Network / Game / TLS */}
        {(selectedType === "tcp" ||
          selectedType === "udp" ||
          selectedType === "tls" ||
          selectedType === "minecraft_java" ||
          selectedType === "minecraft_bedrock" ||
          selectedType === "source_a2s" ||
          selectedType === "fivem") && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-3"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="md:col-span-2">
              <label htmlFor="net-host" className="pg-label">
                Hostname or IP address
              </label>
              <input
                id="net-host"
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="play.example.com"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="net-port" className="pg-label">
                Port
              </label>
              <input
                id="net-port"
                type="number"
                required
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>

            {selectedType === "tcp" && (
              <>
                <div>
                  <label htmlFor="tcp-send" className="pg-label">
                    Payload to send (optional)
                  </label>
                  <input
                    id="tcp-send"
                    type="text"
                    value={tcpSend}
                    onChange={(e) => setTcpSend(e.target.value)}
                    placeholder="PING\r\n"
                    className="pg-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="tcp-expect" className="pg-label">
                    Expected banner substring (optional)
                  </label>
                  <input
                    id="tcp-expect"
                    type="text"
                    value={tcpExpect}
                    onChange={(e) => setTcpExpect(e.target.value)}
                    placeholder="PONG"
                    className="pg-input font-mono"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-[14px]">
                    <input
                      type="checkbox"
                      checked={useTls}
                      onChange={(e) => setUseTls(e.target.checked)}
                    />
                    <span>Wrap TCP in TLS</span>
                  </label>
                </div>
              </>
            )}

            {selectedType === "udp" && (
              <>
                <div className="md:col-span-2">
                  <label htmlFor="udp-payload" className="pg-label">
                    Payload (UTF-8 or hex:deadbeef)
                  </label>
                  <input
                    id="udp-payload"
                    type="text"
                    value={udpPayload}
                    onChange={(e) => setUdpPayload(e.target.value)}
                    placeholder="ping"
                    className="pg-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="udp-expect" className="pg-label">
                    Expected reply (optional)
                  </label>
                  <input
                    id="udp-expect"
                    type="text"
                    value={udpExpect}
                    onChange={(e) => setUdpExpect(e.target.value)}
                    placeholder="pong"
                    className="pg-input font-mono"
                  />
                </div>
              </>
            )}

            {selectedType === "tls" && (
              <>
                <div>
                  <label htmlFor="tls-warn" className="pg-label">
                    Warn days remaining
                  </label>
                  <input
                    id="tls-warn"
                    type="number"
                    value={warnDays}
                    onChange={(e) => setWarnDays(Number(e.target.value))}
                    className="pg-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="tls-crit" className="pg-label">
                    Critical days remaining
                  </label>
                  <input
                    id="tls-crit"
                    type="number"
                    value={critDays}
                    onChange={(e) => setCritDays(Number(e.target.value))}
                    className="pg-input font-mono"
                  />
                </div>
              </>
            )}

            {(selectedType === "minecraft_java" ||
              selectedType === "minecraft_bedrock" ||
              selectedType === "fivem") && (
              <div className="md:col-span-3">
                <label htmlFor="game-motd" className="pg-label">
                  Expected MOTD or hostname substring (optional)
                </label>
                <input
                  id="game-motd"
                  type="text"
                  value={expectedMotd}
                  onChange={(e) => setExpectedMotd(e.target.value)}
                  placeholder="Optional match text"
                  className="pg-input"
                />
              </div>
            )}

            {selectedType === "source_a2s" && (
              <div className="md:col-span-3">
                <label htmlFor="game-map" className="pg-label">
                  Expected map substring (optional)
                </label>
                <input
                  id="game-map"
                  type="text"
                  value={expectedMap}
                  onChange={(e) => setExpectedMap(e.target.value)}
                  placeholder="de_dust2 or Procedural Map"
                  className="pg-input font-mono"
                />
              </div>
            )}
          </div>
        )}

        {selectedType === "icmp" && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-2"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <label htmlFor="icmp-host" className="pg-label">
                Target host or IP
              </label>
              <input
                id="icmp-host"
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="1.1.1.1"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="icmp-count" className="pg-label">
                Ping packets (1–10)
              </label>
              <input
                id="icmp-count"
                type="number"
                min={1}
                max={10}
                value={icmpCount}
                onChange={(e) => setIcmpCount(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>
          </div>
        )}

        {selectedType === "grpc" && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-2"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <label htmlFor="grpc-ep" className="pg-label">
                gRPC endpoint
              </label>
              <input
                id="grpc-ep"
                type="url"
                required
                value={grpcEndpoint}
                onChange={(e) => setGrpcEndpoint(e.target.value)}
                placeholder="https://grpc.company.example:443"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="grpc-svc" className="pg-label">
                Service name (blank for overall health)
              </label>
              <input
                id="grpc-svc"
                type="text"
                value={grpcService}
                onChange={(e) => setGrpcService(e.target.value)}
                placeholder="my.package.Service"
                className="pg-input font-mono"
              />
            </div>
          </div>
        )}

        {selectedType === "dns" && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-4"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="md:col-span-2">
              <label htmlFor="dns-host" className="pg-label">
                Hostname
              </label>
              <input
                id="dns-host"
                type="text"
                required
                value={dnsHostname}
                onChange={(e) => setDnsHostname(e.target.value)}
                placeholder="example.com"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="dns-type" className="pg-label">
                Record type
              </label>
              <select
                id="dns-type"
                value={dnsRecordType}
                onChange={(e) => setDnsRecordType(e.target.value)}
                className="pg-select font-mono"
              >
                {["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"].map(
                  (r) => (
                    <option key={r}>{r}</option>
                  ),
                )}
              </select>
            </div>
            <div>
              <label htmlFor="dns-ns" className="pg-label">
                Nameserver (optional)
              </label>
              <input
                id="dns-ns"
                type="text"
                value={dnsNameserver}
                onChange={(e) => setDnsNameserver(e.target.value)}
                placeholder="1.1.1.1"
                className="pg-input font-mono"
              />
            </div>
            <div className="md:col-span-4">
              <label htmlFor="dns-expected" className="pg-label">
                Expected value substring (optional)
              </label>
              <input
                id="dns-expected"
                type="text"
                value={dnsExpected}
                onChange={(e) => setDnsExpected(e.target.value)}
                placeholder="93.184.216.34 or v=spf1"
                className="pg-input font-mono"
              />
            </div>
          </div>
        )}

        {selectedType === "heartbeat" && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-2"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <label htmlFor="hb-interval" className="pg-label">
                Expected interval (seconds)
              </label>
              <input
                id="hb-interval"
                type="number"
                min={10}
                value={hbInterval}
                onChange={(e) => setHbInterval(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="hb-grace" className="pg-label">
                Grace period (seconds)
              </label>
              <input
                id="hb-grace"
                type="number"
                min={0}
                value={hbGrace}
                onChange={(e) => setHbGrace(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>
          </div>
        )}

        {selectedType === "rdap" && (
          <div
            className="grid grid-cols-1 gap-4 border-t pt-5 md:grid-cols-3"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div>
              <label htmlFor="rdap-domain" className="pg-label">
                Domain name
              </label>
              <input
                id="rdap-domain"
                type="text"
                required
                value={rdapDomain}
                onChange={(e) => setRdapDomain(e.target.value)}
                placeholder="example.com"
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="rdap-warn" className="pg-label">
                Warn days remaining
              </label>
              <input
                id="rdap-warn"
                type="number"
                value={warnDays}
                onChange={(e) => setWarnDays(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>
            <div>
              <label htmlFor="rdap-crit" className="pg-label">
                Critical days remaining
              </label>
              <input
                id="rdap-crit"
                type="number"
                value={critDays}
                onChange={(e) => setCritDays(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </div>
          </div>
        )}

        {selectedType === "external_status" && (
          <div
            className="space-y-4 border-t pt-5"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <div className="md:col-span-2">
                <label htmlFor="ext-url" className="pg-label">
                  Status feed URL
                </label>
                <input
                  id="ext-url"
                  type="url"
                  required
                  value={extUrl}
                  onChange={(e) => setExtUrl(e.target.value)}
                  placeholder="https://www.githubstatus.com/api/v2/status.json"
                  className="pg-input font-mono"
                />
              </div>
              <div>
                <label htmlFor="ext-provider" className="pg-label">
                  Feed provider
                </label>
                <select
                  id="ext-provider"
                  value={extProvider}
                  onChange={(e) => setExtProvider(e.target.value)}
                  className="pg-input"
                >
                  <option value="auto">Auto-detect</option>
                  <option value="statuspage">Atlassian Statuspage</option>
                  <option value="instatus">Instatus</option>
                  <option value="pulsegrid">PulseGrid / UptimeKit</option>
                </select>
              </div>
              <div>
                <label htmlFor="ext-component" className="pg-label">
                  Component filter (optional)
                </label>
                <input
                  id="ext-component"
                  type="text"
                  value={extComponent}
                  onChange={(e) => setExtComponent(e.target.value)}
                  placeholder="API Requests"
                  className="pg-input"
                />
              </div>
            </div>
            <p className="text-[13px]" style={{ color: "var(--p-muted)" }}>
              Supports Statuspage JSON (<code>/api/v2/status.json</code> or{" "}
              <code>/api/v2/summary.json</code>), Instatus{" "}
              <code>/summary.json</code>, and PulseGrid{" "}
              <code>/summary.json</code> feeds. Leave component filter blank to
              track overall page status.
            </p>
          </div>
        )}

        {/* Scheduling & Quorum */}
        <div
          className="grid grid-cols-1 gap-4 border-t pt-5 sm:grid-cols-2 lg:grid-cols-5"
          style={{ borderColor: "var(--p-line)" }}
        >
          <div>
            <label htmlFor="sched-interval" className="pg-label">
              Interval (sec)
            </label>
            <input
              id="sched-interval"
              type="number"
              min={5}
              value={intervalSecs}
              onChange={(e) => setIntervalSecs(Number(e.target.value))}
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sched-timeout" className="pg-label">
              Timeout (ms)
            </label>
            <input
              id="sched-timeout"
              type="number"
              min={500}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sched-quorum" className="pg-label">
              Region quorum
            </label>
            <input
              id="sched-quorum"
              type="number"
              min={1}
              value={quorumMin}
              onChange={(e) => setQuorumMin(Number(e.target.value))}
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sched-confirm" className="pg-label">
              Confirm failures
            </label>
            <input
              id="sched-confirm"
              type="number"
              min={1}
              value={confirmFailures}
              onChange={(e) => setConfirmFailures(Number(e.target.value))}
              className="pg-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="sched-regions" className="pg-label">
              Regions (blank = all)
            </label>
            <input
              id="sched-regions"
              type="text"
              value={regionsCsv}
              onChange={(e) => setRegionsCsv(e.target.value)}
              placeholder="us-east, eu-west"
              className="pg-input font-mono"
            />
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[4px] border px-4 py-3 text-[14px]"
            style={{
              borderColor: "var(--st-down-line)",
              backgroundColor: "var(--st-down-bg)",
              color: "var(--st-down)",
            }}
          >
            {error}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <Link to="/monitors" className="pg-btn pg-btn--secondary">
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting}
            className="pg-btn pg-btn--primary"
          >
            <span>{submitting ? "Creating..." : "Create monitor"}</span>
            {!submitting && <ArrowGlyph />}
          </button>
        </div>
      </form>
    </div>
  );
}
