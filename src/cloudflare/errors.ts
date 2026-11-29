/**
 * A Cloudflare API call failed. `status` is the HTTP status (0 when the request never got a response),
 * `code` the first Cloudflare error code. `missingPermission` is set only when Cloudflare's own message
 * names a permission. The message never contains the API token.
 */
export class CloudflareApiError extends Error {
  readonly status: number;
  readonly code?: number;
  readonly missingPermission?: string;
  constructor(message: string, status: number, code?: number, missingPermission?: string) {
    super(message);
    this.name = 'CloudflareApiError';
    this.status = status;
    this.code = code;
    this.missingPermission = missingPermission;
  }
}

/** R2 is not enabled on the account (Cloudflare error 10042). Enable it in the dashboard first. */
export class R2NotEnabledError extends Error {
  constructor(message = 'R2 is not enabled on this Cloudflare account. Enable it in the Cloudflare dashboard.') {
    super(message);
    this.name = 'R2NotEnabledError';
  }
}
