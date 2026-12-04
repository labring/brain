import { posix as path } from "node:path";
import { z } from "zod";

import {
  isNonRoutableHost,
  routingDomainFromEnv,
  routingDomainFromKubeconfig,
} from "@/lib/kubeconfig-routing-domain";

export const MANAGED_DEPLOYMENT_FIXED_INPUT_ROOT = "/run/sealai/deployment";
export const MANAGED_DEPLOYMENT_LABELS_PATH = `${MANAGED_DEPLOYMENT_FIXED_INPUT_ROOT}/labels.json`;
export const MANAGED_DEPLOYMENT_LABELS_MAX_BYTES = 16 * 1024;
export const MANAGED_INPUT_VALUES_MAX_BYTES = 64 * 1024;
export const MANAGED_INPUT_CLEANUP_PENDING_RUNTIME_STATE =
  "input-cleanup-pending";
export const MANAGED_INPUT_CLEANUP_COMPLETE_RUNTIME_STATE =
  "input-cleanup-complete";
export const CODEX_MCP_CONFIG_PATH = "/codex-home/config.toml";
export const CODEX_MCP_CONFIG_ROOT = "/codex-home";
export const CODEX_GATEWAY_CODEX_HOME = CODEX_MCP_CONFIG_ROOT;
export const CODEX_MCP_CONFIG_MAX_BYTES = 16 * 1024;
export const CODEX_MCP_TOKEN_ENV = "SEALAI_DEPLOY_MCP_TOKEN";

const DNS_LABEL_PATTERN = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const DNS_SUBDOMAIN_PATTERN = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/;

const namespaceSchema = z.string().min(1).max(63).regex(DNS_LABEL_PATTERN);
const resourceNameSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(DNS_SUBDOMAIN_PATTERN);

export const managedResourceRefSchema = z
  .object({
    apiVersion: z.string().trim().min(1).max(128),
    kind: z.string().trim().min(1).max(128),
    name: resourceNameSchema,
    namespace: namespaceSchema,
    uid: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export type ManagedResourceRef = z.infer<typeof managedResourceRefSchema>;

const managedAccessEndpointSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[a-z0-9](?:[-._a-z0-9]*[a-z0-9])?$/),
    label: z.string().trim().min(1).max(140),
    url: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            ["http:", "https:", "ws:", "wss:"].includes(url.protocol) &&
            url.username === "" &&
            url.password === "" &&
            url.hash === ""
          );
        } catch {
          return false;
        }
      }, "endpoint url must be an absolute HTTP or WebSocket URL without credentials or a fragment"),
  })
  .strict();

export type ManagedAccessEndpoint = z.infer<typeof managedAccessEndpointSchema>;

/**
 * v1 intentionally trusts the Agent to report the resources it created. Brain
 * treats those reports as lookup references and decides readiness from a fresh
 * Kubernetes read; independent label-based discovery is a later hardening
 * option, not part of this contract.
 * `accessEndpoints` is the v2 result contract. Brain validates and probes every
 * exact HTTP or WebSocket URL inside the tenant domain before accepting it.
 * `publicUrl` remains the single-HTTP-entry v1 compatibility field.
 */
export const managedDeploymentCompletedInputSchema = z
  .object({
    accessEndpoints: z
      .array(managedAccessEndpointSchema)
      .max(8)
      .refine(
        (endpoints) =>
          new Set(endpoints.map((endpoint) => endpoint.id)).size ===
          endpoints.length,
        "access endpoint ids must be unique"
      )
      .optional(),
    workloads: z.array(managedResourceRefSchema).min(1).max(32),
    publicUrl: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === "http:" || url.protocol === "https:";
        } catch {
          return false;
        }
      }, "publicUrl must be an absolute http(s) URL")
      .optional(),
  })
  .strict();

export type ManagedDeploymentCompletedInput = z.infer<
  typeof managedDeploymentCompletedInputSchema
>;

function assertSafeAbsolutePath(value: string, label: string): void {
  if (
    !value.startsWith("/") ||
    value.includes("\0") ||
    value.includes("\n") ||
    value.includes("\r") ||
    path.normalize(value) !== value
  ) {
    throw new Error(`${label} must be a normalized absolute path.`);
  }
}

