# Changelog

All notable changes to `@cclabsnz/sf-core` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) loosely, and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each released entry mirrors the [GitHub Release](https://github.com/cclabsnz/sf-core/releases)
for that tag, which is the canonical published note and carries the provenance attestation and
CycloneDX SBOM for the build.

## [Unreleased]

## [0.14.0] — 2026-11-29

### Added

- **`@cclabsnz/sf-core/cloudflare`: a Cloudflare client for guided R2 setup.** `createCloudflareClient(token)`
  verifies an account-owned API token, lists accounts, checks that R2 is enabled, gets or creates a
  bucket (EU and other jurisdictions included), merges object lock rules without dropping existing
  ones, and creates and deletes a bucket-scoped API token. Permission groups are looked up by name,
  and the S3 key pair is derived from the new token (`deriveR2Credentials`). `r2Endpoint(accountId, jurisdiction)`
  gives the S3 endpoint. Failures raise `CloudflareApiError` (`status`, `code`, and `missingPermission`
  when Cloudflare names one) or `R2NotEnabledError`; the token never appears in an error.
  `@cclabsnz/sf-core/cloudflare/testing` exports `MemoryCloudflareClient` for tests.
- **`createS3ObjectStore` accepts explicit `credentials`** (`{ accessKeyId, secretAccessKey }`), for a
  bucket-scoped R2 key. They are redacted from errors like the environment credentials.

### Changed

- `putIfAbsent` returns `false` when R2 answers 409 `ObjectLockedByBucketPolicy`, as it does for 412.
  A lock rule only covers objects that already exist, so this means "already exists".

## [0.13.0] — 2026-11-27

### Added

- **`@cclabsnz/sf-core/storage`: an S3-compatible `ObjectStore`.** `createS3ObjectStore` connects to
  AWS S3, Cloudflare R2 or MinIO with whole-object `get`, `put`, create-only `putIfAbsent`
  (`If-None-Match: *`) and paged `list`. `resolveS3Endpoint`, `parseS3Uri`, `BucketMissingError`
  and `StorageAccessDeniedError` come with it, and credential values are redacted from every
  error it raises. `@aws-sdk/client-s3` is an optional peer, loaded only when a store is created.
  `@cclabsnz/sf-core/storage/testing` exports `MemoryObjectStore` for tests.
  `s3Host(bucket, endpoint)` names the host the client actually contacts (`<bucket>.s3.<region>.amazonaws.com`
  for AWS, or path-style `s3.<region>.amazonaws.com` for bucket names that are not one DNS label;
  the endpoint's host for a custom endpoint), so tools can list network destinations truthfully.
  Redaction covers credential values set in the environment (`AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`) only.
- **Chunked, streaming encryption: version 2 of the `SFEB` format.** `createEncryptStream` and
  `createDecryptStream` are Node `Transform`s that encrypt and decrypt a file of any size while
  holding at most one chunk (64 KiB by default) in memory. Each chunk is sealed with AES-256-GCM
  under the STREAM construction, so reordered, repeated, dropped or appended chunks, and a file
  cut at a chunk boundary, all fail with `DecryptionError`. The header carries the scrypt
  parameters and chunk size, both bounded before any key is derived. A stream refuses a version 1
  input over 64 MiB rather than buffering it whole.
- `ENCRYPTED_PREFIX`, the 4-byte `SFEB` prefix shared by every format version.

### Changed

- `decryptWithPassphrase` and `createDecryptStream` read both versions; version 1 files are
  unchanged and still readable. `isEncryptedBuffer` now also recognises version 2, and an
  unknown version fails as "Unsupported SFEB format version N" instead of "not in recognized SFEB
  encrypted format".
- **A header's scrypt settings are bounded together, not only one by one**, for both versions:
  at most 256 MiB of memory (128·N·r) and four times the default's work (N·r·p). Settings that
  passed each per-field limit could still demand about 12 s of blocking work or more than 1 GiB
  per file. A key-derivation failure is now a `DecryptionError`, never a `RangeError`. Files
  written with the defaults are unaffected.

## [0.12.0] — 2026-10-23

### Breaking

- **`ApiError.statusCode` is now optional** (`number | undefined`). jsforce keeps no HTTP status
  for a JSON error body, so errors from the `Connection` clients carry none.
- **`Connection`-path errors are now `SalesforceApiError`, not jsforce's `HttpApiError`.** The
  details move from `err.data` to `err.details`, and `err instanceof HttpApiError` is now false.
  `err.name` and `err.errorCode` are unchanged, and the original jsforce error is kept as
  `err.cause`.
- **`queryAll` no longer honours `maxQueryLimit` or `SF_ORG_MAX_QUERY_LIMIT`.** It pages to
  completion and throws `QUERY_TOO_LARGE` past a page cap (default 200 pages, child
  relationship pages included) instead of truncating. Set the cap with `{ maxPages }` as the
  second constructor argument of `SoqlClientImpl`, `ToolingClientImpl`, `FetchSoqlClient` and
  `FetchToolingClient`, or `maxPages` on `createFetchClients`.
- **`RestClientImpl.getRawToFile` throws an `ApiError`** (built from the response, or
  `EMPTY_BODY` when there is no body) instead of a plain "Download failed" `Error`.
- **An error response with no Salesforce code is `ERROR_HTTP_<status>`**, with the raw body as
  the message, and an array of more than one error is `MULTIPLE_API_ERRORS`, exactly as jsforce
  reports them. Both transports now raise the same code for the same response.

### Added

- **Fetch transport and `@cclabsnz/sf-core/fetch`.** `createFetchClients`, `FetchTransport`,
  `FetchSoqlClient`, `FetchToolingClient`, `FetchRestClient`, `jwtBearerToken` and `pemSigner`:
  the same `SoqlClient`, `ToolingClient` and `RestClient` interfaces over global `fetch`, with a
  JWT bearer login, for hosts that cannot carry `@salesforce/core`. The entry point reaches
  neither `@salesforce/core` nor jsforce. The only non-GET request is the OAuth token exchange,
  in one file. `loginUrl` and the returned `instance_url` must be https. Concurrent requests
  that hit an expired token share one re-authentication.
- `SalesforceApiError`, `PagingOptions`, and a shared paging helper used by both transports.

### Fixed

- **`isApiError` now accepts real Salesforce errors.** jsforce's `HttpApiError` carries
  `errorCode` but no `statusCode`, so every real org error failed the check and consumers that
  classify degradations never matched one. Errors from the `Connection` clients are now wrapped
  as `SalesforceApiError`.
- **`SoqlClientImpl.queryAll` no longer truncates at 10,000 records.** It followed
  `autoFetchQuery`, which stops at the configured cap with only a warning.
- **`ToolingClientImpl.query` no longer stops silently after 200 pages.** Both clients now throw
  `QUERY_TOO_LARGE` instead of returning a partial result.
- **Child relationship (subquery) results are complete.** A subquery field that carries its own
  `nextRecordsUrl` is followed to the end on both transports, as `autoFetchQuery` used to do.
- **`classifyEventLogAccessError` reads only `errorCode`**, so an org error classifies the same
  way whichever transport raised it. `ERROR_HTTP_403` is `no-permission`; `ERROR_HTTP_404` and
  `ERROR_HTTP_400` are `not-enabled`.

### Changed

- `@salesforce/core` is now an optional peer dependency.

## [0.11.0] — 2026-10-16

### Added

- **`soql` tagged template** and binders `soqlId`, `soqlIds`, `soqlDate`, `soqlString`, `soqlLike`,
  `soqlRaw`, `escapeSoqlString`, `escapeSoqlLike`. Strings are always quoted and escaped; nothing
  is inferred from a value's shape. A placeholder inside template-supplied quotes is escaped
  without re-quoting, and only a string may go there. `undefined`, exponent-form numbers and an
  unterminated literal are errors (`SoqlBindError`).
- **`chunkApexBody` and `testApexPattern`**, which run a pattern window by window over large Apex
  bodies. This caps polynomial backtracking; it does not make an exponential pattern safe.
  Matches longer than the overlap that straddle a window boundary are missed.
- **`ApexClassBody.symbolTable`**, for checks that can use a class's compiled SymbolTable.
- **`encryptWithPassphrase`, `decryptWithPassphrase`, `isEncryptedBuffer`, `DecryptionError`,
  `ENCRYPTED_MAGIC`**: AES-256-GCM encryption at rest with a scrypt key (N=2^15, r=8, p=3). The
  scrypt parameters are stored in an authenticated header, and out-of-range values are refused
  before any key derivation.

## [0.10.0] — 2026-10-15

### Added

- **`secureFs`, `SECURE_DIR_MODE`, `SECURE_FILE_MODE`.** Writes that create directories 0700 and
  files 0600, for local stores that hold org data. `ensureSecureDir` also tightens a store root
  that already exists; `mkdir` leaves an existing directory alone, since callers pass it
  user-chosen output folders. The event baseline store and `getRawToFile` now write through it.
- **`SECURE_FS_RULES`**, an invariant that fails a package's build on a raw filesystem write
  outside `secureFs`, including bare calls through a named import from `node:fs`.
- **`STRICT_CSP_META` and `INTERACTIVE_CSP_META`**, Content-Security-Policy meta tags for rendered
  reports. Both forbid all network egress; the interactive one allows inline script.

### Changed

- **`esc()` escapes single quotes** (`'` → `&#39;`) and returns `''` for `null` or `undefined`.
  Rendered HTML containing `'` changes, so consumer snapshot tests may need updating.

## [0.9.0] — 2026-10-12

### Changed

- **The `integration` node kind is owned by sf-orgintel, not sf-orgviz.** An external system an
  org calls is found where the call is made: Apex callouts, and Named Credential, Remote Site and
  Integration Procedure hops. sf-orgintel's anatomy reads those; sf-orgviz extraction never
  emitted an `integration` node. `mergeGraphs` now refuses an sf-orgviz fragment emitting one
  (`GRAPH_MERGE_KIND_NOT_OWNED`) and accepts an sf-orgintel fragment that does. Both producers
  must merge on sf-core 0.9.0 or later, since ownership is checked by the merging side.

## [0.8.0] — 2026-10-11

### Added

- **`classifyObject(name, facts, targets)`** decides an object's role (`entity`, `companion`,
  `actor`, `qualifier`, `setup`, `configuration`, `event`, `external`, `reference` or
  `unclassified`) from platform evidence: `describeGlobal`'s `associateParentEntity`, layout and
  trigger capability, custom-setting status, the internal sharing model, the system fields'
  targets, and whether production automation only reads it. It never recognises an object by name,
  every decision carries its evidence, and an object whose facts were not read is `unclassified`
  rather than defaulted. Exports `ObjectRole`, `ObjectFacts`, `PlatformTargets` and
  `ObjectRoleDecision`. Specified in sf-orgintel `docs/OBJECT_ROLES_SPEC.md`.

### Deprecated

- **`roleOf`** recognises objects by name and calls everything else business. Use
  `classifyObject`. It stays for one minor version so the two tools that call it can migrate
  together.

## [0.7.0] — 2026-09-22

### Added

- **An activity engine for classifying and tracing one actor's API calls across a Salesforce
  org.** Exported from the package root: `parseCsv` and `normalise` turn EventLogFile rows
  (`ApiTotalUsage`, `RestApi`, `CompositeApiSubrequest`, `API`, `Login`) into a common
  `ActivityEvent` shape; `classify` labels each one read, write, destructive, control or
  unknown; `decomposeComposite` joins composite parents to their subrequests on `REQUEST_ID`
  and marks a resolved parent with `decomposedInto` so it is never mistaken for a genuinely
  unclassifiable event; `sessionise` and `segmentCycles` group events into runs and
  caller-delimited cycles; `flagOutliers` and `median` find anomalies on median and MAD rather
  than mean and standard deviation, so one extreme value cannot hide itself; and `discoverMotif`
  recovers an actor's dominant repeating sequence from the tail of transitions that depart from
  it. Pure — no filesystem, no org, no clock — and the reason: every function in `src/activity/`
  is unit-tested with none of those, ahead of the `sf-trace` plugin that will consume it.

## [0.6.0] — 2026-09-10

### Added

- **Three node kinds for the things `intel anatomy` collects**: `site` (a channel an org
  publishes), `product` (mined from component name prefixes) and `ssoConfig` (an identity
  provider). All three are owned by `orgintel` and sit on the `landscape` layer.

  That combination is the point. `landscape` is otherwise `sf-orgviz`'s territory, and a layer
  is not what ownership is keyed on — a kind is. Deciding it that way in 0.5.0 is what lets a
  second tool contribute to a layer the first one dominates without either emitting the other's
  entities, and this is the first release where that flexibility is actually spent. A merge
  rejects a fragment emitting a kind it does not own, and `layerOfKind`/`levelOfKind` read from
  `GRAPH_KIND_TABLE`, so nothing could emit these until they were declared here.

## [0.5.1] — 2026-09-09

### Fixed

- **The unsupported-schema-version finding offered a remedy that does not exist.** Its `fix` read
  "Re-extract the graph with this version of the tool, or run the migration to 1.2.0", and no
  migration was ever written — `docs/` in the consuming repo explicitly declines to write one. A
  reader hitting it went looking for a command that is not there, unsure whether they had missed a
  step or the tool was wrong.

  It survived because it was unreachable. `SUPPORTED_GRAPH_SCHEMA_VERSION` was set once and never
  moved, so no document could disagree with it and the finding could not fire; 0.5.0's bump to
  `1.2.0` was the first thing that made it reachable, in the same release that first published it
  to a second consumer. The existing test asserted only that `fix` was non-empty, which is the
  letter of that field's contract — "a finding a reader cannot act on is a bug report" — and could
  not tell an action apart from a promise. A test now pins that the fix does not direct anyone to
  run a migration, while still allowing it to say that none exists, which is worth saying.

## [0.5.0] — 2026-09-09

**The canonical org graph, and a merge that refuses to state something false.**

### Added

- **The canonical org graph.** `CanonicalGraph`, `GraphNode`/`GraphEdge`, `GRAPH_SCHEMA`,
  `validateGraph`, `GRAPH_KIND_TABLE` and the `GRAPH_RULES` codes, moved here from the
  `sf-orgviz` plugin that owned them. Two tools can now produce fragments of one schema without
  either depending on the other. `GRAPH_KIND_TABLE` declares which producer owns each node kind,
  so the split is enforced rather than documented — ownership is per kind and not per layer
  because node ids are `prefix.name`, which makes disjoint kinds the thing that actually keeps
  ids disjoint.
- **`mergeGraphs(fragments)`.** Unions fragments and refuses the merge when it would state
  something false: fragments from different orgs, fragments at different schema versions, one
  node id claimed twice, or a producer emitting a kind it does not own. A rejection returns no
  graph at all, because a partial merge that still looks like a complete picture is worse than
  none. `capturedAt` on a merged graph is the **oldest** fragment's — a merged picture is only as
  fresh as its stalest part, and taking the newest would let a fresh run make a stale one look
  current — and coverage is unioned, so a fact one producer could not read stays unread after
  merging with one that could.
- **Attribute contributions.** A producer may state a measurement about a node another producer
  owns, applied under the contributor's own namespace so that who asserted a value stays
  answerable and two producers writing one key cannot become a silent last-writer-wins. An
  unresolved contribution is reported rather than fatal: it means a fragment is missing, not that
  the graph is wrong.
- **`roleOf(objectName)`.** The seven-role Salesforce object classifier, ported from
  `sf-orgintel`, returning the already-published `ObjectLayer`. Renamed from `layerOf` on the way
  in, because this package also exports `layerOfKind`, which classifies on an entirely different
  axis.

### Changed

- `ajv` moved from a development dependency to a runtime one. The graph validator ships from here
  now, so consumers receive it transitively; this package previously declared no runtime
  dependencies at all. The existing `fast-uri@3` override, which exists because of ajv's own
  dependency chain, is unchanged.

## [0.4.0] — 2026-09-09

**Four missing Real-Time Event objects, and triage that matches what ships.**

Minor rather than patch: a consumer that changes nothing now captures four event
types it did not capture before, so output moves under it. The exported surface is
unchanged.

### Security

- `js-yaml` override raised to the first patched version, closing GHSA-5p4m-2wfm-xmqj
  (quadratic CPU consumption in `!!omap` resolution). The override already permitted the fix
  without requiring it, so the lockfile stayed on the vulnerable version: a caret that allows a
  patch is not a floor that forces one. Development-scope transitive dependency; nothing shipped
  to consumers was affected. (#8)
- `SECURITY.md` rewritten. It was `sf-audit`'s, copied verbatim: it described this package as a
  security audit plugin, named the wrong package throughout, and told reporters to run a CLI
  command that does not apply to a library. Private vulnerability reporting has also been enabled
  on the repository, which the policy had named as the preferred channel while it was switched
  off. (#9)
- `/.superpowers/` added to `.gitignore`. Execution ledgers quote live-org detail as a matter of
  course, and this repository is public. Nothing was ever tracked under that path. (#9)

### Fixed

- **Four Real-Time Event objects were missing from the catalog**, and had been since it was
  written: `LoginAnomalyEvent`, `UniversalAnomalyEvent`, `IdentityVerificationEvent` and
  `ApiPrtcPolicyChangeEvent`. All four were verified across eight orgs. `LoginAnomalyEvent` is
  the one that mattered — login anomaly is precisely the signal this catalog exists to retain.
  The 0.3.0 probe checked that every declared object behaved as declared and found nothing
  wrong; it never asked the inverse question. A missing entry raises no error anywhere, so the
  pull simply never asked for these objects and the manifest recorded no gap, leaving a
  consumer to read the silence as "this org had no such events" rather than "we did not look".
  Re-probing now runs in both directions. (#13)
- **A catalog invariant passed vacuously.** The test asserting that a directly-queryable object
  declares no `*Store` read `find(...)?.store`, which is `undefined` both for an entry with no
  Store and for an entry that is absent entirely — so it could not fail for a missing object,
  which is how `IdentityVerificationEvent` stayed missing. It now asserts the entry exists
  first. (#13)
- **The Socket triage claimed something untrue of this package.** `socket.yml` stated that it
  "makes no outbound network call of its own". `src/api/RestClientImpl.ts` calls global
  `fetch` to stream an EventLogFile download, which is why Socket reports network access and
  records `net: true`. The surrounding sentences were right about the destination, so the
  claim read as true while the sentence carrying it was false — the worst shape for a
  statement a reviewer is invited to verify. It now says what the call is: one `fetch`, to
  the instance URL of an org the caller already authenticated against, on the caller's own
  session. The OFL-1.1 licence alert, previously unanswered, is answered in the same place:
  it describes the bundled fonts, not the code, which stays Apache-2.0. Neither rule is
  suppressed. (#15)

### Added

- `CONTRIBUTING.md` and this changelog.
- `docs/RELEASE_TRACKING.md`: what a Salesforce release does and does not require of this
  package, the per-release checklist, and a record of each release assessed. Winter '27
  (API v68.0) is assessed and changes nothing here — no API version is pinned anywhere in
  `src/`, so the release is inert for this package. The catalog re-probe against a v68.0
  preview org remains open, and is recorded there as outstanding rather than assumed. (#13)
- README: an **Event capture** row in the capability table, which had no entry for `src/events/`
  despite it being the largest module and fully exported; the Real-Time Event base/`*Store`
  split added to the list of platform behaviours; and a statement of where the contract-test
  guarantee stops — a test can refuse a wrong read, but it cannot notice an object the catalog
  never lists. (#13)

## [0.3.0] — 2026-08-04

**Capture integrity, verified RTE catalog.**

### Fixed

- **The Real-Time Event catalog was wrong in both directions**, because it rested on a naming
  convention rather than on the platform. Probing five orgs settled it; one org would not have.
  A store that could not be read was also reported as a store containing nothing, which
  manufactured false coverage gaps on every quiet hour. (#3)

### Security

- **Presence on disk now means complete.** Captures are written atomically, so a partial file is
  never mistaken for a finished one. (#4)
- **Paths built from org data are confined.** `EventType`, object names, org ids and file ids all
  arrive from query results and were joined straight into a filesystem path. Each is now reduced
  to a single safe segment, so a value like `../../..` cannot place captured evidence outside the
  store. (#4)

## [0.2.0] — 2026-08-03

**Hourly EventLogFile and Real-Time Event capture.** Adds the event baseline store and the
hourly capture path that dependants build on.

## [0.1.x]

Initial internal releases: API clients, org context, findings model and report rendering.

[Unreleased]: https://github.com/cclabsnz/sf-core/compare/v0.13.0...HEAD
[0.13.0]: https://github.com/cclabsnz/sf-core/releases/tag/v0.13.0
[0.4.0]: https://github.com/cclabsnz/sf-core/releases/tag/v0.4.0
[0.3.0]: https://github.com/cclabsnz/sf-core/releases/tag/v0.3.0
[0.2.0]: https://github.com/cclabsnz/sf-core/releases/tag/v0.2.0
