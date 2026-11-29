import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  ORG_WRITE_RULES,
  collectSourceFiles,
  fetchUsesNonGetMethod,
  filesUsingFetch,
  findInvariantViolations,
  formatViolations,
} from '../../../src/testing/invariants.js';

/**
 * Read-only invariant guard for @cclabsnz/sf-core.
 *
 * The product promise is that these tools are *strictly read-only*: SOQL / Tooling /
 * REST GET queries and Metadata reads only, never a mutation of the org they are pointed
 * at. This turns that promise into an enforced CI gate rather than a README claim.
 *
 * Each package runs this against its own `src/`, so no package can opt out by omission.
 */

const SRC_DIR = join(process.cwd(), 'src');

/**
 * `fetch()` is allowed only in these files. All org I/O funnels through the get-only ones.
 * The single token-post file authenticates (OAuth token exchange) and writes no org data.
 */
const FETCH_ALLOWLIST: Record<string, 'get-only' | 'token-post' | 'cloudflare-api'> = {
  'api/RestClientImpl.ts': 'get-only',
  'api/fetch/FetchTransport.ts': 'get-only',
  'api/fetch/jwtBearer.ts': 'token-post',
  // Talks to api.cloudflare.com (never an org) to set up an R2 bucket, so it creates and deletes there.
  'cloudflare/FetchCloudflareClient.ts': 'cloudflare-api',
};

describe('read-only invariant (core)', () => {
  it('scans a non-trivial number of source files', () => {
    // Guards against the scan silently matching nothing and the suite passing vacuously.
    expect(collectSourceFiles(SRC_DIR).length).toBeGreaterThan(20);
  });

  it('contains no org-mutating API calls anywhere in src/', () => {
    const violations = findInvariantViolations(SRC_DIR, ORG_WRITE_RULES);
    if (violations.length > 0) {
      throw new Error(
        'Read-only invariant violated — the following look like org writes:\n' +
          formatViolations(violations) +
          '\n\nThese tools must never mutate a target org. If this is a false positive, ' +
          'add an `// invariant:allow` comment on the line after review.',
      );
    }
  });

  it('uses fetch() only in allowlisted files, and get-only files never use a non-GET method', () => {
    for (const rel of filesUsingFetch(SRC_DIR)) {
      expect(Object.keys(FETCH_ALLOWLIST)).toContain(rel);
      if (FETCH_ALLOWLIST[rel] === 'get-only') {
        expect(fetchUsesNonGetMethod(join(SRC_DIR, rel))).toBe(false);
      }
    }
  });

  it('confines the one non-GET request to the OAuth token exchange', () => {
    const tokenFiles = Object.entries(FETCH_ALLOWLIST).filter(([, mode]) => mode === 'token-post');
    expect(tokenFiles).toHaveLength(1);
    for (const [rel] of tokenFiles) {
      const src = readFileSync(join(SRC_DIR, rel), 'utf8');
      // Its fetch call carries an invariant:allow marker, so count call sites directly.
      const calls = src.split('\n').filter((line) => /\bfetch\s*\(/.test(line));
      expect(calls).toHaveLength(1);
      expect(src).toContain('/services/oauth2/token');
    }
  });

  it('scopes the cloudflare-api entry to one fetch call that can only reach the Cloudflare API', () => {
    const entries = Object.entries(FETCH_ALLOWLIST).filter(([, mode]) => mode === 'cloudflare-api');
    expect(entries).toHaveLength(1);
    const [rel] = entries[0];
    expect(rel.startsWith('cloudflare/')).toBe(true);
    const src = readFileSync(join(SRC_DIR, rel), 'utf8');
    const lines = src.split('\n');
    // The injected fetch is called as this.doFetch; no other call to fetch may exist.
    expect(lines.filter((l) => /(?<![.\w])fetch\s*\(/.test(l))).toEqual([]);
    expect(lines.filter((l) => /\bdoFetch\s*\(/.test(l) && !/^\s*(?:\/\/|\*)/.test(l))).toHaveLength(1);
    // Its URL is the fixed base plus a path, and that base is the only URL in the file.
    expect(src).toContain("const BASE_URL = 'https://api.cloudflare.com/client/v4';");
    expect(src).toMatch(/this\.doFetch\(`\$\{BASE_URL\}\$\{path\}`,/);
    expect(src.match(/https?:\/\//g)).toHaveLength(1);
    expect(src).not.toMatch(/\/services\/|\/sobjects|\.salesforce\.com|\.force\.com/i);
  });

  it('has no invariant:allow-suppressed fetch call or write verb outside the token exchange', () => {
    // Both scans above skip lines carrying invariant:allow, so a second file copying the
    // token exchange's two comments would pass them. Look at exactly those suppressed lines.
    const writeVerb = /method\s*:\s*['"`](?:POST|PUT|PATCH|DELETE)/i;
    const suppressed: string[] = [];
    for (const file of collectSourceFiles(SRC_DIR)) {
      const rel = relative(SRC_DIR, file).split('\\').join('/');
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line) => {
          if (line.includes('invariant:allow') && (/\bfetch\s*\(/.test(line) || writeVerb.test(line))) {
            suppressed.push(rel);
          }
        });
    }
    // The fetch( line and the method: 'POST' line, both in the token exchange.
    expect(suppressed).toEqual(['api/fetch/jwtBearer.ts', 'api/fetch/jwtBearer.ts']);
  });

  it('keeps get-only entries that exist free of non-GET methods', () => {
    for (const [rel, mode] of Object.entries(FETCH_ALLOWLIST)) {
      const file = join(SRC_DIR, rel);
      if (mode === 'get-only' && existsSync(file)) {
        expect(fetchUsesNonGetMethod(file)).toBe(false);
      }
    }
  });
});
