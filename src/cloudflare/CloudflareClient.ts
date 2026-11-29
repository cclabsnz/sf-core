import { createHash } from 'node:crypto';

/** S3 credentials for an R2 bucket. */
export interface R2Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface CloudflareAccount {
  id: string;
  name: string;
}

/** A freshly created API token. `value` is shown by Cloudflare once; `r2` is the S3 key pair derived from it. */
export interface CreatedToken {
  id: string;
  value: string;
  r2: R2Credentials;
}

export type R2Jurisdiction = 'default' | 'eu' | 'fedramp' | 'us';

/** Keep objects under `prefix` for `retentionDays` days after they are written. */
export interface LockRule {
  id: string;
  prefix: string;
  retentionDays: number;
}

export interface BucketTokenArgs {
  name: string;
  bucket: string;
  jurisdiction: R2Jurisdiction;
  access: 'read-write' | 'read';
}

/** The Cloudflare calls the guided R2 setup needs. Built from a user-pasted bootstrap token. */
export interface CloudflareClient {
  /** Verify the (account-owned) token. Account tokens can only be verified under their account. */
  verifyToken(accountId: string): Promise<{ tokenId: string; status: string }>;
  listAccounts(): Promise<CloudflareAccount[]>;
  /** False when R2 has not been enabled on the account (Cloudflare error 10042). */
  r2Enabled(accountId: string): Promise<boolean>;
  getBucket(accountId: string, name: string, j: R2Jurisdiction): Promise<{ name: string } | null>;
  /** Idempotent: a bucket that already exists and is owned by the account is not an error. */
  createBucket(accountId: string, name: string, j: R2Jurisdiction): Promise<void>;
  /** Merges with the bucket's existing rules (same id replaces); never drops the others. */
  putLockRules(accountId: string, bucket: string, j: R2Jurisdiction, rules: LockRule[]): Promise<void>;
  createBucketToken(accountId: string, args: BucketTokenArgs): Promise<CreatedToken>;
  deleteToken(accountId: string, tokenId: string): Promise<void>;
}

/** S3 endpoint for an account: `https://<id>.r2.cloudflarestorage.com`, with the jurisdiction as a subdomain (`.eu.`). */
export function r2Endpoint(accountId: string, j: R2Jurisdiction): string {
  return j === 'default' ? `https://${accountId}.r2.cloudflarestorage.com` : `https://${accountId}.${j}.r2.cloudflarestorage.com`;
}

/** R2 S3 credentials from an API token: the access key is the token id, the secret is the hex SHA-256 of its value. */
export function deriveR2Credentials(id: string, value: string): R2Credentials {
  return { accessKeyId: id, secretAccessKey: createHash('sha256').update(value).digest('hex') };
}
