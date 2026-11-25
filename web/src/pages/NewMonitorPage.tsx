import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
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

  // Shared HTTP fields
  const [url, setUrl] = useState("https://");
  const [method, setMethod] = useState("GET");
  const [httpBody, setHttpBody] = useState("");
  const [expectedStatuses, setExpectedStatuses] = useState("200,201,204,301,302");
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
        }),
      });
      navigate(`/monitors/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create monitor");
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
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          to="/monitors"
          className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-400 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-white">Create Monitor</h1>
          <p className="text-sm text-slate-400">
            Choose from 16 native check protocols — immediately pushed to probes over WebSocket.
          </p>
        </div>
      </div>

      {/* Monitor Type Picker */}
      <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
        {categories.map((cat) => (
          <div key={cat}>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              {cat}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {MONITOR_TYPES.filter((m) => m.category === cat).map((m) => (
                <button
                  key={m.type}
                  type="button"
                  onClick={() => selectType(m.type)}
                  className={`rounded-xl border p-3 text-left transition ${
                    selectedType === m.type
                      ? "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/30"
                      : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                  }`}
                >
                  <div className="text-sm font-semibold text-white">{m.label}</div>
                  <div className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                    {m.description}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Monitor Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Production API / Survival SMP / Nightly Backup"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Tags (comma-separated)
              </label>
              <input
                type="text"
                value={tagsCsv}
                onChange={(e) => setTagsCsv(e.target.value)}
                placeholder="prod, eu, game"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Type-specific inputs */}
          {(selectedType === "http" ||
            selectedType === "http_keyword" ||
            selectedType === "http_json") && (
            <div className="space-y-4 border-t border-slate-800 pt-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Method
                  </label>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    {["GET", "POST", "PUT", "PATCH", "HEAD", "DELETE"].map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    URL
                  </label>
                  <input
                    type="url"
                    required
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://example.com/health"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Expected Status Codes
                  </label>
                  <input
                    type="text"
                    value={expectedStatuses}
                    onChange={(e) => setExpectedStatuses(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    TLS Expiry Warn Days (optional)
                  </label>
                  <input
                    type="number"
                    value={checkTlsDays}
                    onChange={(e) => setCheckTlsDays(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={verifyTls}
                      onChange={(e) => setVerifyTls(e.target.checked)}
                    />
                    Verify TLS certificate
                  </label>
                </div>
              </div>

              {selectedType === "http_keyword" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Keyword to match
                    </label>
                    <input
                      type="text"
                      required
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder="healthy"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={keywordInvert}
                        onChange={(e) => setKeywordInvert(e.target.checked)}
                      />
                      Fail if keyword IS found (invert)
                    </label>
                  </div>
                </div>
              )}

              {selectedType === "http_json" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      JSON Path (dot notation)
                    </label>
                    <input
                      type="text"
                      required
                      value={jsonPath}
                      onChange={(e) => setJsonPath(e.target.value)}
                      placeholder="data.status"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Operator
                    </label>
                    <select
                      value={jsonOp}
                      onChange={(e) => setJsonOp(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="eq">Equals (==)</option>
                      <option value="ne">Not Equals (!=)</option>
                      <option value="gt">Greater Than (&gt;)</option>
                      <option value="lt">Less Than (&lt;)</option>
                      <option value="contains">Contains</option>
                      <option value="exists">Exists</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Expected Value
                    </label>
                    <input
                      type="text"
                      value={jsonExpected}
                      onChange={(e) => setJsonExpected(e.target.value)}
                      placeholder="ok"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              )}

              {method !== "GET" && method !== "HEAD" && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Request Body
                  </label>
                  <textarea
                    rows={3}
                    value={httpBody}
                    onChange={(e) => setHttpBody(e.target.value)}
                    placeholder='{"ping": true}'
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
              )}
            </div>
          )}

          {selectedType === "http_synthetic" && (
            <div className="space-y-4 border-t border-slate-800 pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-300">
                  Synthetic Workflow Steps (use {"{{var}}"} in later steps)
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
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-emerald-300 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Step
                </button>
              </div>

              {steps.map((step, i) => (
                <div
                  key={i}
                  className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                >
                  <div className="flex items-center justify-between">
                    <input
                      type="text"
                      value={step.name}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].name = e.target.value;
                        setSteps(copy);
                      }}
                      className="rounded border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white"
                    />
                    {steps.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSteps(steps.filter((_, idx) => idx !== i))}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                    <select
                      value={step.method}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].method = e.target.value;
                        setSteps(copy);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                    >
                      {["GET", "POST", "PUT", "DELETE"].map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      required
                      value={step.url}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].url = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="https://api.example.com/resource?token={{auth_token}}"
                      className="md:col-span-3 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <input
                      type="text"
                      value={step.extractName}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractName = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="Extract var name (e.g. token)"
                      className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                    />
                    <select
                      value={step.extractSource}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractSource = e.target.value;
                        setSteps(copy);
                      }}
                      className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="json">From JSON path</option>
                      <option value="header">From HTTP header</option>
                      <option value="regex">From Regex group</option>
                    </select>
                    <input
                      type="text"
                      value={step.extractSelector}
                      onChange={(e) => {
                        const copy = [...steps];
                        copy[i].extractSelector = e.target.value;
                        setSteps(copy);
                      }}
                      placeholder="Selector (e.g. data.access_token)"
                      className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {(selectedType === "tcp" ||
            selectedType === "udp" ||
            selectedType === "tls" ||
            selectedType === "minecraft_java" ||
            selectedType === "minecraft_bedrock" ||
            selectedType === "source_a2s" ||
            selectedType === "fivem") && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-3">
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Hostname / IP
                </label>
                <input
                  type="text"
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="play.example.com"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Port
                </label>
                <input
                  type="number"
                  required
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              {selectedType === "tcp" && (
                <>
                  <input
                    type="text"
                    value={tcpSend}
                    onChange={(e) => setTcpSend(e.target.value)}
                    placeholder="Optional payload to send"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <input
                    type="text"
                    value={tcpExpect}
                    onChange={(e) => setTcpExpect(e.target.value)}
                    placeholder="Optional banner substring to expect"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={useTls}
                      onChange={(e) => setUseTls(e.target.checked)}
                    />
                    Wrap TCP in TLS
                  </label>
                </>
              )}

              {selectedType === "udp" && (
                <>
                  <input
                    type="text"
                    value={udpPayload}
                    onChange={(e) => setUdpPayload(e.target.value)}
                    placeholder="Payload (UTF-8 or hex:deadbeef)"
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <input
                    type="text"
                    value={udpExpect}
                    onChange={(e) => setUdpExpect(e.target.value)}
                    placeholder="Expected reply (optional)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </>
              )}

              {selectedType === "tls" && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Warn Days Remaining
                    </label>
                    <input
                      type="number"
                      value={warnDays}
                      onChange={(e) => setWarnDays(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Critical Days Remaining
                    </label>
                    <input
                      type="number"
                      value={critDays}
                      onChange={(e) => setCritDays(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </>
              )}

              {(selectedType === "minecraft_java" ||
                selectedType === "minecraft_bedrock" ||
                selectedType === "fivem") && (
                <div className="md:col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Expected MOTD / Hostname substring (optional)
                  </label>
                  <input
                    type="text"
                    value={expectedMotd}
                    onChange={(e) => setExpectedMotd(e.target.value)}
                    placeholder="Optional assertion"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              )}

              {selectedType === "source_a2s" && (
                <div className="md:col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Expected Map substring (optional)
                  </label>
                  <input
                    type="text"
                    value={expectedMap}
                    onChange={(e) => setExpectedMap(e.target.value)}
                    placeholder="de_dust2 / Procedural Map"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              )}
            </div>
          )}

          {selectedType === "icmp" && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Target Host / IP
                </label>
                <input
                  type="text"
                  required
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="1.1.1.1"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Ping Count (1–10)
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={icmpCount}
                  onChange={(e) => setIcmpCount(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          {selectedType === "grpc" && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  gRPC Endpoint
                </label>
                <input
                  type="url"
                  required
                  value={grpcEndpoint}
                  onChange={(e) => setGrpcEndpoint(e.target.value)}
                  placeholder="https://grpc.example.com:443"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Service Name (empty = overall health)
                </label>
                <input
                  type="text"
                  value={grpcService}
                  onChange={(e) => setGrpcService(e.target.value)}
                  placeholder="my.package.Service"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          {selectedType === "dns" && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-4">
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Hostname
                </label>
                <input
                  type="text"
                  required
                  value={dnsHostname}
                  onChange={(e) => setDnsHostname(e.target.value)}
                  placeholder="example.com"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Record Type
                </label>
                <select
                  value={dnsRecordType}
                  onChange={(e) => setDnsRecordType(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  {["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Nameserver (optional)
                </label>
                <input
                  type="text"
                  value={dnsNameserver}
                  onChange={(e) => setDnsNameserver(e.target.value)}
                  placeholder="1.1.1.1"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="md:col-span-4">
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Expected Value substring (optional)
                </label>
                <input
                  type="text"
                  value={dnsExpected}
                  onChange={(e) => setDnsExpected(e.target.value)}
                  placeholder="e.g. 93.184.216.34 or v=spf1"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          {selectedType === "heartbeat" && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Expected Interval (seconds)
                </label>
                <input
                  type="number"
                  min={10}
                  value={hbInterval}
                  onChange={(e) => setHbInterval(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Grace Period (seconds)
                </label>
                <input
                  type="number"
                  min={0}
                  value={hbGrace}
                  onChange={(e) => setHbGrace(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          {selectedType === "rdap" && (
            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Domain Name
                </label>
                <input
                  type="text"
                  required
                  value={rdapDomain}
                  onChange={(e) => setRdapDomain(e.target.value)}
                  placeholder="example.com"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Warn Days Remaining
                </label>
                <input
                  type="number"
                  value={warnDays}
                  onChange={(e) => setWarnDays(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Critical Days Remaining
                </label>
                <input
                  type="number"
                  value={critDays}
                  onChange={(e) => setCritDays(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
          )}

          {/* Scheduling & Quorum */}
          <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Interval (sec)
              </label>
              <input
                type="number"
                min={5}
                value={intervalSecs}
                onChange={(e) => setIntervalSecs(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Timeout (ms)
              </label>
              <input
                type="number"
                min={500}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Region Quorum
              </label>
              <input
                type="number"
                min={1}
                value={quorumMin}
                onChange={(e) => setQuorumMin(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Confirm Failures
              </label>
              <input
                type="number"
                min={1}
                value={confirmFailures}
                onChange={(e) => setConfirmFailures(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Regions (blank = all)
              </label>
              <input
                type="text"
                value={regionsCsv}
                onChange={(e) => setRegionsCsv(e.target.value)}
                placeholder="us-east, eu-west"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <Link
              to="/monitors"
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting ? "Creating..." : "Create Monitor"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
