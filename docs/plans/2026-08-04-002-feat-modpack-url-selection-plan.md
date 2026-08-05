---
title: "feat: Simplify modpack selection with URL or search"
type: feat
status: completed
date: 2026-08-04
deepened: 2026-08-04
---

# Simplify Modpack Selection with URL or Search

## Overview

Remove the requirement to choose Modrinth, CurseForge, or FTB before starting
modpack setup. The shard creation page will offer one Minecraft Modpack path:
users can paste a supported project URL or open the existing aggregate modpack
search page. A URL determines the provider automatically, then the existing
exact-release picker is reused. Search results remain source-aware and only ask
for a source when one pack is available from more than one supported provider.

The current Modpack Index discovery and provider-specific release flow remains
the foundation; this plan changes the entry point and URL handoff rather than
rebuilding catalog discovery.

---

## Problem Frame

`src/routes/shards/new/+page.svelte` currently exposes three separate modpack
drivers, while CurseForge and FTB also expose provider-specific manual fields.
That makes users understand Worldweaver's internal driver choice before they can
choose a pack. The existing search page already knows how to display supported
sources and load exact releases, so the first step should route users into that
flow instead of duplicating provider choices.

The new URL path must be narrow and safe: inspect the hostname and pathname,
resolve the project through the fixed provider APIs, and never fetch arbitrary
user-supplied URLs as HTML. Provider IDs and exact version IDs must continue to
be the values passed to the existing creation and verification flow.

---

## Requirements Trace

- R1. The initial modpack flow does not require a provider/platform selection.
- R2. A supported project URL resolves its provider and pack, then opens the
  existing exact-release selection flow.
- R3. Users can open the existing modpack search page without choosing a
  provider first; aggregate search remains the default.
- R4. The UI visibly explains accepted URL shapes and supported install
  platforms: Modrinth, CurseForge, and Feed The Beast (FTB).
- R5. Search results may still require a source choice only when a single pack
  has multiple install sources; this is a per-pack release decision, not a
  global setup choice.
- R6. Existing provider-native IDs, exact-version verification, drivers, and
  manifests remain unchanged after the new handoff.
- R7. Invalid, unsupported, ambiguous, or unavailable URL inputs produce
  safe, actionable errors without SSRF, upstream payload, or stack-trace
  leakage.
- R8. The production-built server proves the URL, search, release, and create
  paths with controlled upstream fixtures.

---

## Scope Boundaries

- Do not scrape arbitrary website HTML or follow user-controlled outbound
  URLs; only parse recognized HTTPS host/path patterns and call fixed catalog
  APIs.
- Do not add a new dependency or a custom tooltip system. Use the existing
  `FieldDescription`/semantic form patterns with always-visible help text; a
  native `title` hint is optional, not the only source of instructions.
- Do not accept Modpack Index URLs as install URLs in this pass. Modpack Index is
  the discovery source, not an install provider; users can use the search path.
- Do not promise direct download URLs, launcher URLs, or arbitrary version/file
  URLs. v1 accepts project-page URLs and lets the existing release picker choose
  an exact installable version.
- Do not change provider adapter installation behavior, Docker driver contracts,
  persisted manifest fields, or update semantics.
- Keep the existing search and versions route URLs for compatibility; add only
  the smallest URL-resolution route needed by the new entry point.
- Keep provider-specific manual ID/slug fields out of the primary UI. Existing
  server-side fields remain available to the installation contracts unless
  implementation proves they can be safely removed without compatibility cost.

---

## Context & Research

### Relevant Code and Patterns

- `src/routes/shards/new/+page.svelte` currently selects a concrete driver and
  renders separate Modrinth, CurseForge, and FTB controls.
- `src/routes/shards/new/+page.server.ts` verifies provider versions, maps
  driver/platform values, and calls `createShardUseCase`.
- `src/routes/shards/new/modpacks/+page.svelte` already owns normalized result
  cards, source selection, release loading, stale-request cancellation, and
  the handoff into shard creation.
- `src/routes/shards/new/modrinth/versions/+server.ts` is provider-neutral in
  behavior despite its legacy path and already returns normalized release DTOs.
- `src/lib/server/contracts/catalog.ts` exposes the existing provider-neutral
  search/version operations; reuse it instead of adding a second release model.
