import { parse as parseYaml } from "yaml";

interface KubeconfigCluster {
  cluster?: {
    server?: unknown;
  };
  name?: unknown;
}

interface KubeconfigContext {
  context?: {
    cluster?: unknown;
  };
  name?: unknown;
}

interface KubeconfigDocument {
  clusters?: unknown;
  contexts?: unknown;
  "current-context"?: unknown;
}

const KUBERNETES_LABEL_VALUE_RE =
  /^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])$/;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const URL_PATH_RE = /\/.*$/u;
const URL_PORT_RE = /:\d+$/u;
const IPV4_LITERAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const TRAILING_DOTS_RE = /\.+$/;
const API_HOST_PREFIX_RE = /^api\./i;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isRoutingDomainLabelValue(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 63 &&
    KUBERNETES_LABEL_VALUE_RE.test(trimmed)
  );
}

function isIpLiteralHost(host: string): boolean {
  const trimmed = host.trim();
  if (trimmed === "") {
    return false;
  }
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    trimmed.includes(":")
  ) {
    return true;
  }
  const match = IPV4_LITERAL_RE.exec(trimmed);
  if (match == null) {
    return false;
  }
  return match.slice(1).every((octet) => {
    const value = Number(octet);
    return Number.isInteger(value) && value >= 0 && value <= 255;
  });
}

export function isNonRoutableHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(TRAILING_DOTS_RE, "");
  if (normalized === "") {
    return true;
  }
  if (isIpLiteralHost(normalized)) {
    return true;
  }
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true;
  }
  return (
    normalized.endsWith(".svc") ||
    normalized.endsWith(".svc.cluster.local") ||
    normalized.endsWith(".cluster.local")
  );
}

function stripApiHostPrefix(host: string): string {
  const trimmed = host.trim();
  if (!API_HOST_PREFIX_RE.test(trimmed)) {
    return trimmed;
  }
  const stripped = trimmed.slice(4);
  return stripped.includes(".") ? stripped : trimmed;
}

function serverHost(server: string): string {
  const trimmed = server.trim();
  if (trimmed === "") {
    return "";
  }
  try {
    return new URL(trimmed).hostname.trim();
  } catch {
    return trimmed
      .replace(URL_SCHEME_RE, "")
      .replace(URL_PATH_RE, "")
      .replace(URL_PORT_RE, "")
      .trim();
  }
}

export function normalizeRoutingDomainCandidate(
  value: string,
  options: { requireDot?: boolean } = {}
): string {
  const host = stripApiHostPrefix(serverHost(value)).replace(
    TRAILING_DOTS_RE,
    ""
  );
  if (options.requireDot === true && !host.includes(".")) {
    return "";
  }
  if (isNonRoutableHost(host)) {
    return "";
  }
  return isRoutingDomainLabelValue(host) ? host : "";
}

function parseKubeconfigDocument(
  kubeconfig: string
): KubeconfigDocument | undefined {
  const trimmed = kubeconfig.trim();
  if (trimmed === "") {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(trimmed);
  } catch {
    return undefined;
  }

  return asRecord(parsed) as KubeconfigDocument | undefined;
}

function selectKubeconfigCluster(
  kubeconfig: KubeconfigDocument
): KubeconfigCluster | undefined {
  const clusters = Array.isArray(kubeconfig.clusters)
    ? (kubeconfig.clusters as KubeconfigCluster[])
    : [];
  if (clusters.length === 0) {
    return undefined;
  }

  const contexts = Array.isArray(kubeconfig.contexts)
    ? (kubeconfig.contexts as KubeconfigContext[])
    : [];
  const currentContextName = trimString(kubeconfig["current-context"]);
  const currentContext = contexts.find(
    (context) => trimString(context.name) === currentContextName
  );
  const currentClusterName = trimString(currentContext?.context?.cluster);
  const currentCluster = clusters.find(
    (cluster) => trimString(cluster.name) === currentClusterName
  );
  return currentCluster ?? clusters[0];
}

export function hasActiveKubeconfigCluster(kubeconfig: string): boolean {
  const doc = parseKubeconfigDocument(kubeconfig);
  if (doc == null) {
    return false;
  }
  const selectedCluster = selectKubeconfigCluster(doc);
  return trimString(selectedCluster?.cluster?.server) !== "";
}

export function routingDomainFromKubeconfig(kubeconfig: string): string {
  const doc = parseKubeconfigDocument(kubeconfig);
  if (doc == null) {
    return "";
  }

  const selectedCluster = selectKubeconfigCluster(doc);
  if (selectedCluster == null) {
    return "";
  }

  const fromServer = normalizeRoutingDomainCandidate(
    trimString(selectedCluster.cluster?.server)
  );
  if (fromServer !== "") {
    return fromServer;
  }

  return normalizeRoutingDomainCandidate(trimString(selectedCluster.name), {
    requireDot: true,
  });
}

export function routingDomainFromEnv(
  env: Record<string, string | undefined> = process.env
): string {
  for (const candidate of [
    env.BILLING_LOCAL_REGION_DOMAIN,
    env.SEALOS_CLOUD_DOMAIN,
  ]) {
    if (typeof candidate !== "string") {
      continue;
    }
    const normalized = normalizeRoutingDomainCandidate(candidate);
    if (normalized !== "") {
      return normalized;
    }
  }
  return "";
}
