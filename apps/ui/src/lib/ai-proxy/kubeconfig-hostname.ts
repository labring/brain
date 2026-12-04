import { routingDomainFromKubeconfig } from "@/lib/kubeconfig-routing-domain";

/** Returns the routable cluster hostname declared by a kubeconfig, or `null`. */
export function clusterHostnameFromKubeconfigText(
  yamlText: string
): string | null {
  return routingDomainFromKubeconfig(yamlText) || null;
}
