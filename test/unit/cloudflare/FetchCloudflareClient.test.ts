import { createHash } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import {
  CloudflareApiError,
  R2NotEnabledError,
  createCloudflareClient,
  r2Endpoint,
} from '../../../src/cloudflare/index.js';

const TOKEN = 'cf-SECRETVALUE-123';
const ACCT = '0123456789abcdef0123456789abcdef';
const BASE = 'https://api.cloudflare.com/client/v4';

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

type Reply = { status?: number; body: unknown } | undefined;

function fakeFetch(route: (s: Seen) => Reply) {
  const seen: Seen[] = [];
  const fn = (async (input: unknown, init?: RequestInit) => {
    const s: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    seen.push(s);
    const r = route(s) ?? { status: 500, body: { success: false, errors: [{ code: 1, message: 'unrouted' }] } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { seen, fn };
}

const ok = (result: unknown): Reply => ({ body: { success: true, errors: [], messages: [], result } });
const fail = (status: number, code: number, message: string): Reply => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [], result: null },
});

describe('r2Endpoint', () => {
  it('builds the account endpoint, with the jurisdiction as a subdomain', () => {
    expect(r2Endpoint('abc', 'default')).toBe('https://abc.r2.cloudflarestorage.com');
    expect(r2Endpoint('abc', 'eu')).toBe('https://abc.eu.r2.cloudflarestorage.com');
    expect(r2Endpoint('abc', 'fedramp')).toBe('https://abc.fedramp.r2.cloudflarestorage.com');
  });
});

