import { describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { MemoryCloudflareClient } from '../../../src/cloudflare/testing/MemoryCloudflareClient.js';
import { CloudflareApiError } from '../../../src/cloudflare/index.js';

const ACCT = '0123456789abcdef0123456789abcdef';

describe('MemoryCloudflareClient', () => {
  it('records one readable entry per call', async () => {
    const c = new MemoryCloudflareClient();
    await c.verifyToken(ACCT);
    await c.listAccounts();
    await c.r2Enabled(ACCT);
    await c.createBucket(ACCT, 'sf-evidence', 'default');
    await c.getBucket(ACCT, 'sf-evidence', 'default');
    await c.putLockRules(ACCT, 'sf-evidence', 'default', [{ id: 'r', prefix: 'l/', retentionDays: 1 }]);
    const t = await c.createBucketToken(ACCT, { name: 'n', bucket: 'sf-evidence', jurisdiction: 'default', access: 'read' });
    await c.deleteToken(ACCT, t.id);
    expect(c.calls).toEqual([
      `verifyToken:${ACCT}`,
      'listAccounts',
      `r2Enabled:${ACCT}`,
      'createBucket:sf-evidence:default',
      'getBucket:sf-evidence:default',
      'putLockRules:sf-evidence:default',
      'createBucketToken:sf-evidence:default:read',
      `deleteToken:${t.id}`,
    ]);
  });

  it('honours r2On as a boolean', async () => {
    expect(await new MemoryCloudflareClient().r2Enabled(ACCT)).toBe(true);
    expect(await new MemoryCloudflareClient({ r2On: false }).r2Enabled(ACCT)).toBe(false);
  });

  it('consumes an r2On array one value per call and sticks on the last', async () => {
    const c = new MemoryCloudflareClient({ r2On: [false, false, true] });
    const seen = [await c.r2Enabled(ACCT), await c.r2Enabled(ACCT), await c.r2Enabled(ACCT), await c.r2Enabled(ACCT)];
    expect(seen).toEqual([false, false, true, true]);
  });

  it('keeps buckets by jurisdiction, and createBucket is idempotent', async () => {
    const c = new MemoryCloudflareClient();
    expect(await c.getBucket(ACCT, 'b', 'eu')).toBeNull();
    await c.createBucket(ACCT, 'b', 'eu');
    await c.createBucket(ACCT, 'b', 'eu');
    expect(await c.getBucket(ACCT, 'b', 'eu')).toEqual({ name: 'b' });
    expect(await c.getBucket(ACCT, 'b', 'default')).toBeNull();
  });

  it('merges lock rules by id', async () => {
    const c = new MemoryCloudflareClient();
    await c.putLockRules(ACCT, 'b', 'default', [{ id: 'a', prefix: 'a/', retentionDays: 1 }]);
    await c.putLockRules(ACCT, 'b', 'default', [{ id: 'b', prefix: 'b/', retentionDays: 2 }, { id: 'a', prefix: 'a2/', retentionDays: 3 }]);
    expect(c.lockRules('b', 'default').map((r) => [r.id, r.prefix])).toEqual([['a', 'a2/'], ['b', 'b/']]);
  });

  it('creates tokens with derived r2 credentials and can fail the first N creates', async () => {
    const c = new MemoryCloudflareClient({ failCreateTokenTimes: 2 });
    const args = { name: 'n', bucket: 'b', jurisdiction: 'default', access: 'read-write' } as const;
    await expect(c.createBucketToken(ACCT, args)).rejects.toBeInstanceOf(CloudflareApiError);
    await expect(c.createBucketToken(ACCT, args)).rejects.toBeInstanceOf(CloudflareApiError);
    const t = await c.createBucketToken(ACCT, args);
    expect(t.r2).toEqual({ accessKeyId: t.id, secretAccessKey: createHash('sha256').update(t.value).digest('hex') });
    expect(c.calls.filter((x) => x.startsWith('createBucketToken'))).toHaveLength(3);
  });
});