- `src/lib/server/adapters/catalogs/modrinth.ts`, `curseforge.ts`, and `ftb.ts`
  provide the fixed API boundaries and existing `searchPage`/`getVersions`
  operations needed for URL resolution.
- `src/lib/server/use-cases/modpacks/search.ts` and
  `src/lib/server/adapters/catalogs/modpack-index.ts` already separate canonical
  discovery from provider-specific release lookup.
- `src/lib/server/composition.ts` is the composition root for catalog services.
- `tests/unit/adapters/catalogs.test.ts`,
  `tests/unit/adapters/modrinth.test.ts`, and
  `tests/integration/smoke.test.ts` provide the existing fetch-fixture and
  production-server verification patterns.
- Existing plans under `docs/plans/` establish the invariant that Modpack Index
  IDs must never be passed or persisted as provider project IDs.

### External References

- [Modrinth Get a project](https://docs.modrinth.com/api/operations/getproject/)
  and the documented site shape `https://modrinth.com/modpack/<slug>`.
- [CurseForge Minecraft search](https://www.curseforge.com/minecraft/search?class=modpacks)
  and the established project shape
  `https://www.curseforge.com/minecraft/modpacks/<slug>`.
- The existing Modpack Index adapter and fixtures document the supported FTB
  source shape `https://www.feed-the-beast.com/modpacks/<id>_<slug>`.

### Institutional Learnings

- Separate discovery from release providers; never treat a Modpack Index ID as
  a provider ID.
- Parse external URLs narrowly and reject malformed inputs instead of guessing.
- Use production-server integration tests with local fake upstreams for route
  changes; do not rely on Vite SSR dev behavior or live third-party APIs.
- Reuse the existing shadcn-svelte semantic form components, labels, focus
  states, live regions, and safe external-link attributes.

---

## Key Technical Decisions

- **Use one synthetic UI mode, not a new installation driver.** Show
  `Minecraft Modpack` alongside Paper/Vanilla in the first selector, then map
  the resolved source to the existing concrete driver only at the route/create
  boundary. This removes the premature choice without duplicating Docker
  behavior or changing `DriverRegistry`.
- **Use consistent boundary terms.** `platform` is the stable serialized
  value (`modrinth`, `curseforge`, or `ftb`); “provider” means the external
  catalog/install service; “source” means one provider candidate on a result.
  The UI may say “supported platform,” but it must carry `modpackPlatform`
  explicitly at the handoff.
- **Parse URLs in one server-side use case.** A shared parser returns
  `{ platform, project reference }` for recognized host/path forms. The route
  calls provider catalogs through that use case; it does not fetch the pasted
  URL. This keeps validation, platform mapping, and error wording in one place.
- **Resolve a project before loading releases.** Modrinth and CurseForge URL
  slugs are resolved through their existing search/project API seams so the
  release picker receives provider IDs. FTB URLs carry a numeric pack ID and
  must be validated by `getVersions(id)` before returning a source. If a
  provider cannot resolve exactly one matching project, return an error rather
  than searching a different provider.
- **Reuse the current release dialog.** A successful URL resolution creates a
  single-source normalized result and feeds it into the existing picker. Search
  continues to show all available source candidates and only asks for a
  per-pack source when necessary.
- **Prefer visible help over a tooltip.** The URL field will show supported
  domains, one example per provider, and the CurseForge API-key requirement in
  `FieldDescription`. This remains accessible on touch devices and does not
  require a new UI component.
- **Keep the resolver route because resolution is asynchronous.** The picker
  already owns loading/error/retry state; a tiny GET route lets it reuse that
  state without serializing normalized results or provider IDs into a URL. The
  route accepts only the encoded URL input and returns the minimum result.
- **Keep provider filtering internal/defaulted to all.** The search page no
  longer makes platform tabs the first decision. Existing `platform` query
  support can remain for compatibility and fallback behavior, but the normal
  link opens aggregate search.

---

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review,
> not implementation specification. The implementing agent should treat it as
> context, not code to reproduce.

```mermaid
flowchart TB
    A[Create shard: Minecraft Modpack] --> B{Entry method}
    B -->|Supported project URL| C[URL parser and provider resolver]
    B -->|Search modpacks| D[Existing aggregate search page]
    C --> E[One normalized result with one known source]
    D --> F[Normalized result with available sources]
    E --> G[Existing provider versions route]
    F --> H{Multiple sources?}
    H -->|No| G
    H -->|Yes| I[Choose source for this pack]
    I --> G
    G --> J[Choose exact release]
    J --> K[Create form with provider-native IDs]
    K --> L[Existing provider verification and shard creation]
```

### Supported URL contract (v1)

| Provider | Accepted project-page shape | Parsed reference | Notes |
|---|---|---|---|
| Modrinth | `https://modrinth.com/modpack/<slug>` | project slug | `www` host variant and trailing slash may be accepted |
| CurseForge | `https://www.curseforge.com/minecraft/modpacks/<slug>` | project slug | URL resolution and installation require `CF_API_KEY` |
| FTB | `https://www.feed-the-beast.com/modpacks/<id>_<slug>` | numeric pack ID | Keep the numeric extraction narrow; do not guess from arbitrary paths |

The help copy should show these shapes in shortened examples and say that the
user should paste the project page URL, not a launcher or direct-download URL.

The handoff is intentionally small and explicit: the creation page navigates to
`/shards/new/modpacks?url=<encoded-project-url>`. The picker calls
`GET /shards/new/modpacks/resolve?url=<encoded-project-url>`. A successful
response contains the minimum picker payload (`title` plus one validated
`installSources` entry); 400/502 responses contain only the existing safe
`error` and `message` fields. The resolved result stays in picker state rather
than being serialized into the URL.

---

## Implementation Units

- [x] U1. **Add safe modpack URL parsing and resolution**

**Goal:** Turn a supported project URL into one normalized provider source that
can use the existing release lookup path.

**Requirements:** R2, R4, R6, R7

**Dependencies:** None

**Files:**
- Create: `src/lib/server/use-cases/modpacks/resolve-url.ts`
- Create: `src/routes/shards/new/modpacks/resolve/+server.ts`
- Create: `tests/unit/use-cases/modpack-url.test.ts`
- Modify: `tests/unit/adapters/catalogs.test.ts` and/or `tests/unit/adapters/modrinth.test.ts` only if a provider-specific lookup seam must be added

**Approach:**
- Parse only absolute HTTPS URLs whose normalized hostname/path matches the
  three documented shapes. Ignore fragments and non-identity query parameters;
  reject unsupported hosts, wrong path prefixes, missing slugs/IDs, and direct
  download/launcher URLs with one safe validation error.
- Resolve Modrinth and CurseForge slugs through the existing catalog APIs and
  require an exact slug match before returning the provider project ID. Parse
  and validate the numeric FTB ID using the existing FTB source convention.
- Return only the minimum picker payload: a human-readable title and one
  validated `CatalogInstallSource` with platform, provider project ID, and
  project slug. Do not echo the pasted URL, canonical external URLs, raw
  descriptions, images, or upstream JSON from this resolver response.
- Keep fixed production API base URLs and existing timeout, response-size,
  User-Agent, API-key, and `WorldweaverError` handling. Test-only upstream
  overrides remain behind the existing test-mode seam.

**Patterns to follow:** `CatalogSearchResult`/`CatalogInstallSource`,
`fetchCatalogJson`, `ModpackIndexCatalog` URL validation, and the current
search route's safe `WorldweaverError` serialization.

**Test scenarios:**
- Happy path — Modrinth project URL resolves to a Modrinth source with the
  provider project ID and slug.
- Happy path — CurseForge project URL resolves only when the provider search
  returns an exact slug match and preserves the numeric project ID.
- Happy path — FTB URL extracts the numeric pack ID, validates it through
  `FtbCatalog.getVersions`, and returns an FTB source.
- Edge case — `www` variants, trailing slashes, URL fragments, and harmless
  query strings do not change the resolved project identity.
- Edge case — zero or multiple exact provider slug matches is treated as an
  unresolved/ambiguous URL; no arbitrary result is selected.
- Error path — malformed URL, unsupported host, wrong path, direct download
  URL, or missing FTB numeric ID returns `VALIDATION_FAILED`.
- Error path — provider unavailable or missing CurseForge key returns a safe
  catalog error and never falls back to another provider.
- Error path — resolver output never includes an unvalidated user URL for an
  external link or provider identifier.

**Verification:** The resolver has one table-driven parser seam, never performs
arbitrary URL fetching, and returns IDs that the existing versions route can
pass to provider catalogs.

---

- [x] U2. **Replace provider-first creation with one modpack mode**

**Goal:** Let the shard creation page present a single Minecraft Modpack choice
with URL and search entry points, while preserving Paper/Vanilla setup.

**Requirements:** R1, R4, R6, R7

**Dependencies:** U1

**Files:**
- Modify: `src/routes/shards/new/+page.server.ts`
- Modify: `src/routes/shards/new/+page.svelte`
- Modify: `tests/integration/smoke.test.ts`

**Approach:**
- Replace the three concrete modpack options in the visible selector with one
  `Minecraft Modpack` mode. Keep the existing concrete drivers registered and
  unchanged; the route maps the resolved `modpackPlatform` to the actual driver
  immediately before version verification and `createShardUseCase`.
- Add a labeled URL field with a `Use URL` action that navigates to the
  explicit picker handoff contract above, plus a visible `Search modpacks
  instead` link to `/shards/new/modpacks` with aggregate search as the default.
- Show the supported platform list and URL examples in always-visible,
  `aria-describedby`-linked help: Modrinth, CurseForge, and FTB. State that
  CurseForge search/install needs `CF_API_KEY`.
- Define the URL state transitions: an empty URL disables the action and an
  obviously invalid value stays on the page; submitting navigates to the
  picker handoff; the picker announces resolving, success opens the release
  dialog with the source known, and failure announces the safe error while
  leaving the URL context and search link available. Changing the URL clears
  prior resolved-pack state. Stack the input and action on narrow screens.
- Once a source/release is selected, keep the current selected-pack summary,
  hidden provider IDs, memory/CPU/port controls, and create action. Include the
  selected source explicitly so generic UI mode cannot silently default to
  Modrinth.
- Remove provider-specific manual slug/ID fields from the main UI; leave the
  backend contract fields intact unless implementation discovers a compatibility
  consumer that requires them.
- Fail closed if the generic mode submits without a resolved source, project ID,
  and exact version. Preserve the current verification that the chosen version
  belongs to the chosen provider pack.

**Patterns to follow:** Existing `Field.FieldDescription` layout, selected-pack
summary, `load` query-to-state mapping, and route-level `WorldweaverError`
handling.

**Test scenarios:**
- Happy path — the creation page renders one Minecraft Modpack option, URL
  action, search link, supported-platform disclosure, and no provider chooser.
- Happy path — a resolved selected release submits generic modpack mode and the
  route maps it to the correct concrete driver with provider-native IDs.
- Error path — generic modpack submission without source/project/version is
  rejected before any shard is written.
- Error path — a selected version from the wrong provider/project remains
  rejected by the existing verification path.
- Regression — Paper and Vanilla creation forms render and submit with their
  existing driver behavior.
- Accessibility — URL input has an explicit label, help is visible to screen
  readers, actions have unique names, and error/loading states are announced.

**Verification:** A user can enter the modpack flow without knowing a provider
name, while non-modpack server creation and fail-closed provider verification
remain unchanged.

---

- [x] U3. **Reuse search page for URL handoff and source selection**

**Goal:** Make the existing search page the common release-picker surface for
both URL and search entry paths without requiring a global platform filter.

**Requirements:** R2, R3, R4, R5, R6, R7

**Dependencies:** U1, U2

**Files:**
- Modify: `src/routes/shards/new/modpacks/+page.svelte`
- Modify: `src/routes/shards/new/modrinth/versions/+server.ts` only if the
  resolved-source DTO needs a small validation/compatibility adjustment
- Modify: `src/routes/shards/new/+page.svelte` only if the handoff state needs
  shared selected-pack fields

**Approach:**
- Read the `url` query only as input to the resolver route above; keep the
  normalized result in local picker state. Auto-load one resolved result. For
  URL entry, show the known provider as read-only context and open the existing
  release dialog without a second platform decision.
- Open normal search with `platform=all`, retain the existing platform tabs as
  optional filters for users who want them, and keep source badges on each
  result. The tabs are no longer a required first step.
- For a one-source aggregate result, show a read-only provider badge and load
  releases. For a multi-source result, show the labeled source select and
  require a choice. For a URL result, never render an editable source select.
- Preserve request abort/generation guards, pagination, retry/error states,
  Modpack Index attribution, and the existing provider-to-driver handoff. Add a
  URL-resolution controller/generation guard, a resolving live region, focus
  restoration to the URL field after failure, and clear state when the URL or
  entry mode changes.
- Add a compact supported-platform note near the search field so users who
  arrive directly on the page still know the supported install providers.

**Patterns to follow:** Current `chooseResult`, `chooseSource`, `loadVersions`,
`useVersion`, `AbortController` handling, semantic buttons, and the existing
`FieldDescription`/muted help copy.

**Test scenarios:**
- Happy path — URL context yields one source, opens release selection, and does
  not render a global platform-choice step.
- Happy path — aggregate search returns a multi-source pack and asks for the
  source only inside that pack's release dialog.
- Happy path — aggregate search result with one source auto-loads releases and
  hands off provider-native IDs.
- Edge case — navigating to the search page with no query defaults to all
  supported sources and shows the search affordance.
- Edge case — changing/retrying a URL resolution clears stale result/release
  state and cannot let an older request overwrite the current one.
- Edge case — a valid URL with zero or multiple exact provider matches shows a
  resolvable error, not a guessed pack; normal search remains available.
- Error path — unsupported URL or resolver outage shows an actionable error and
  leaves the URL field and normal search link available.
- Accessibility — source selection appears only for multi-source results;
  URL help is associated with the field, resolving/errors are announced, focus
  returns to the URL field after failure, result/release updates use the
  existing live-region behavior, and repeated pack actions have unique names.

**Verification:** URL entry and search entry converge on one release-selection
flow, and the only remaining source choice is scoped to an ambiguous multi-
source result.

---

- [x] U4. **Prove URL, search, and create integration paths**

**Goal:** Protect the end-to-end behavior in the production Bun server and keep
provider ID/version invariants covered.

**Requirements:** R2, R3, R6, R7, R8

**Dependencies:** U1, U2, U3

**Files:**
- Modify: `tests/integration/smoke.test.ts` or create
  `tests/integration/modpack-url.test.ts` if isolating the existing large smoke
  fixture is safer
- Modify: `tests/unit/adapters/catalogs.test.ts` and
  `tests/unit/adapters/modrinth.test.ts` if their fixtures need URL-resolution
  responses

**Approach:**
- Extend the existing local fake upstreams and production-built server setup;
  do not call live Modrinth, CurseForge, or FTB services in tests.
- Cover one URL from each supported provider, one unsupported/ambiguous URL,
  one resolver failure, normal aggregate search with a multi-source result, the
  release response, and a generic modpack POST that writes a manifest with
  provider-native source/version IDs.
- Assert the HTML exposes the URL help and supported-platform disclosure. Assert
  safe error responses do not contain upstream bodies, pasted URLs, API keys,
  or stack traces.
- Preserve existing smoke coverage for Modpack Index primary/fallback behavior,
  valid empty results, provider versions, and Paper/Vanilla paths.

**Test scenarios:**
- Integration — production server resolves a Modrinth URL and returns a source
  that loads the fixture release list.
- Integration — production server resolves a CurseForge URL using the configured
  fake API key and exact slug/project ID.
- Integration — production server resolves an FTB URL from its numeric path.
- Integration — unsupported URL returns 400 and does not call any upstream.
- Integration — URL provider failure returns a safe retryable error while normal
  search remains available.
- Integration — generic modpack POST succeeds only with the resolved provider
  source and exact version, and the resulting manifest contains no URL or
  Modpack Index ID.
- Regression — existing primary search/fallback and provider-release smoke tests
  still pass.

**Verification:** The production build serves the complete URL-or-search flow,
all required checks pass, and existing modpack installation behavior remains
provider-native and reproducible.

---

## System-Wide Impact

- **Interaction graph:** The creation page navigates with one encoded `url`
  query; the resolver route/use case maps URL → one provider source; the picker
  maps source → exact release; the existing create action maps source → concrete
  driver and verifies it.
- **Error propagation:** Parser/zero-or-multiple-match errors are 400 validation
  failures. Provider lookup failures use existing catalog error codes/status
  mapping. Browser responses expose safe `code`/`message` fields only; the
  resolver does not echo the pasted URL or upstream payload.
- **State lifecycle risks:** Switching between URL and search, or changing a
  resolved pack, must clear source, release, and hidden provider IDs. Existing
  abort/generation guards must cover URL resolution as well as release loading.
- **API surface parity:** Existing search/version route paths stay stable; the
  new resolver route is a small internal browser API. The create form keeps the
  existing provider fields and concrete driver contract after resolution.
- **Integration coverage:** Production-server tests must prove all three URL
  shapes, the aggregate search fallback, exact release lookup, generic-mode
  mapping, and manifest persistence.
- **Unchanged invariants:** No arbitrary user URL is fetched; Modpack Index IDs
  are never installation IDs; selected provider versions remain fail-closed;
  Paper/Vanilla and existing provider drivers remain available.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| URL variants differ across provider sites | Publish the exact accepted shapes in help; normalize only safe `www`/trailing-slash variants and reject the rest with a clear message. |
| CurseForge exposes a slug but release APIs need a numeric ID | Resolve the slug through the authenticated provider search/project seam and require an exact slug match before loading versions. |
| FTB website paths change | Keep the numeric-ID parser narrow, cover the current supported shape, and show that shape in help rather than claiming all FTB links work. |
| URL resolution becomes an SSRF surface | Parse hostname/path only; use fixed provider API base URLs; never fetch the pasted URL or render arbitrary non-HTTP(S) links. |
| Generic UI mode loses the selected provider | Carry `modpackPlatform` and provider project/version IDs explicitly; reject incomplete submissions before persistence. |
| Users expect a pasted version/download URL to auto-select a file | State project-page-only v1 behavior in help; defer direct file/version URL support until exact provider URL contracts are verified. |
| CurseForge URL lookup is unavailable without a key | Explain `CF_API_KEY` in the form and return the existing safe configuration error; do not silently switch providers. |
| Existing large smoke test becomes harder to maintain | Start by extending its controlled upstream fixture; split a focused integration file only if the fixture growth materially obscures coverage. |

---

## Open Questions

### Resolved During Planning

- **Must users still choose a source anywhere?** Only for a search result with
  multiple supported install sources. A pasted provider URL resolves that source
  automatically; one-source results show read-only source context.
- **Does URL input scrape the website?** No. It parses recognized URL identity
  and calls the corresponding fixed provider API.
- **Which platforms are supported?** Modrinth, CurseForge, and Feed The Beast
  (FTB), matching the existing registered modpack drivers and catalogs.
- **What does the user select after a project URL?** An exact installable release
  from the existing provider version picker. The project URL itself does not
  imply a release.
- **Should Modpack Index URLs be accepted?** No for v1; use the search entry
  point because Modpack Index is discovery-only.

### Deferred to Implementation

- Exact resolver helper names and whether the provider slug lookup lives as a
  small addition to a catalog adapter or as an orchestration helper over the
  existing `searchPage` operations.
- Whether direct version/file URL parsing can be added without widening the
  supported URL contract; it is intentionally not required for v1.
- Whether the existing smoke fixture should remain the integration home or be
  split after the first implementation pass shows its final size.

---

## Documentation / Operational Notes

- Keep the supported URL examples synchronized with the parser's accepted
  shapes; changing parser support without changing help is a user-facing bug.
- Mention the CurseForge API-key requirement near the supported-platform list,
  not only in a failure response.
- No new migration, cache, retry loop, or background job is needed. `ponytail:
  no URL-fetch/proxy layer or provider abstraction; add only if measured URL
  coverage or provider API drift makes the narrow resolver insufficient.`

---

## Sources & References

- `src/routes/shards/new/+page.svelte`
- `src/routes/shards/new/+page.server.ts`
- `src/routes/shards/new/modpacks/+page.svelte`
- `src/routes/shards/new/modrinth/versions/+server.ts`
- `src/lib/server/contracts/catalog.ts`
- `src/lib/server/use-cases/modpacks/search.ts`
- `src/lib/server/adapters/catalogs/modrinth.ts`
- `src/lib/server/adapters/catalogs/curseforge.ts`
- `src/lib/server/adapters/catalogs/ftb.ts`
- `src/lib/server/adapters/catalogs/modpack-index.ts`
- `src/lib/server/composition.ts`
- `tests/unit/adapters/modpack-index.test.ts`
- `tests/unit/adapters/catalogs.test.ts`
- `tests/unit/adapters/modrinth.test.ts`
- `tests/integration/smoke.test.ts`
- [Modrinth Get a project](https://docs.modrinth.com/api/operations/getproject/)
- [CurseForge Minecraft modpack search](https://www.curseforge.com/minecraft/search?class=modpacks)