describe('FetchCloudflareClient requests', () => {
  it('verifyToken GETs the account verify endpoint with a bearer token', async () => {
    const f = fakeFetch(() => ok({ id: 'tok1', status: 'active', expires_on: 'x' }));
    const out = await createCloudflareClient(TOKEN, { fetch: f.fn }).verifyToken(ACCT);
    expect(out).toEqual({ tokenId: 'tok1', status: 'active' });
    expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/tokens/verify`, method: 'GET' });
    expect(f.seen[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('listAccounts GETs /accounts and keeps id and name', async () => {
    const f = fakeFetch(() => ok([{ id: ACCT, name: 'Acme', extra: 1 }]));
    expect(await createCloudflareClient(TOKEN, { fetch: f.fn }).listAccounts()).toEqual([{ id: ACCT, name: 'Acme' }]);
    expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts`, method: 'GET' });
  });

  it('r2Enabled is true on success and false on 403 code 10042', async () => {
    const on = fakeFetch(() => ok({ buckets: [] }));
    expect(await createCloudflareClient(TOKEN, { fetch: on.fn }).r2Enabled(ACCT)).toBe(true);
    expect(on.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/r2/buckets`, method: 'GET' });
    const off = fakeFetch(() => fail(403, 10042, 'Please enable R2 through the Cloudflare Dashboard.'));
    expect(await createCloudflareClient(TOKEN, { fetch: off.fn }).r2Enabled(ACCT)).toBe(false);
  });

  it('r2Enabled throws CloudflareApiError for other failures', async () => {
    const f = fakeFetch(() => fail(500, 9999, 'boom'));
    const err = await createCloudflareClient(TOKEN, { fetch: f.fn }).r2Enabled(ACCT).catch((e) => e);
    expect(err).toBeInstanceOf(CloudflareApiError);
    expect(err.status).toBe(500);
    expect(err.code).toBe(9999);
  });

  it('code 10042 from any other method throws R2NotEnabledError', async () => {
    const f = fakeFetch(() => fail(403, 10042, 'Please enable R2 through the Cloudflare Dashboard.'));
    const err = await createCloudflareClient(TOKEN, { fetch: f.fn }).createBucket(ACCT, 'b1', 'default').catch((e) => e);
    expect(err).toBeInstanceOf(R2NotEnabledError);
  });

  it('getBucket sends the jurisdiction header only when not default, and maps 10006 to null', async () => {
    const f = fakeFetch(() => ok({ name: 'b1', jurisdiction: 'eu' }));
    const c = createCloudflareClient(TOKEN, { fetch: f.fn });
    expect(await c.getBucket(ACCT, 'b1', 'eu')).toEqual({ name: 'b1' });
    expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/r2/buckets/b1`, method: 'GET' });
    expect(f.seen[0].headers['cf-r2-jurisdiction']).toBe('eu');
    await c.getBucket(ACCT, 'b1', 'default');
    expect(f.seen[1].headers['cf-r2-jurisdiction']).toBeUndefined();

    const gone = fakeFetch(() => fail(404, 10006, 'The specified bucket does not exist.'));
    expect(await createCloudflareClient(TOKEN, { fetch: gone.fn }).getBucket(ACCT, 'b1', 'default')).toBeNull();
    const other = fakeFetch(() => fail(404, 7003, 'no route'));
    await expect(createCloudflareClient(TOKEN, { fetch: other.fn }).getBucket(ACCT, 'b1', 'default')).rejects.toBeInstanceOf(
      CloudflareApiError,
    );
  });

  it('createBucket POSTs the name, with the jurisdiction header', async () => {
    const f = fakeFetch(() => ok({ name: 'b1' }));
    await createCloudflareClient(TOKEN, { fetch: f.fn }).createBucket(ACCT, 'b1', 'eu');
    expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/r2/buckets`, method: 'POST', body: { name: 'b1' } });
    expect(f.seen[0].headers['cf-r2-jurisdiction']).toBe('eu');
  });

  it('createBucket treats 409 code 10004 as success and surfaces other 409s', async () => {
    const dup = fakeFetch(() => fail(409, 10004, 'The bucket you tried to create already exists, and you own it.'));
    await expect(createCloudflareClient(TOKEN, { fetch: dup.fn }).createBucket(ACCT, 'b1', 'default')).resolves.toBeUndefined();
    const bad = fakeFetch(() => fail(400, 10005, 'The specified bucket name is not valid.'));
    await expect(createCloudflareClient(TOKEN, { fetch: bad.fn }).createBucket(ACCT, 'B!', 'default')).rejects.toMatchObject({
      status: 400,
      code: 10005,
    });
  });

  describe('putLockRules', () => {
    const existing = { id: 'old', enabled: true, prefix: 'x/', condition: { type: 'Age', maxAgeSeconds: 60 } };

    it('GETs the existing rules, merges, and PUTs the full set', async () => {
      const f = fakeFetch((s) => (s.method === 'GET' ? ok({ rules: [existing] }) : ok({})));
      await createCloudflareClient(TOKEN, { fetch: f.fn }).putLockRules(ACCT, 'b1', 'eu', [
        { id: 'new', prefix: 'locked/', retentionDays: 1 },
      ]);
      const url = `${BASE}/accounts/${ACCT}/r2/buckets/b1/lock`;
      expect(f.seen.map((s) => `${s.method} ${s.url}`)).toEqual([`GET ${url}`, `PUT ${url}`]);
      expect(f.seen.every((s) => s.headers['cf-r2-jurisdiction'] === 'eu')).toBe(true);
      expect(f.seen[1].body).toEqual({
        rules: [existing, { id: 'new', enabled: true, prefix: 'locked/', condition: { type: 'Age', maxAgeSeconds: 86400 } }],
      });
    });

    it('replaces an existing rule with the same id and keeps the rest', async () => {
      const other = { id: 'keep', enabled: true, prefix: 'k/', condition: { type: 'Age', maxAgeSeconds: 5 } };
      const f = fakeFetch((s) => (s.method === 'GET' ? ok({ rules: [other, existing] }) : ok({})));
      await createCloudflareClient(TOKEN, { fetch: f.fn }).putLockRules(ACCT, 'b1', 'default', [
        { id: 'old', prefix: 'locked/', retentionDays: 2 },
      ]);
      expect(f.seen[1].body).toEqual({
        rules: [other, { id: 'old', enabled: true, prefix: 'locked/', condition: { type: 'Age', maxAgeSeconds: 172800 } }],
      });
    });

    it('copes with a GET result that has no rules', async () => {
      const f = fakeFetch((s) => (s.method === 'GET' ? ok({}) : ok({})));
      await createCloudflareClient(TOKEN, { fetch: f.fn }).putLockRules(ACCT, 'b1', 'default', []);
      expect(f.seen[1].body).toEqual({ rules: [] });
    });
  });

  describe('createBucketToken', () => {
    const groups = [
      { id: 'gid-read', name: 'Workers R2 Storage Bucket Item Read', scopes: ['com.cloudflare.edge.r2.bucket'] },
      { id: 'gid-write', name: 'Workers R2 Storage Bucket Item Write', scopes: ['com.cloudflare.edge.r2.bucket'] },
      { id: 'gid-other', name: 'Workers R2 Storage Read', scopes: ['com.cloudflare.api.account'] },
    ];
    const route = (s: Seen): Reply =>
      s.method === 'GET' ? ok(groups) : ok({ id: 'tokid', value: 'tokvalue' });
    const secret = createHash('sha256').update('tokvalue').digest('hex');

    it('creates a read-write token scoped to one bucket and derives the S3 credentials', async () => {
      const f = fakeFetch(route);
      const out = await createCloudflareClient(TOKEN, { fetch: f.fn }).createBucketToken(ACCT, {
        name: 'sf-evidence b1',
        bucket: 'b1',
        jurisdiction: 'default',
        access: 'read-write',
      });
      expect(out).toEqual({ id: 'tokid', value: 'tokvalue', r2: { accessKeyId: 'tokid', secretAccessKey: secret } });
      expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/tokens/permission_groups`, method: 'GET' });
      expect(f.seen[1]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/tokens`, method: 'POST' });
      expect(f.seen[1].body).toEqual({
        name: 'sf-evidence b1',
        policies: [
          {
            effect: 'allow',
            resources: { [`com.cloudflare.edge.r2.bucket.${ACCT}_default_b1`]: '*' },
            permission_groups: [{ id: 'gid-write' }, { id: 'gid-read' }],
          },
        ],
      });
    });

    it('sends only Item Read for a read key, and the jurisdiction in the resource key', async () => {
      const f = fakeFetch(route);
      await createCloudflareClient(TOKEN, { fetch: f.fn }).createBucketToken(ACCT, {
        name: 'n',
        bucket: 'b1',
        jurisdiction: 'eu',
        access: 'read',
      });
      const body = f.seen[1].body as { policies: Array<{ resources: object; permission_groups: unknown[] }> };
      expect(body.policies[0].permission_groups).toEqual([{ id: 'gid-read' }]);
      expect(Object.keys(body.policies[0].resources)).toEqual([`com.cloudflare.edge.r2.bucket.${ACCT}_eu_b1`]);
    });

    it('fails with CloudflareApiError when a permission group is missing', async () => {
      const f = fakeFetch((s) => (s.method === 'GET' ? ok([groups[0]]) : ok({ id: 'a', value: 'b' })));
      const err = await createCloudflareClient(TOKEN, { fetch: f.fn })
        .createBucketToken(ACCT, { name: 'n', bucket: 'b1', jurisdiction: 'default', access: 'read-write' })
        .catch((e) => e);
      expect(err).toBeInstanceOf(CloudflareApiError);
      expect(err.message).toContain('Workers R2 Storage Bucket Item Write');
      expect(f.seen).toHaveLength(1);
    });
  });

  it('deleteToken DELETEs the token', async () => {
    const f = fakeFetch(() => ok({ id: 'tokid' }));
    await createCloudflareClient(TOKEN, { fetch: f.fn }).deleteToken(ACCT, 'tokid');
    expect(f.seen[0]).toMatchObject({ url: `${BASE}/accounts/${ACCT}/tokens/tokid`, method: 'DELETE' });
  });
});

describe('FetchCloudflareClient error mapping', () => {
  it('maps 401 and 403 to CloudflareApiError with status and code', async () => {
    for (const status of [401, 403]) {
      const f = fakeFetch(() => fail(status, 1000, 'Invalid API Token'));
      const err = await createCloudflareClient(TOKEN, { fetch: f.fn }).listAccounts().catch((e) => e);
      expect(err).toBeInstanceOf(CloudflareApiError);
      expect(err).toMatchObject({ status, code: 1000 });
      expect(err.missingPermission).toBeUndefined();
    }
  });

  it('sets missingPermission only when the message names a permission', async () => {
    const f = fakeFetch(() =>
      fail(403, 9109, 'Unauthorized to access requested resource. Missing permission: Account API Tokens Write'),
    );
    const err = await createCloudflareClient(TOKEN, { fetch: f.fn }).deleteToken(ACCT, 't').catch((e) => e);
    expect(err.missingPermission).toBe('Account API Tokens Write');
    const g = fakeFetch(() => fail(403, 9109, 'Authentication error'));
    const err2 = await createCloudflareClient(TOKEN, { fetch: g.fn }).deleteToken(ACCT, 't').catch((e) => e);
    expect(err2.missingPermission).toBeUndefined();
  });

  it('never leaks the token in a message, stack or cause, even if the response echoes it', async () => {
    const echo = fakeFetch(() => fail(401, 1000, `Invalid token ${TOKEN} for you`));
    const err = await createCloudflareClient(TOKEN, { fetch: echo.fn }).listAccounts().catch((e) => e);
    const net = (async () => {
      throw new TypeError(`connect failed for Bearer ${TOKEN}`);
    }) as unknown as typeof fetch;
    const err2 = await createCloudflareClient(TOKEN, { fetch: net }).listAccounts().catch((e) => e);
    const html = (async () => new Response(`<html>${TOKEN}</html>`, { status: 502 })) as unknown as typeof fetch;
    const err3 = await createCloudflareClient(TOKEN, { fetch: html }).listAccounts().catch((e) => e);
    for (const e of [err, err2, err3]) {
      expect(e).toBeInstanceOf(CloudflareApiError);
      expect(String(e.message)).not.toContain(TOKEN);
      expect(String(e.stack)).not.toContain(TOKEN);
      expect(JSON.stringify(e.cause ?? null)).not.toContain(TOKEN);
      expect(String(e.cause ?? '')).not.toContain(TOKEN);
    }
    expect(err.message).toContain('[redacted]');
    expect(err3.status).toBe(502);
  });
});
