import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  NETWORK_EGRESS_RULES,
  collectSourceFiles,
  findInvariantViolations,
  formatViolations,
} from '../../../src/testing/invariants.js';

/**
 * Network-egress invariant guard for @cclabsnz/sf-core.
 *
 * The stated promise is local-first: the only network destinations are the Salesforce org
 * the operator authenticated against, or an object-storage endpoint the caller passes
 * explicitly (plus api.cloudflare.com, from src/cloudflare/ only, for guided R2 setup). No telemetry, no analytics, no LLM calls — and no
 * remote assets in generated reports, which carry sensitive findings and are routinely
 * opened offline or on locked-down analyst machines.
 *
 * This is the guard that would have caught the CDN-hosted Chart.js and Google Fonts
 * references that previously shipped in the HTML renderers.
 */

const SRC_DIR = join(process.cwd(), 'src');

describe('network-egress invariant (core)', () => {
  it('makes no network calls beyond the org or an explicitly passed object-storage endpoint', () => {
    const violations = findInvariantViolations(SRC_DIR, NETWORK_EGRESS_RULES);
    if (violations.length > 0) {
      throw new Error(
        'Network-egress invariant violated — the following would contact a third party:\n' +
          formatViolations(violations) +
          '\n\nThese tools are local-first: the only permitted destinations are the org the ' +
          'operator authenticated against or an object-storage endpoint the caller passes explicitly, ' +
          'and generated reports must be fully self-contained. ' +
          'If this is a false positive, add an `// invariant:allow` comment on the line after review.',
      );
    }
  });

  it('names api.cloudflare.com only under src/cloudflare/', () => {
    const offenders = collectSourceFiles(SRC_DIR)
      .map((f) => relative(SRC_DIR, f).split('\\').join('/'))
      .filter((rel) => !rel.startsWith('cloudflare/'))
      // Exact token comparison, not a substring or regex search: this scans source text, not URLs.
      .filter((rel) => readFileSync(join(SRC_DIR, rel), 'utf8').split(/[^A-Za-z0-9.-]+/).some((token) => token === 'api.cloudflare.com'));
    expect(offenders).toEqual([]);
  });
});
