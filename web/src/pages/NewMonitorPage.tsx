import { ArrowLeft, Plus, RotateCw, SearchX, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph, StatusText } from "../components/StatusBadge";
import {
  type ChannelItem,
  type MonitorDetail,
  type MonitorGroupItem,
  type WorkerItem,
  api,
} from "../lib/api";
import { MONITOR_TYPES } from "../lib/monitor-types";
import "../styles/monitor.css";

type Family = (typeof MONITOR_TYPES)[number]["category"];

const FAMILIES: ReadonlyArray<readonly [Family, string]> = [
  ["Web & Synthetic", "Web and synthetic"],
  ["Network & Protocol", "Network"],
  ["Game Servers", "Game servers"],
  ["Security & Push", "Security and push"],
];

/** Channel kind names and logos (`public/icons`), as on the integrations page. */
const CHANNEL_KINDS: Record<string, [string, string?]> = {
  slack: ["Slack", "/icons/slack.svg"],
  discord: ["Discord", "/icons/discord.svg"],
  telegram: ["Telegram", "/icons/telegram.svg"],
  google_chat: ["Google Chat", "/icons/google-chat.svg"],
  ntfy: ["ntfy", "/icons/ntfy.svg"],
  smtp: ["Email"],
  webhook: ["Webhook"],
  apprise: ["Apprise"],
};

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
/** IPv4 or IPv6 address, optionally with a port (`1.1.1.1:53`, `[2606:4700::1111]:53`). */
const isNameserver = (v: string) =>
  /^(\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?|[0-9a-f:]*:[0-9a-f:.]*|\[[0-9a-f:.]+\]:\d{1,5})$/i.test(
    v.trim(),
  );
const REGION_RE = /^[a-z0-9._-]+$/;

type FieldA11y = {
  id: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
};

type Json = Record<string, unknown>;

interface SyntheticStepDraft {
  name: string;
  method: string;
  url: string;
  body: string;
  keyword: string;
  extractName: string;
  extractSource: string;
  extractSelector: string;
  /** The saved step when editing, so fields this form does not show (headers, assertions,
   * expected status codes, extra extractions) survive a save. */
  saved?: Json;
}

const newStep = (n: number, url = "https://"): SyntheticStepDraft => ({
  name: `Step ${n}`,
  method: "GET",
  url,
  body: "",
  keyword: "",
  extractName: "",
  extractSource: "json",
  extractSelector: "",
});

/** Settings this form does not expose, applied only to new monitors. */
const CREATE_DEFAULTS: Record<string, Json> = {
  icmp: { max_packet_loss_pct: 20 },
  udp: { require_response: true },
};

const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);

/** Shows a saved JSON assertion value so that saving it again keeps its type. */
function expectedToText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") {
    try {
      JSON.parse(v);
      return JSON.stringify(v); // "5" stays a string, not the number 5
    } catch {
      return v;
    }
  }
  return JSON.stringify(v);
}

/**
 * Maps a server validation message to the field it is about, and rewrites it as a sentence.
 * Returns null when the message does not name a field.
 */
function serverFieldError(raw: string, type: string): [string, string] | null {
  const msg = raw.replace(/^invalid monitor configuration:\s*/i, "");
  const text = `${msg.charAt(0).toUpperCase()}${msg.slice(1)}${msg.endsWith(".") ? "" : "."}`;
  const step = /^step (\d+) url/i.exec(msg);
  if (step) return [`step-url-${Number(step[1]) - 1}`, text];
  const rules: Array<[RegExp, string]> = [
    [/monitor name/i, "mon-name"],
    [/^url must start/i, "http-url"],
    [/external status feed url/i, "ext-url"],
    [/^provider/i, "ext-provider"],
    [/keyword/i, "http-keyword"],
    [/json assertion/i, "json-path"],
    [/grpc endpoint/i, "grpc-ep"],
    [/icmp count/i, "icmp-count"],
    [/^host is required/i, type === "icmp" ? "icmp-host" : "net-host"],
    [/^port/i, "net-port"],
    [/^hostname is required/i, "dns-host"],
    [/domain/i, "rdap-domain"],
    [/expected_interval_secs/i, "hb-interval"],
    [/degraded_latency_ms/i, "http-degraded"],
    [/critical_days/i, type === "rdap" ? "rdap-crit" : "tls-crit"],
    [/monitor group/i, "mon-group"],
  ];
  const hit = rules.find(([re]) => re.test(msg));
  return hit ? [hit[1], text] : null;
}

/** `/monitors/new` and `/monitors/:id/edit` share this page; keying by id resets the form. */
export function NewMonitorPage() {
  const { id } = useParams();
  return <MonitorForm key={id ?? "new"} monitorId={id} />;
}

