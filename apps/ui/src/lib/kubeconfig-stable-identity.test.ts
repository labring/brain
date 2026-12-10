import assert from "node:assert/strict";
import { test } from "node:test";

import { stableKubeconfigIdentity } from "./kubeconfig-stable-identity";

function buildKubeconfig(options: {
  caData?: string;
  clusterName?: string;
  contextName?: string;
  namespace?: string;
  server?: string;
  token: string;
  userName?: string;
}): string {
  const clusterName = options.clusterName ?? "bja.sealos.run";
  const contextName = options.contextName ?? "ns-alice";
  const namespace = options.namespace ?? "ns-alice";
  const server = options.server ?? "https://10.96.0.1:443";
  const userName = options.userName ?? "alice";
  const caLine =
    options.caData == null
      ? ""
      : `\n      certificate-authority-data: ${options.caData}`;

  return `
apiVersion: v1
kind: Config
current-context: ${contextName}
clusters:
  - name: ${clusterName}
    cluster:${caLine}
      server: ${server}
contexts:
  - name: ${contextName}
    context:
      cluster: ${clusterName}
      namespace: ${namespace}
      user: ${userName}
users:
  - name: ${userName}
    user:
      token: ${options.token}
`.trim();
}

test("stableKubeconfigIdentity ignores rotating JWT tokens and CA certs", () => {
  const first = buildKubeconfig({
    caData: "cert-a",
    token: "eyJhbGciOiJSUzI1NiJ9.hour-one.sig-1",
  });
  const second = buildKubeconfig({
    caData: "cert-b",
    token: "eyJhbGciOiJSUzI1NiJ9.hour-two.sig-2",
  });

  const idFirst = stableKubeconfigIdentity(first);
  const idSecond = stableKubeconfigIdentity(second);

  assert.equal(idFirst, idSecond);
  assert.ok(!idFirst.includes("hour-one"));
  assert.ok(!idFirst.includes("cert-a"));
});

test("stableKubeconfigIdentity keeps distinct namespaces, users, and clusters separate", () => {
  const base = buildKubeconfig({ token: "tok-1" });
  const otherNamespace = buildKubeconfig({
    contextName: "ns-bob",
    namespace: "ns-bob",
    token: "tok-1",
  });
  const otherUser = buildKubeconfig({ token: "tok-1", userName: "bob" });
  const otherCluster = buildKubeconfig({
    clusterName: "usw.sealos.run",
    token: "tok-1",
  });

  const baseId = stableKubeconfigIdentity(base);
  assert.notEqual(baseId, stableKubeconfigIdentity(otherNamespace));
  assert.notEqual(baseId, stableKubeconfigIdentity(otherUser));
  assert.notEqual(baseId, stableKubeconfigIdentity(otherCluster));
});

test("stableKubeconfigIdentity matches in-cluster and external servers sharing the same routable domain", () => {
  const inCluster = buildKubeconfig({
    clusterName: "bja.sealos.run",
    server: "https://10.96.0.1:443",
    token: "tok-1",
  });
  const external = buildKubeconfig({
    clusterName: "bja.sealos.run",
    server: "https://api.bja.sealos.run:443",
    token: "tok-2",
  });

  assert.equal(
    stableKubeconfigIdentity(inCluster),
    stableKubeconfigIdentity(external)
  );
});
