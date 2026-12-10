import { billingWorkspaceRequestSchema } from "@/features/billing/billing-request-schemas";
import {
  type BillingProxyDependencies,
  BillingProxyRequestError,
  createAuthorizedBillingProxy,
} from "@/features/billing/server/authorized-proxy";
import { BILLING_ROUTES } from "@/features/billing/server/billing-route-table";
import { decodeKubeconfig } from "@/lib/kubeconfig";
import {
  routingDomainFromEnv,
  routingDomainFromKubeconfig,
} from "@/lib/kubeconfig-routing-domain";

function addBrainReturnUrl(
  data: unknown,
  context: { encodedKubeconfig: string; verifiedWorkspace: string }
) {
  const cardRequest = billingWorkspaceRequestSchema.parse(data);
  const kubeconfig = decodeKubeconfig(context.encodedKubeconfig);
  const desktopDomain =
    routingDomainFromKubeconfig(kubeconfig ?? "") || routingDomainFromEnv();
  if (desktopDomain === "") {
    throw new BillingProxyRequestError(
      "Billing desktop origin is unavailable."
    );
  }

  const redirectUrl = new URL(`https://${desktopDomain}/`);
  // Desktop's parseOpenappQuery grammar is `appkey?<path>?<query>`; without the
  // trailing "?" the path segment would be read as the app query instead.
  redirectUrl.searchParams.set("openapp", "system-brain?/billing?");

  return {
    ...cardRequest,
    redirectUrl: redirectUrl.toString(),
    workspace: context.verifiedWorkspace,
  };
}

export function createBillingCardManageHandler(
  dependencies: BillingProxyDependencies
) {
  return createAuthorizedBillingProxy(dependencies, {
    invalidRequestMessage: "Invalid card management request.",
    mapRequestBody: addBrainReturnUrl,
    pathname: BILLING_ROUTES.cardManage.upstreamPathname,
    requestSchema: billingWorkspaceRequestSchema,
  });
}
