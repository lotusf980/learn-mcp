import { validateClientIdUrl } from "@better-auth/cimd";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Creates a Cloudflare Workers-compatible CIMD metadata fetcher that:
 * - validates the target URL with Better Auth's public-host rules (HTTPS only,
 *   no credentials, no loopback/private/link-local addresses),
 * - disables automatic redirect following (`redirect: "manual"`) and rejects
 *   all HTTP redirects (301, 302, 303, 307, 308),
 * - passes `304 Not Modified` through untouched so `@better-auth/cimd` can
 *   revalidate cached metadata documents using `If-None-Match`.
 */
export function createCimdFetcher(
  transport: typeof fetch = fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const urlError = validateClientIdUrl(request.url);
    if (urlError) {
      throw new TypeError(`Invalid CIMD metadata URL: ${urlError}`);
    }

    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      throw new TypeError(`CIMD metadata fetch only allows GET and HEAD (got ${method})`);
    }

    const response = await transport(request, { redirect: "manual" });

    if (
      REDIRECT_STATUSES.has(response.status) ||
      (response.status >= 300 && response.status < 400 && response.status !== 304)
    ) {
      await response.body?.cancel().catch(() => {});
      throw new TypeError(
        `CIMD metadata fetch refused redirect status ${response.status} from ${request.url}`,
      );
    }

    return response;
  };
}

export const fetchClientMetadataResource = createCimdFetcher();