function MonitorForm({ monitorId }: { monitorId?: string }) {
  const navigate = useNavigate();
  const editing = Boolean(monitorId);
  const [saved, setSaved] = useState<MonitorDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState("http");
  const [name, setName] = useState("");
  const [intervalSecs, setIntervalSecs] = useState(60);
  const [timeoutMs, setTimeoutMs] = useState(10000);
  const [quorumMin, setQuorumMin] = useState(1);
  const [confirmFailures, setConfirmFailures] = useState(2);
  const [retries, setRetries] = useState(1);
  const [regionsCsv, setRegionsCsv] = useState("");
  const [tagsCsv, setTagsCsv] = useState("");
  const [groups, setGroups] = useState<MonitorGroupItem[]>([]);
  const [groupId, setGroupId] = useState("");
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [probes, setProbes] = useState<WorkerItem[]>([]);
  const [family, setFamily] = useState<Family>("Web & Synthetic");

  // External status feed fields
  const [extUrl, setExtUrl] = useState(
    "https://www.githubstatus.com/api/v2/status.json",
  );
  const [extProvider, setExtProvider] = useState("auto");
  const [extComponent, setExtComponent] = useState("");

  // Shared HTTP fields
  const [url, setUrl] = useState("https://");
  const [method, setMethod] = useState("GET");
  const [httpBody, setHttpBody] = useState("");
  const [expectedStatuses, setExpectedStatuses] = useState(
    "200,201,204,301,302",
  );
  const [verifyTls, setVerifyTls] = useState(true);
  const [checkTlsDays, setCheckTlsDays] = useState("14");
  const [degradedMs, setDegradedMs] = useState("");
  const [keyword, setKeyword] = useState("");
  const [keywordInvert, setKeywordInvert] = useState(false);
  const [jsonPath, setJsonPath] = useState("status");
  const [jsonOp, setJsonOp] = useState("eq");
  const [jsonExpected, setJsonExpected] = useState("ok");

  // Multi-step synthetic
  const [steps, setSteps] = useState<SyntheticStepDraft[]>([
    { ...newStep(1, "https://api.example.com/health"), name: "Step 1: health check" },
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

  useEffect(() => {
    api<MonitorGroupItem[]>("/api/v1/groups").then(setGroups).catch(() => {});
    api<ChannelItem[]>("/api/v1/channels").then(setChannels).catch(() => {});
    api<WorkerItem[]>("/api/v1/workers")
      .then(setProbes)
      .catch(() => {});
  }, []);

  /** Copies a saved monitor into the form fields. */
  const hydrate = (d: MonitorDetail) => {
    const m = d.monitor;
    const c = m.config as Json;
    setSelectedType(m.monitor_type);
    setName(m.name);
    setIntervalSecs(m.interval_secs);
    setTimeoutMs(m.timeout_ms);
    setQuorumMin(m.quorum_min_regions);
    setConfirmFailures(m.confirm_failures);
    setRetries(m.retries);
    setRegionsCsv(m.assigned_regions.join(", "));
    setTagsCsv(m.tags.join(", "));
    setGroupId(m.group_id ?? "");
    setChannelIds(d.channel_ids);

    setUrl(str(c.url, "https://"));
    setMethod(str(c.method, "GET"));
    setHttpBody(str(c.body));
    if (Array.isArray(c.expected_status_codes)) {
      setExpectedStatuses(c.expected_status_codes.join(","));
    }
    setVerifyTls(c.verify_tls !== false);
    setCheckTlsDays(typeof c.check_tls_expiry_days === "number" ? String(c.check_tls_expiry_days) : "");
    setDegradedMs(typeof c.degraded_latency_ms === "number" ? String(c.degraded_latency_ms) : "");
    setKeyword(str(c.keyword));
    setKeywordInvert(c.invert === true);
    const firstAssertion = Array.isArray(c.assertions) ? (c.assertions[0] as Json | undefined) : undefined;
    if (firstAssertion) {
      setJsonPath(str(firstAssertion.path));
      setJsonOp(str(firstAssertion.op, "eq"));
      setJsonExpected(expectedToText(firstAssertion.expected));
    }
    if (Array.isArray(c.steps)) {
      setSteps(
        (c.steps as Json[]).map((s, i) => {
          const extract = Array.isArray(s.extract) ? (s.extract[0] as Json | undefined) : undefined;
          return {
            name: str(s.name, `Step ${i + 1}`),
            method: str(s.method, "GET"),
            url: str(s.url),
            body: str(s.body),
            keyword: str(s.keyword),
            extractName: str(extract?.name),
            extractSource: str(extract?.source, "json"),
            extractSelector: str(extract?.selector),
            saved: s,
          };
        }),
      );
    }

    setHost(str(c.host));
    setPort(num(c.port, 443));
    setUseTls(c.use_tls === true || c.use_https === true);
    setTcpSend(str(c.send));
    setTcpExpect(m.monitor_type === "tcp" ? str(c.expect) : "");
    setUdpPayload(str(c.payload));
    setUdpExpect(m.monitor_type === "udp" ? str(c.expect) : "");
    setIcmpCount(num(c.count, 3));
    setGrpcEndpoint(str(c.endpoint, "https://"));
    setGrpcService(str(c.service));
    setDnsHostname(str(c.hostname));
    setDnsRecordType(str(c.record_type, "A").toUpperCase());
    setDnsNameserver(str(c.nameserver));
    setDnsExpected(str(c.expected_value));
    setHbInterval(num(c.expected_interval_secs, 300));
    setHbGrace(num(c.grace_secs, 60));
    setWarnDays(num(c.warn_days, 14));
    setCritDays(num(c.critical_days, 3));
    setRdapDomain(str(c.domain));
    setExpectedMotd(str(c.expected_motd, str(c.expected_hostname)));
    setExpectedMap(str(c.expected_map));
    if (m.monitor_type === "external_status") {
      setExtUrl(str(c.url));
      setExtProvider(str(c.provider, "auto") === "pulsegrid" ? "uptime" : str(c.provider, "auto"));
      setExtComponent(str(c.component_name));
    }
  };

  const loadSaved = () => {
    if (!monitorId) return;
    setLoadError(null);
    api<MonitorDetail>(`/api/v1/monitors/${monitorId}?limit=10`)
      .then((d) => {
        hydrate(d);
        setSaved(d);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "Could not load this monitor"),
      );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per monitor id (the page is keyed by it)
  useEffect(loadSaved, []);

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

  /** The form-backed fields of the config. Unshown fields come from the saved config. */
  const buildFields = (): Json => {
    const statuses = expectedStatuses
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 100 && n <= 599);
    const baseHttp = {
      url: url.trim(),
      method,
      body: httpBody.trim() ? httpBody : null,
      expected_status_codes: statuses.length ? statuses : [200],
      verify_tls: verifyTls,
      check_tls_expiry_days: checkTlsDays.trim() ? Number(checkTlsDays) : null,
      degraded_latency_ms: degradedMs.trim() ? Number(degradedMs) : null,
    };
    const savedConfig = (saved?.monitor.config ?? {}) as Json;

    switch (selectedType) {
      case "http":
        return baseHttp;
      case "http_keyword":
        return { ...baseHttp, keyword, invert: keywordInvert };
      case "http_json": {
        let parsedExpected: unknown = jsonExpected;
        try {
          parsedExpected = JSON.parse(jsonExpected);
        } catch {
          // keep as string
        }
        const rest = Array.isArray(savedConfig.assertions) ? savedConfig.assertions.slice(1) : [];
        return {
          ...baseHttp,
          assertions: [
            { path: jsonPath.trim(), op: jsonOp, expected: jsonOp === "exists" ? null : parsedExpected },
            ...rest,
          ],
        };
      }
      case "http_synthetic":
        return {
          verify_tls: verifyTls,
          steps: steps.map((s) => {
            const savedExtract = s.saved && Array.isArray(s.saved.extract) ? s.saved.extract : [];
            const edited =
              s.extractName.trim() && s.extractSelector.trim()
                ? [
                    {
                      name: s.extractName.trim(),
                      source: s.extractSource,
                      selector: s.extractSelector.trim(),
                    },
                  ]
                : [];
            return {
              expected_status_codes: [200, 201, 204],
              ...s.saved,
              name: s.name || "Step",
              method: s.method,
              url: s.url.trim(),
              body: s.body.trim() ? s.body : null,
              keyword: s.keyword.trim() ? s.keyword : null,
              extract: [...edited, ...savedExtract.slice(1)],
            };
          }),
        };
      case "tcp":
        return {
          host: host.trim(),
          port: Number(port),
          use_tls: useTls,
          send: tcpSend || null,
          expect: tcpExpect.trim() || null,
        };
      case "udp":
        return {
          host: host.trim(),
          port: Number(port),
          payload: udpPayload || null,
          expect: udpExpect.trim() || null,
        };
      case "icmp":
        return { host: host.trim(), count: Number(icmpCount) };
      case "grpc":
        return { endpoint: grpcEndpoint.trim(), service: grpcService.trim() };
      case "dns":
        return {
          hostname: dnsHostname.trim(),
          record_type: dnsRecordType,
          nameserver: dnsNameserver.trim() || null,
          expected_value: dnsExpected.trim() || null,
        };
      case "heartbeat":
        return { expected_interval_secs: Number(hbInterval), grace_secs: Number(hbGrace) };
      case "tls":
        return {
          host: host.trim(),
          port: Number(port),
          warn_days: Number(warnDays),
          critical_days: Number(critDays),
        };
      case "rdap":
        return {
          domain: rdapDomain.trim(),
          warn_days: Number(warnDays),
          critical_days: Number(critDays),
        };
      case "minecraft_java":
      case "minecraft_bedrock":
        return { host: host.trim(), port: Number(port), expected_motd: expectedMotd.trim() || null };
      case "source_a2s":
        return { host: host.trim(), port: Number(port), expected_map: expectedMap.trim() || null };
      case "fivem":
        return {
          host: host.trim(),
          port: Number(port),
          use_https: useTls,
          expected_hostname: expectedMotd.trim() || null,
        };
      case "external_status":
        return {
          url: extUrl.trim(),
          provider: extProvider,
          component_name: extComponent.trim() || null,
        };
      default:
        return baseHttp;
    }
  };

  const buildConfig = (): Json => ({
    ...(editing ? (saved?.monitor.config as Json) : CREATE_DEFAULTS[selectedType]),
    ...buildFields(),
    type: selectedType,
  });

  const regionList = regionsCsv
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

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
      if (degradedMs.trim()) {
        const ms = Number(degradedMs);
        if (!(Number.isInteger(ms) && ms >= 1 && ms <= 120000)) {
          errs["http-degraded"] = "Use a whole number of milliseconds from 1 to 120000, or leave it blank.";
        } else if (ms >= timeoutMs) {
          errs["http-degraded"] = `Use less than the timeout (${timeoutMs} ms), or the check times out first.`;
        }
      }
    }
    if (selectedType === "http_synthetic") {
      steps.forEach((s, i) => {
        if (!s.url.trim()) errs[`step-url-${i}`] = "Enter the URL for this step.";
      });
    }
    if (HOST_PORT_TYPES.includes(selectedType)) {
      if (!host.trim()) errs["net-host"] = "Enter a hostname or IP address.";
      if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) {
        errs["net-port"] = "Use a port from 1 to 65535.";
      }
    }
    if (selectedType === "icmp") {
      if (!host.trim()) errs["icmp-host"] = "Enter a hostname or IP address.";
      if (!(icmpCount >= 1 && icmpCount <= 10)) errs["icmp-count"] = "Send between 1 and 10 packets.";
    }
    if (selectedType === "grpc" && !isHttpUrl(grpcEndpoint)) {
      errs["grpc-ep"] = "Enter the endpoint as a full URL, for example https://grpc.example.com:443.";
    }
    if (selectedType === "dns") {
      if (!dnsHostname.trim()) errs["dns-host"] = "Enter the hostname to resolve.";
      if (dnsNameserver.trim() && !isNameserver(dnsNameserver)) {
        errs["dns-ns"] = "Use an IP address, optionally with a port, such as 1.1.1.1:53.";
      }
    }
    if (selectedType === "rdap" && !/^[^\s.]+(\.[^\s.]+)+$/.test(rdapDomain.trim())) {
      errs["rdap-domain"] = "Enter a domain name such as example.com.";
    }
    if (selectedType === "tls" || selectedType === "rdap") {
      const prefix = selectedType === "tls" ? "tls" : "rdap";
      if (!(warnDays >= 0)) errs[`${prefix}-warn`] = "Use 0 or more days.";
      if (!(critDays >= 0)) errs[`${prefix}-crit`] = "Use 0 or more days.";
      else if (critDays > warnDays) errs[`${prefix}-crit`] = "Use no more days than the warning.";
    }
    if (selectedType === "external_status" && !isHttpUrl(extUrl)) {
      errs["ext-url"] = "Enter the feed URL starting with https://.";
    }
    if (selectedType === "heartbeat") {
      if (!(hbInterval >= 10)) errs["hb-interval"] = "Use at least 10 seconds.";
      if (!(hbGrace >= 0)) errs["hb-grace"] = "Use 0 or more seconds.";
    }
    if (!(intervalSecs >= 5 && intervalSecs <= 86400)) {
      errs["sched-interval"] = "Use 5 to 86400 seconds.";
    }
    if (!(timeoutMs >= 500 && timeoutMs <= 120000)) errs["sched-timeout"] = "Use 500 to 120000 ms.";
    if (!(Number.isInteger(retries) && retries >= 0 && retries <= 5)) {
      errs["sched-retries"] = "Use a whole number from 0 to 5.";
    }
    if (regionList.some((r) => !REGION_RE.test(r))) {
      errs["sched-regions"] = "Region names use letters, digits, '-', '_' or '.'.";
    }
    if (!(confirmFailures >= 1 && confirmFailures <= 10)) errs["sched-confirm"] = "Use 1 to 10.";
    if (!(quorumMin >= 1 && quorumMin <= 20)) errs["sched-quorum"] = "Use 1 to 20.";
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
    const tags = tagsCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const body = {
      name: name.trim(),
      config: buildConfig(),
      interval_secs: Number(intervalSecs),
      timeout_ms: Number(timeoutMs),
      quorum_min_regions: Number(quorumMin),
      confirm_failures: Number(confirmFailures),
      retries: Number(retries),
      assigned_regions: regionList,
      tags,
      channel_ids: channelIds,
    };
    try {
      if (monitorId) {
        await api(`/api/v1/monitors/${monitorId}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...body,
            ...(groupId ? { group_id: groupId } : { clear_group: true }),
          }),
        });
        navigate(`/monitors/${monitorId}`);
      } else {
        const created = await api<{ id: string }>("/api/v1/monitors", {
          method: "POST",
          body: JSON.stringify({ ...body, group_id: groupId || null }),
        });
        navigate(`/monitors/${created.id}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      const field = msg ? serverFieldError(msg, selectedType) : null;
      if (field) {
        setFieldErrors({ [field[0]]: field[1] });
        document.getElementById(field[0])?.focus();
      } else {
        setError(
          msg || (editing ? "Could not save the monitor." : "Could not create the monitor."),
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const selectedMeta = MONITOR_TYPES.find((t) => t.type === selectedType) ?? MONITOR_TYPES[0];
  const updateStep = (i: number, patch: Partial<SyntheticStepDraft>) =>
    setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  const backLink = (
    <Link to={monitorId ? `/monitors/${monitorId}` : "/monitors"} className="pg-link text-[14px]">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{saved ? saved.monitor.name : "Monitors"}</span>
    </Link>
  );

  if (editing && !saved) {
    const notFound = loadError ? /404|not found/i.test(loadError) : false;
    return (
      <div className="pg-enter @container max-w-[1180px] space-y-5">
        <PageHeader eyebrow={backLink} title="Edit monitor" />
        {loadError ? (
          <section className="pg-panel" role="alert">
            {notFound ? (
              <EmptyState
                icon={SearchX}
                title="This monitor does not exist"
                action={
                  <Link to="/monitors" className="pg-btn pg-btn--secondary">
                    Back to monitors
                  </Link>
                }
              >
                It may have been deleted, or it belongs to another workspace.
              </EmptyState>
            ) : (
              <EmptyState
                icon={RotateCw}
                title="We could not load this monitor"
                action={
                  <button type="button" onClick={loadSaved} className="pg-btn pg-btn--secondary">
                    <RotateCw className="h-4 w-4" />
                    <span>Try again</span>
                  </button>
                }
              >
                {loadError}
              </EmptyState>
            )}
          </section>
        ) : (
          <div className="pg-panel" aria-busy="true" aria-label="Loading monitor">
            {[3, 2, 4, 2].map((rows, s) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
              <div key={s} className="mon-form-section">
                <div className="space-y-2">
                  <div className="pg-skeleton h-4 w-28" />
                  <div className="pg-skeleton h-3 w-44 max-w-full" />
                </div>
                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
                  {Array.from({ length: rows }, (_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton blocks
                    <div key={i} className="space-y-2">
                      <div className="pg-skeleton h-3 w-24" />
                      <div className="pg-skeleton h-9 w-full" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const knownRegions = [...new Set(probes.map((w) => w.region))].sort();
  const regionChoices = [...new Set([...knownRegions, ...regionList])].sort();
  const toggleRegion = (region: string, on: boolean) =>
    setRegionsCsv((on ? [...regionList, region] : regionList.filter((r) => r !== region)).join(", "));
  const familyIndex = FAMILIES.findIndex(([f]) => f === family);

  return (
    <div className="pg-enter @container max-w-[1180px] space-y-5">
      <PageHeader
        eyebrow={backLink}
        title={editing ? "Edit monitor" : "Add monitor"}
        description={
          editing
            ? "Change the target, schedule or alerting. Probes pick up the new settings right away."
            : "Pick a check type, point it at a target and choose how often probes run it. Connected probes pick up the new monitor right away."
        }
      />

      <form
        onSubmit={handleSubmit}
        noValidate
        className="pg-panel"
        onInput={(e) => {
          const id = (e.target as HTMLElement).id;
          if (id && fieldErrors[id]) {
            setFieldErrors(({ [id]: _cleared, ...rest }) => rest);
          }
        }}
      >
        <FormSection
          id="sec-basics"
          title="Basics"
          description="How the monitor shows up in lists, filters and alerts."
        >
          <div className={`grid grid-cols-1 gap-4 ${groups.length > 0 ? "@xl:grid-cols-3" : "@lg:grid-cols-2"}`}>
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
              <Field id="mon-group" label="Group" error={fieldErrors["mon-group"]}>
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
          id="sec-target"
          title="Target"
          description={
            editing
              ? "What the monitor checks. The check type is fixed once a monitor exists."
              : "Pick what to check, then where it points. The fields below the list change with the check type."
          }
        >
          {editing ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span className="font-medium">{selectedMeta.label}</span>
              <span className="pg-chip">{selectedMeta.shortCode}</span>
              <span style={{ color: "var(--p-muted)" }}>{selectedMeta.description}</span>
            </div>
          ) : (
            <fieldset className="min-w-0">
              <legend className="pg-label">Check type</legend>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="pg-segmented max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>button]:justify-center"
                  role="tablist"
                  aria-label="Check type family"
                >
                  {FAMILIES.map(([f, familyLabel], i) => (
                    <button
                      key={f}
                      id={`kind-family-${i}`}
                      type="button"
                      role="tab"
                      aria-selected={family === f}
                      aria-controls="kind-panel"
                      tabIndex={family === f ? 0 : -1}
                      onClick={() => setFamily(f)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                        e.preventDefault();
                        const next =
                          (i + (e.key === "ArrowRight" ? 1 : -1) + FAMILIES.length) % FAMILIES.length;
                        setFamily(FAMILIES[next][0]);
                        document.getElementById(`kind-family-${next}`)?.focus();
                      }}
                      className="pg-segmented__item"
                    >
                      {familyLabel}
                      <span className="pg-num text-[11.5px]" style={{ color: "var(--p-muted)" }}>
                        {MONITOR_TYPES.filter((t) => t.category === f).length}
                      </span>
                    </button>
                  ))}
                </div>
                {selectedMeta.category !== family && (
                  <span className="text-[12.5px]" style={{ color: "var(--p-muted)" }}>
                    Selected: <span style={{ color: "var(--p-ink)" }}>{selectedMeta.label}</span>
                  </span>
                )}
              </div>
              <div
                id="kind-panel"
                role="tabpanel"
                aria-labelledby={`kind-family-${familyIndex}`}
                className="mon-kinds mt-2"
              >
                {MONITOR_TYPES.filter((t) => t.category === family).map((t) => (
                  <label key={t.type} className="mon-kind">
                    <input
                      type="radio"
                      name="monitor_type"
                      value={t.type}
                      checked={selectedType === t.type}
                      onChange={() => selectType(t.type)}
                      className="sr-only"
                      aria-describedby={`type-desc-${t.type}`}
                    />
                    <span className="mon-kind__dot" aria-hidden="true" />
                    <span className="text-[13.5px] font-medium leading-snug">{t.label}</span>
                    <span className="pg-chip" aria-hidden="true">
                      {t.shortCode}
                    </span>
                    <span id={`type-desc-${t.type}`} className="mon-kind__desc">
                      {t.description}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div
            className={`space-y-4 ${editing ? "" : "border-t pt-5"}`}
            style={{ borderColor: "var(--p-line)" }}
          >
          {/* HTTP / Keyword / JSON */}
          {HTTP_TYPES.includes(selectedType) && (
            <>
              <div className="grid grid-cols-1 gap-4 @lg:grid-cols-4">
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
                  className="@lg:col-span-3"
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

              <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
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
                  id="http-degraded"
                  label="Degraded above, ms"
                  hint="Optional. Slower responses count as Degraded instead of Up."
                  error={fieldErrors["http-degraded"]}
                >
                  <input
                    {...a11y("http-degraded", true)}
                    type="number"
                    min={1}
                    inputMode="numeric"
                    value={degradedMs}
                    onChange={(e) => setDegradedMs(e.target.value)}
                    placeholder="800"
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
              </div>
              <CheckboxField
                checked={verifyTls}
                onChange={setVerifyTls}
                label="Verify TLS certificate"
                inline
              />

              {selectedType === "http_keyword" && (
                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
                  <Field
                    id="http-keyword"
                    label="Keyword to match"
                    error={fieldErrors["http-keyword"]}
                    className="@lg:col-span-2"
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
                <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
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
                      <option value="gte">At least (&gt;=)</option>
                      <option value="lt">Less than (&lt;)</option>
                      <option value="lte">At most (&lt;=)</option>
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
                <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                  Steps run in order. Use extracted values in later steps as{" "}
                  <code className="pg-chip">{"{{name}}"}</code>.
                </p>
                <button
                  type="button"
                  disabled={steps.length >= 20}
                  title={steps.length >= 20 ? "A synthetic monitor runs at most 20 steps" : undefined}
                  onClick={() => setSteps((prev) => [...prev, newStep(prev.length + 1)])}
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add step</span>
                </button>
              </div>

              <ol className="overflow-hidden rounded-[var(--r-md)] border" style={{ borderColor: "var(--p-line)" }}>
                {steps.map((step, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: steps have no stable id
                    key={i}
                    className="space-y-3 border-t p-4 first:border-t-0"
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

                    <div className="grid grid-cols-1 gap-3 @lg:grid-cols-4">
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
                        className="@lg:col-span-3"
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

                    <div className="grid grid-cols-1 gap-3 @lg:grid-cols-3">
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
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
              <Field
                id="net-host"
                label="Hostname or IP address"
                error={fieldErrors["net-host"]}
                className="@lg:col-span-2"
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
                  <Field
                    id="tcp-send"
                    label="Payload to send"
                    hint="Optional. Type \r\n for a line ending."
                  >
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
                    className="@lg:col-span-2"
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
                  <Field id="tls-warn" label="Warn at days left" error={fieldErrors["tls-warn"]}>
                    <input
                      {...a11y("tls-warn")}
                      type="number"
                      min={0}
                      value={warnDays}
                      onChange={(e) => setWarnDays(Number(e.target.value))}
                      className="pg-input font-mono"
                    />
                  </Field>
                  <Field id="tls-crit" label="Critical at days left" error={fieldErrors["tls-crit"]}>
                    <input
                      {...a11y("tls-crit")}
                      type="number"
                      min={0}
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
                  label={selectedType === "fivem" ? "Expected server name" : "Expected MOTD"}
                  hint="Optional substring. The check fails when it is missing."
                  className={selectedType === "fivem" ? "@lg:col-span-2" : "@lg:col-span-3"}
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
              {selectedType === "fivem" && (
                <CheckboxField checked={useTls} onChange={setUseTls} label="Server uses HTTPS" />
              )}

              {selectedType === "source_a2s" && (
                <Field
                  id="game-map"
                  label="Expected map"
                  hint="Optional substring."
                  className="@lg:col-span-3"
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
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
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
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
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
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-4">
              <Field
                id="dns-host"
                label="Hostname"
                error={fieldErrors["dns-host"]}
                className="@lg:col-span-2"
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
              <Field id="dns-ns" label="Nameserver" hint="Optional IP address." error={fieldErrors["dns-ns"]}>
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
                className="@lg:col-span-4"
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
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-2">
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
                error={fieldErrors["hb-grace"]}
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
              <p className="text-[13.5px] @lg:col-span-2" style={{ color: "var(--p-muted)" }}>
                {editing
                  ? "The push URL stays the same when you save."
                  : "The push URL appears on the monitor page after you create it."}
              </p>
            </div>
          )}

          {selectedType === "rdap" && (
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3">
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
              <Field id="rdap-warn" label="Warn at days left" error={fieldErrors["rdap-warn"]}>
                <input
                  {...a11y("rdap-warn")}
                  type="number"
                  min={0}
                  value={warnDays}
                  onChange={(e) => setWarnDays(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
              <Field id="rdap-crit" label="Critical at days left" error={fieldErrors["rdap-crit"]}>
                <input
                  {...a11y("rdap-crit")}
                  type="number"
                  min={0}
                  value={critDays}
                  onChange={(e) => setCritDays(Number(e.target.value))}
                  className="pg-input font-mono"
                />
              </Field>
            </div>
          )}

          {selectedType === "external_status" && (
            <div className="grid grid-cols-1 gap-4 @lg:grid-cols-4">
              <Field
                id="ext-url"
                label="Status feed URL"
                error={fieldErrors["ext-url"]}
                className="@lg:col-span-2"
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
              <Field id="ext-provider" label="Feed provider" error={fieldErrors["ext-provider"]}>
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
              <p className="text-[13px] @lg:col-span-4" style={{ color: "var(--p-muted)" }}>
                Works with Statuspage <code className="font-mono">/api/v2/status.json</code> or{" "}
                <code className="font-mono">/api/v2/summary.json</code>, Instatus{" "}
                <code className="font-mono">/summary.json</code> and Uptime{" "}
                <code className="font-mono">/summary.json</code> feeds.
              </p>
            </div>
          )}
          </div>
        </FormSection>

        <FormSection
          id="sec-schedule"
          title="Schedule and regions"
          description="How often probes run the check and where."
        >
          <div className="grid grid-cols-1 gap-4 @md:grid-cols-3">
            <Field
              id="sched-interval"
              label="Interval, seconds"
              hint="From 5 to 86400."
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
              hint="From 500 to 120000."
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
              id="sched-retries"
              label="Retries per check"
              hint="Extra attempts before a check counts as failed. 0 to 5."
              error={fieldErrors["sched-retries"]}
            >
              <input
                {...a11y("sched-retries", true)}
                type="number"
                min={0}
                max={5}
                value={retries}
                onChange={(e) => setRetries(Number(e.target.value))}
                className="pg-input font-mono"
              />
            </Field>
          </div>

          {regionChoices.length > 0 ? (
            <fieldset
              className="min-w-0"
              aria-describedby={fieldErrors["sched-regions"] ? "sched-regions-error" : "sched-regions-hint"}
            >
              <legend className="pg-label">Regions</legend>
              <div className="mon-options" data-cols="2">
                {regionChoices.map((region, i) => {
                  const inRegion = probes.filter((w) => w.region === region);
                  const online = inRegion.filter((w) => w.online).length;
                  return (
                    <label key={region} className="mon-option">
                      <input
                        id={i === 0 ? "sched-regions" : `sched-region-${region}`}
                        type="checkbox"
                        checked={regionList.includes(region)}
                        onChange={(e) => toggleRegion(region, e.target.checked)}
                        className="pg-check"
                      />
                      <span className="pg-num min-w-0 flex-1 truncate">{region}</span>
                      {inRegion.length === 0 ? (
                        <StatusText state="pending" label="No probe" />
                      ) : online > 0 ? (
                        <StatusText state="up" label={`${online} probe${online === 1 ? "" : "s"} online`} />
                      ) : (
                        <StatusText state="paused" label="Probe offline" />
                      )}
                    </label>
                  );
                })}
              </div>
              {fieldErrors["sched-regions"] ? (
                <p id="sched-regions-error" className="pg-field-error">
                  {fieldErrors["sched-regions"]}
                </p>
              ) : (
                <p id="sched-regions-hint" className="pg-hint">
                  {regionList.length === 0
                    ? "None selected: every region runs the check."
                    : `Runs only in the ${regionList.length === 1 ? "selected region" : `${regionList.length} selected regions`}.`}
                </p>
              )}
            </fieldset>
          ) : (
            <Field
              id="sched-regions"
              label="Regions"
              hint="Comma-separated. Leave blank to use every region."
              error={fieldErrors["sched-regions"]}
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
          )}
        </FormSection>

        <FormSection
          id="sec-alerting"
          title="Alerting"
          description="When a failure becomes an incident and who hears about it."
        >
          <div className="grid grid-cols-1 gap-4 @md:grid-cols-3">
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
          <fieldset className="min-w-0">
            <legend className="pg-label">Notify</legend>
            {channels.length === 0 ? (
              <p className="text-[13.5px]" style={{ color: "var(--p-muted)" }}>
                No notification channels yet.{" "}
                <Link to="/integrations" className="pg-link">
                  Add a channel
                </Link>{" "}
                to get alerts.
              </p>
            ) : (
              <>
                <div className="mon-options" data-cols="2">
                  {channels.map((ch) => {
                    const [kindName, logo] = CHANNEL_KINDS[ch.channel_type] ?? [ch.channel_type];
                    return (
                      <label key={ch.id} className="mon-option">
                        <input
                          type="checkbox"
                          checked={channelIds.includes(ch.id)}
                          onChange={(e) =>
                            setChannelIds((prev) =>
                              e.target.checked ? [...prev, ch.id] : prev.filter((x) => x !== ch.id),
                            )
                          }
                          className="pg-check"
                        />
                        <span className="min-w-0 flex-1 truncate">{ch.name}</span>
                        {!ch.enabled && <span className="pg-chip">Disabled</span>}
                        <span
                          className="flex shrink-0 items-center gap-1.5 text-[12.5px]"
                          style={{ color: "var(--p-muted)" }}
                        >
                          {logo && <img src={logo} alt="" width={14} height={14} />}
                          {kindName}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="pg-hint">
                  {channelIds.length === 0
                    ? "None selected: alerts go to every enabled channel."
                    : "Alerts go only to the selected channels."}
                </p>
              </>
            )}
          </fieldset>
        </FormSection>

        <div className="mon-actionbar">
          <div className="min-w-0 text-[13.5px]">
            {error ? (
              <p role="alert" className="flex items-center gap-2" style={{ color: "var(--st-down)" }}>
                <StatusGlyph state="down" />
                {error}
              </p>
            ) : Object.keys(fieldErrors).length > 0 ? (
              <p role="alert" className="flex items-center gap-2" style={{ color: "var(--st-down)" }}>
                <StatusGlyph state="down" />
                Fix the highlighted field{Object.keys(fieldErrors).length === 1 ? "" : "s"} to continue.
              </p>
            ) : (
              <p className="hidden @3xl:block" style={{ color: "var(--p-muted)" }}>
                {selectedMeta.label}, every <span className="pg-num">{intervalSecs}s</span>
                {regionList.length > 0 ? `, ${regionList.join(", ")}` : ", every region"}
              </p>
            )}
          </div>
          <div className="ml-auto flex gap-2">
            <Link
              to={monitorId ? `/monitors/${monitorId}` : "/monitors"}
              className="pg-btn pg-btn--secondary"
            >
              Cancel
            </Link>
            <button type="submit" disabled={submitting} className="pg-btn pg-btn--primary">
              <span>
                {editing
                  ? submitting
                    ? "Saving..."
                    : "Save changes"
                  : submitting
                    ? "Creating..."
                    : "Create monitor"}
              </span>
              {!submitting && <ArrowGlyph />}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

/** A settings row: label and help on the left, fields on the right; one column on phones. */
function FormSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mon-form-section" aria-labelledby={id}>
      <div className="mon-form-section__aside">
        <h2 id={id} className="pg-section-title">
          {title}
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed" style={{ color: "var(--p-muted)" }}>
          {description}
        </p>
      </div>
      <div className="@container min-w-0 space-y-4">{children}</div>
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
    <div className={`min-w-0 ${className ?? ""}`}>
      <label htmlFor={id} className="pg-label">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="pg-field-error">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="pg-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A checkbox in a field grid, aligned with the inputs beside it; `inline` drops the offset. */
function CheckboxField({
  checked,
  onChange,
  label,
  inline,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  inline?: boolean;
}) {
  return (
    <label
      className={`flex min-h-[38px] cursor-pointer items-center gap-2.5 self-start text-[13.5px] max-md:min-h-[44px] ${inline ? "" : "@lg:mt-[25px]"}`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="pg-check"
      />
      <span>{label}</span>
    </label>
  );
}
