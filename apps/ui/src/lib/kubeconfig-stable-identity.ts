import { parse as parseYaml } from "yaml";
import { routingDomainFromKubeconfig } from "./kubeconfig-routing-domain";

interface KubeconfigClusterEntry {
  cluster?: {
    server?: unknown;
  };
  name?: unknown;
}

interface KubeconfigContextEntry {
  context?: {
    cluster?: unknown;
    namespace?: unknown;
    user?: unknown;
  };
  name?: unknown;
}

interface KubeconfigUserEntry {
  name?: unknown;
}

interface KubeconfigDocument {
  clusters?: unknown;
  contexts?: unknown;
  "current-context"?: unknown;
  kind?: unknown;
  users?: unknown;
}

const LINE_SPLIT_RE = /\r?\n/;
const CREDENTIAL_LINE_RE =
  /^\s*(?:token|client-certificate-data|client-key-data|password|certificate-authority-data)\s*:.*$/i;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeServerOrigin(server: string): string {
  const trimmed = server.trim();
  if (trimmed === "") {
    return "";
  }
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

function isKubeconfigDocumentShape(doc: KubeconfigDocument): boolean {
  return (
    doc.kind === "Config" ||
    "clusters" in doc ||
    "contexts" in doc ||
    "users" in doc ||
    "current-context" in doc
  );
}

function stripCredentialLines(text: string): string {
  return text
    .split(LINE_SPLIT_RE)
    .filter((line) => !CREDENTIAL_LINE_RE.test(line))
    .join("\n")
    .trim();
}

/**
 * Produces a credential-free, canonical identity string for a kubeconfig so
 * caller hashes survive short-lived SA JWT rotations while remaining scoped to
 * cluster, context, namespace, and user.
 */
export function stableKubeconfigIdentity(kubeconfig: string): string {
  const trimmed = kubeconfig.trim();
  if (trimmed === "") {
    return "";
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(trimmed);
  } catch {
    return stripCredentialLines(trimmed);
  }

  const doc = asRecord(parsed) as KubeconfigDocument | undefined;
  if (doc == null || !isKubeconfigDocumentShape(doc)) {
    return stripCredentialLines(trimmed);
  }

  const contexts = Array.isArray(doc.contexts)
    ? (doc.contexts as KubeconfigContextEntry[])
    : [];
  const clusters = Array.isArray(doc.clusters)
    ? (doc.clusters as KubeconfigClusterEntry[])
    : [];
  const users = Array.isArray(doc.users)
    ? (doc.users as KubeconfigUserEntry[])
    : [];

  const currentContextName = trimString(doc["current-context"]);
  const contextEntry =
    contexts.find((entry) => trimString(entry?.name) === currentContextName) ??
    contexts[0];
  const clusterNameRef = trimString(contextEntry?.context?.cluster);
  const clusterEntry =
    clusters.find((entry) => trimString(entry?.name) === clusterNameRef) ??
    clusters[0];

  const domain = routingDomainFromKubeconfig(trimmed);
  const server =
    domain === ""
      ? normalizeServerOrigin(trimString(clusterEntry?.cluster?.server))
      : "";

  return JSON.stringify({
    clusterName: trimString(clusterEntry?.name),
    contextName: trimString(contextEntry?.name) || currentContextName,
    domain,
    namespace: trimString(contextEntry?.context?.namespace),
    server,
    userName:
      trimString(contextEntry?.context?.user) || trimString(users[0]?.name),
  });
}
