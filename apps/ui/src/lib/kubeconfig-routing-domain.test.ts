import assert from "node:assert/strict";
import { test } from "node:test";

import { routingDomainFromKubeconfig } from "./kubeconfig-routing-domain";

test("routingDomainFromKubeconfig derives host from current cluster server", () => {
  const kubeconfig = `
apiVersion: v1
kind: Config
current-context: dev
contexts:
  - name: dev
    context:
      cluster: local
clusters:
  - name: other
    cluster:
      server: https://other.example.com:6443
  - name: local
    cluster:
      server: https://192.168.12.53.nip.io:6443
`;

  assert.equal(routingDomainFromKubeconfig(kubeconfig), "192.168.12.53.nip.io");
});

test("routingDomainFromKubeconfig ignores invalid Kubernetes label values", () => {
  const kubeconfig = `
apiVersion: v1
kind: Config
clusters:
  - name: local
    cluster:
      server: https://-bad.example.com:6443
`;

  assert.equal(routingDomainFromKubeconfig(kubeconfig), "");
});

test("routingDomainFromKubeconfig strips api. prefix from external cluster server", () => {
  const kubeconfig = `
apiVersion: v1
kind: Config
current-context: prod
contexts:
  - name: prod
    context:
      cluster: local
clusters:
  - name: local
    cluster:
      server: https://api.bja.sealos.run:443
`;

  assert.equal(routingDomainFromKubeconfig(kubeconfig), "bja.sealos.run");
});

test("routingDomainFromKubeconfig falls back to routable cluster.name when server is in-cluster", () => {
  const kubeconfig = `
apiVersion: v1
kind: Config
current-context: prod
contexts:
  - name: prod
    context:
      cluster: bja.sealos.run
clusters:
  - name: bja.sealos.run
    cluster:
      server: https://10.96.0.1:443
`;

  assert.equal(routingDomainFromKubeconfig(kubeconfig), "bja.sealos.run");
});

test("routingDomainFromKubeconfig rejects non-routable servers and single-label placeholder cluster names", () => {
  for (const server of [
    "https://10.96.0.1:443",
    "https://kubernetes.default.svc:443",
    "https://kubernetes.default.svc.cluster.local:443",
    "https://localhost:6443",
    "https://app.localhost:6443",
    "https://[::1]:6443",
  ]) {
    const kubeconfig = `
apiVersion: v1
kind: Config
current-context: prod
contexts:
  - name: prod
    context:
      cluster: local
clusters:
  - name: local
    cluster:
      server: ${server}
`;

    assert.equal(routingDomainFromKubeconfig(kubeconfig), "", server);
  }
});