function normalizedSafeRoot(root: string): string | null {
  if (
    !root.startsWith("/") ||
    root.includes("\0") ||
    root.includes("\n") ||
    root.includes("\r") ||
    path.normalize(root) !== root ||
    root === "/"
  ) {
    return null;
  }
  return root;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function tomlBasicString(value: string): string {
  return JSON.stringify(value);
}

function assertHttpUrl(value: string, label: string): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be an absolute http(s) URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label} must be an absolute http(s) URL.`);
  }
  return trimmed;
}

export function buildCodexMcpConfig(input: { url: string }): string {
  const url = assertHttpUrl(input.url, "Codex MCP URL");
  return [
    "# Generated per deployment task. Do not commit.",
    "[mcp_servers.sealai_control]",
    `url = ${tomlBasicString(url)}`,
    "required = true",
    'enabled_tools = ["template_ready", "deployment_completed"]',
    `bearer_token_env_var = ${tomlBasicString(CODEX_MCP_TOKEN_ENV)}`,
    "startup_timeout_sec = 60",
    "tool_timeout_sec = 60",
    'default_tools_approval_mode = "approve"',
    "",
  ].join("\n");
}

export function buildCodexMcpConfigWriteCommand(): string {
  return buildAtomicStdinWriteCommand({
    allowedRoot: CODEX_MCP_CONFIG_ROOT,
    maxBytes: CODEX_MCP_CONFIG_MAX_BYTES,
    mode: "0600",
    path: CODEX_MCP_CONFIG_PATH,
  });
}

export function buildManagedDeploymentLabelsFile(
  labels: Record<string, string>
): string {
  if (Object.keys(labels).length === 0) {
    throw new Error("Managed deployment labels must not be empty.");
  }
  const contents = `${JSON.stringify(labels)}\n`;
  if (
    Buffer.byteLength(contents, "utf8") > MANAGED_DEPLOYMENT_LABELS_MAX_BYTES
  ) {
    throw new Error("Managed deployment labels exceed their byte limit.");
  }
  return contents;
}

export function buildManagedDeploymentLabelsWriteCommand(): string {
  return buildAtomicStdinWriteCommand({
    allowedRoot: MANAGED_DEPLOYMENT_FIXED_INPUT_ROOT,
    maxBytes: MANAGED_DEPLOYMENT_LABELS_MAX_BYTES,
    path: MANAGED_DEPLOYMENT_LABELS_PATH,
  });
}

/**
 * The Template API lives at `template.<cloud domain>`, where the cloud domain
 * is the routable domain of Brain's request kubeconfig — not `AP_USER_DOMAIN`,
 * which may be a distinct user-facing AP domain. The kubeconfig the Devbox
 * `kubeAccess` mount injects points at `kubernetes.default.svc`, so the skill
 * cannot derive the region from it and Brain must pass it explicitly. Non-routable
 * hosts yield no region unless a cluster domain env var supplies it.
 */
export function managedDeploymentRegionEnv(
  kubeconfig: string
): Record<string, string> {
  const domain =
    routingDomainFromKubeconfig(kubeconfig) || routingDomainFromEnv();
  if (domain === "" || isNonRoutableHost(domain)) {
    return {};
  }
  return {
    SEALOS_REGION: `https://${domain}`,
    SEALAI_TEMPLATE_API_URL: `https://template.${domain}`,
  };
}

/**
 * Writes a bounded payload into the Devbox from stdin without embedding the
 * values in the command line. Used for the fixed task input file the Agent
 * resumes from after Brain renders the Template form, and for the ownership
 * labels file.
 */
export function buildAtomicStdinWriteCommand(input: {
  allowedRoot: string;
  maxBytes: number;
  mode?: "0600" | "0644";
  path: string;
}): string {
  assertSafeAbsolutePath(input.path, "Atomic stdin target");
  const allowedRoot = normalizedSafeRoot(input.allowedRoot);
  if (allowedRoot == null || !input.path.startsWith(`${allowedRoot}/`)) {
    throw new Error("Atomic stdin target must be inside its allowed root.");
  }
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) {
    throw new Error("Atomic stdin byte limit must be a positive integer.");
  }
  return [
    "set -euo pipefail",
    "umask 077",
    `target=${shellQuote(input.path)}`,
    'target_dir="$(dirname "$target")"',
    'mkdir -p "$target_dir"',
    'chmod 0700 "$target_dir"',
    'tmp="$(mktemp "$target_dir/.sealai-contract.XXXXXX")"',
    'cleanup() { rm -f "$tmp"; }',
    "trap cleanup EXIT",
    'cat > "$tmp"',
    `test "$(wc -c < "$tmp")" -le ${input.maxBytes}`,
    `chmod ${input.mode ?? "0600"} "$tmp"`,
    'mv -f "$tmp" "$target"',
    "if id devbox >/dev/null 2>&1; then",
    '  if [ "$(id -u)" = "0" ]; then',
    '    chown devbox:devbox "$target_dir" "$target"',
    "  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then",
    '    sudo chown devbox:devbox "$target_dir" "$target"',
    "  fi",
    "fi",
    "trap - EXIT",
  ].join("\n");
}
