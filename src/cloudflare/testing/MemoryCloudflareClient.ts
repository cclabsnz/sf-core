import { deriveR2Credentials } from '../CloudflareClient.js';
import type {
  BucketTokenArgs,
  CloudflareAccount,
  CloudflareClient,
  CreatedToken,
  LockRule,
  R2Jurisdiction,
} from '../CloudflareClient.js';
import { CloudflareApiError } from '../errors.js';

export interface MemoryCloudflareOptions {
  accounts?: CloudflareAccount[];
  /** An array is consumed one value per r2Enabled call; the last value sticks. */
  r2On?: boolean | boolean[];
  /** Make the first N createBucketToken calls fail. */
  failCreateTokenTimes?: number;
}

interface StoredRule {
  id: string;
  prefix: string;
  retentionDays: number;
}

/** In-memory CloudflareClient for tests. `calls` has one readable entry per method call. */
export class MemoryCloudflareClient implements CloudflareClient {
  readonly calls: string[] = [];
  accounts: CloudflareAccount[];
  r2On: boolean | boolean[];
  failCreateTokenTimes?: number;
  readonly tokens = new Map<string, CreatedToken>();

  private readonly buckets = new Set<string>();
  private readonly rules = new Map<string, StoredRule[]>();
  private r2Calls = 0;
  private tokenSeq = 0;

  constructor(opts: MemoryCloudflareOptions = {}) {
    this.accounts = opts.accounts ?? [{ id: '0123456789abcdef0123456789abcdef', name: 'Test account' }];
    this.r2On = opts.r2On ?? true;
    this.failCreateTokenTimes = opts.failCreateTokenTimes;
  }

  /** The lock rules held for a bucket. */
  lockRules(bucket: string, j: R2Jurisdiction): readonly StoredRule[] {
    return this.rules.get(`${j}:${bucket}`) ?? [];
  }

  async verifyToken(accountId: string): Promise<{ tokenId: string; status: string }> {
    this.calls.push(`verifyToken:${accountId}`);
    return { tokenId: 'memory-bootstrap-token', status: 'active' };
  }

  async listAccounts(): Promise<CloudflareAccount[]> {
    this.calls.push('listAccounts');
    return this.accounts.map((a) => ({ ...a }));
  }

  async r2Enabled(accountId: string): Promise<boolean> {
    this.calls.push(`r2Enabled:${accountId}`);
    if (!Array.isArray(this.r2On)) return this.r2On;
    const i = Math.min(this.r2Calls++, this.r2On.length - 1);
    return this.r2On[i] ?? true;
  }

  async getBucket(_accountId: string, name: string, j: R2Jurisdiction): Promise<{ name: string } | null> {
    this.calls.push(`getBucket:${name}:${j}`);
    return this.buckets.has(`${j}:${name}`) ? { name } : null;
  }

  async createBucket(_accountId: string, name: string, j: R2Jurisdiction): Promise<void> {
    this.calls.push(`createBucket:${name}:${j}`);
    this.buckets.add(`${j}:${name}`);
  }

  async putLockRules(_accountId: string, bucket: string, j: R2Jurisdiction, rules: LockRule[]): Promise<void> {
    this.calls.push(`putLockRules:${bucket}:${j}`);
    const key = `${j}:${bucket}`;
    const merged = [...(this.rules.get(key) ?? [])];
    for (const r of rules) {
      const at = merged.findIndex((m) => m.id === r.id);
      if (at === -1) merged.push({ ...r });
      else merged[at] = { ...r };
    }
    this.rules.set(key, merged);
  }

  async createBucketToken(_accountId: string, args: BucketTokenArgs): Promise<CreatedToken> {
    this.calls.push(`createBucketToken:${args.bucket}:${args.jurisdiction}:${args.access}`);
    if (this.failCreateTokenTimes && this.failCreateTokenTimes > 0) {
      this.failCreateTokenTimes -= 1;
      throw new CloudflareApiError('Simulated token creation failure', 500);
    }
    this.tokenSeq += 1;
    const id = `memory-token-id-${this.tokenSeq}`;
    const value = `memory-token-value-${this.tokenSeq}`;
    const token = { id, value, r2: deriveR2Credentials(id, value) };
    this.tokens.set(id, token);
    return token;
  }

  async deleteToken(_accountId: string, tokenId: string): Promise<void> {
    this.calls.push(`deleteToken:${tokenId}`);
    this.tokens.delete(tokenId);
  }
}
