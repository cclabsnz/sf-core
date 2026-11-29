import { deriveR2Credentials } from './CloudflareClient.js';
import type {
  BucketTokenArgs,
  CloudflareAccount,
  CloudflareClient,
  CreatedToken,
  LockRule,
  R2Jurisdiction,
} from './CloudflareClient.js';
import { CloudflareApiError, R2NotEnabledError } from './errors.js';

const BASE_URL = 'https://api.cloudflare.com/client/v4';
const R2_NOT_ENABLED = 10042;
const BUCKET_NOT_FOUND = 10006;
const BUCKET_ALREADY_OWNED = 10004;
const READ_GROUP = 'Workers R2 Storage Bucket Item Read';
const WRITE_GROUP = 'Workers R2 Storage Bucket Item Write';

/** Only a permission the message actually names; nothing is guessed. */
const PERMISSION_NAME = /\b(Account API Tokens|Workers R2 Storage(?: Bucket Item| Metadata)?)\s+(Read|Write|Edit)\b/;

interface Envelope {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: unknown;
}

interface Opts {
  body?: unknown;
  headers?: Record<string, string>;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

class FetchCloudflareClient implements CloudflareClient {
  constructor(
    private readonly token: string,
    private readonly doFetch: typeof fetch,
  ) {}

  private scrub(text: string): string {
    return this.token ? text.split(this.token).join('[redacted]') : text;
  }

  /** One API call. Returns `result`; throws CloudflareApiError or R2NotEnabledError with the token scrubbed out. */
  private async call(method: Method, path: string, opts: Opts = {}): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}`, ...opts.headers };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.doFetch(`${BASE_URL}${path}`, {
        method,
        headers,
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      });
    } catch (err) {
      // No `cause`: the original error can carry request details, including the Authorization header.
      throw new CloudflareApiError(this.scrub(`Cloudflare request failed: ${(err as Error)?.message ?? String(err)}`), 0);
    }
    let env: Envelope = {};
    try {
      env = JSON.parse(await res.text()) as Envelope;
    } catch {
      // Not JSON (a proxy error page, say); fall through to the status check.
    }
    if (res.ok && env.success !== false) return env.result;
    const first = env.errors?.[0];
    const code = typeof first?.code === 'number' ? first.code : undefined;
    const message = this.scrub(first?.message ?? `HTTP ${res.status}`);
    if (code === R2_NOT_ENABLED) throw new R2NotEnabledError();
    throw new CloudflareApiError(
      `Cloudflare API ${method} ${path} failed (HTTP ${res.status}${code === undefined ? '' : `, code ${code}`}): ${message}`,
      res.status,
      code,
      PERMISSION_NAME.exec(message)?.[0],
    );
  }

  private static jurisdictionHeader(j: R2Jurisdiction): Record<string, string> {
    return j === 'default' ? {} : { 'cf-r2-jurisdiction': j };
  }

  private static bucketPath(accountId: string, bucket: string): string {
    return `/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}`;
  }

  async verifyToken(accountId: string): Promise<{ tokenId: string; status: string }> {
    const r = (await this.call('GET', `/accounts/${accountId}/tokens/verify`)) as { id: string; status: string };
    return { tokenId: r.id, status: r.status };
  }

  async listAccounts(): Promise<CloudflareAccount[]> {
    const r = (await this.call('GET', '/accounts')) as Array<{ id: string; name: string }>;
    return r.map((a) => ({ id: a.id, name: a.name }));
  }

  async r2Enabled(accountId: string): Promise<boolean> {
    try {
      await this.call('GET', `/accounts/${accountId}/r2/buckets`);
      return true;
    } catch (err) {
      if (err instanceof R2NotEnabledError) return false;
      throw err;
    }
  }

  async getBucket(accountId: string, name: string, j: R2Jurisdiction): Promise<{ name: string } | null> {
    try {
      const r = (await this.call('GET', FetchCloudflareClient.bucketPath(accountId, name), {
        headers: FetchCloudflareClient.jurisdictionHeader(j),
      })) as { name: string };
      return { name: r.name };
    } catch (err) {
      if (err instanceof CloudflareApiError && err.code === BUCKET_NOT_FOUND) return null;
      throw err;
    }
  }

  async createBucket(accountId: string, name: string, j: R2Jurisdiction): Promise<void> {
    try {
      await this.call('POST', `/accounts/${accountId}/r2/buckets`, {
        body: { name },
        headers: FetchCloudflareClient.jurisdictionHeader(j),
      });
    } catch (err) {
      if (err instanceof CloudflareApiError && err.status === 409 && err.code === BUCKET_ALREADY_OWNED) return;
      throw err;
    }
  }

  async putLockRules(accountId: string, bucket: string, j: R2Jurisdiction, rules: LockRule[]): Promise<void> {
    const path = `${FetchCloudflareClient.bucketPath(accountId, bucket)}/lock`;
    const headers = FetchCloudflareClient.jurisdictionHeader(j);
    const current = (await this.call('GET', path, { headers })) as { rules?: Array<{ id?: string }> } | null;
    const incoming = new Map(
      rules.map((r) => [
        r.id,
        { id: r.id, enabled: true, prefix: r.prefix, condition: { type: 'Age', maxAgeSeconds: r.retentionDays * 86400 } },
      ]),
    );
    // PUT replaces the whole set. Existing rules go back as returned; an incoming rule with the same id takes its place.
    const merged: unknown[] = (current?.rules ?? []).map((e) => (e.id !== undefined && incoming.has(e.id) ? incoming.get(e.id) : e));
    const existingIds = new Set((current?.rules ?? []).map((e) => e.id));
    for (const [id, rule] of incoming) if (!existingIds.has(id)) merged.push(rule);
    await this.call('PUT', path, { body: { rules: merged }, headers });
  }

  async createBucketToken(accountId: string, args: BucketTokenArgs): Promise<CreatedToken> {
    const groups = (await this.call('GET', `/accounts/${accountId}/tokens/permission_groups`)) as Array<{
      id: string;
      name: string;
    }>;
    const idOf = (name: string): string => {
      const g = groups.find((x) => x.name === name);
      if (!g) throw new CloudflareApiError(`Cloudflare has no permission group named "${name}".`, 0);
      return g.id;
    };
    const ids = args.access === 'read-write' ? [idOf(WRITE_GROUP), idOf(READ_GROUP)] : [idOf(READ_GROUP)];
    const r = (await this.call('POST', `/accounts/${accountId}/tokens`, {
      body: {
        name: args.name,
        policies: [
          {
            effect: 'allow',
            resources: { [`com.cloudflare.edge.r2.bucket.${accountId}_${args.jurisdiction}_${args.bucket}`]: '*' },
            permission_groups: ids.map((id) => ({ id })),
          },
        ],
      },
    })) as { id: string; value: string };
    return { id: r.id, value: r.value, r2: deriveR2Credentials(r.id, r.value) };
  }

  async deleteToken(accountId: string, tokenId: string): Promise<void> {
    await this.call('DELETE', `/accounts/${accountId}/tokens/${encodeURIComponent(tokenId)}`);
  }
}

/** A Cloudflare client for the given API token. `opts.fetch` is for tests. */
export function createCloudflareClient(token: string, opts: { fetch?: typeof fetch } = {}): CloudflareClient {
  return new FetchCloudflareClient(token, opts.fetch ?? fetch);
}
