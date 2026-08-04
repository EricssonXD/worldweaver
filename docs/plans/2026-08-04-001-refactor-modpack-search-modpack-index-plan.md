---
title: Refactor modpack discovery around Modpack Index
type: refactor
status: active
date: 2026-08-04
---

# Refactor modpack discovery around Modpack Index

## Overview

Make Modpack Index (`https://www.modpackindex.com/api/v1`) the primary source for modpack discovery and metadata. Keep the existing Modrinth, CurseForge, and FTB adapters as narrowly-scoped fallbacks for discovery failures and as the authoritative release/version resolvers required to install an exact modpack version.

The existing route and picker can remain in place, but the search result contract must stop treating each provider response as the canonical pack. Modpack Index returns one aggregate pack with zero or more installable source links; the UI should display that pack once and choose a source only when the user moves on to release selection.

## Problem Frame

Today `/shards/new/modpacks` searches the selected provider APIs concurrently through `src/routes/shards/new/modrinth/search/+server.ts`. Each adapter returns a provider-specific result, so the same pack can appear multiple times and source metadata is lost. The picker then assumes every result has exactly one platform/project ID.

The uploaded Modpack Index OpenAPI contract and live response establish a better discovery model:

- `GET /modpacks?name=<query>&limit=<n>&page=<n>` is typo-tolerant, relevance-ranked, and returns aggregate modpack records.
- Records include Modrinth, CurseForge, and Feed The Beast links/identifiers when available, plus Minecraft-version metadata.
- `GET /modpack/{id}` provides richer detail, but there is no Modpack Index release/version endpoint.
- Requests require a descriptive `User-Agent`; the documented limit is 3,600 requests/hour.

Therefore “single source of truth” applies to discovery, canonical names, descriptions, images, source availability, and Minecraft-version metadata. Exact release IDs and download/install verification must continue to use the selected source adapter because Modpack Index does not expose those releases.

## Requirements Trace

- R1. Search Modpack Index first for every modpack discovery request.
- R2. Fall back to the existing provider APIs only when the Modpack Index request fails operationally or returns an unusable response; a valid empty result must not trigger fallback.
- R3. Normalize aggregate Modpack Index records into one selectable pack with all supported install sources preserved.
- R4. Preserve the current `all`, Modrinth, CurseForge, and FTB picker filters and exact-release selection flow.
- R5. Keep provider APIs for release listing and final selected-version verification.
- R6. Preserve pagination, query validation, partial-provider error reporting, and the current HTTP route shape unless a contract change is required for source selection.
- R7. Respect Modpack Index usage requirements, send a descriptive user agent, and provide source attribution when the canonical page URL is available.
- R8. Add unit coverage for normalization/fallback rules and a production-server integration test proving primary and fallback paths.

## Scope Boundaries

- Do not bulk-sync or cache the Modpack Index catalog; search remains request-driven and bounded by the API’s documented result cap.
- Do not invent a Modpack Index release API or remove the existing provider version adapters.
- Do not change Docker driver environment contracts, manifests, update semantics, or exact-version verification beyond adapting the selected source metadata.
- Do not add authentication or a new dependency for Modpack Index; the API is unauthenticated JSON over HTTPS.
- Do not rename the legacy `/shards/new/modrinth/search` or `/shards/new/modrinth/versions` routes in this pass.
- Do not reset or overwrite the unrelated settings/CurseForge/FTB changes currently present in the worktree.

## Context & Research

### Relevant Code and Patterns

- `src/lib/server/contracts/catalog.ts` defines the current provider result/version contract.
- `src/lib/server/adapters/catalogs/http.ts` centralizes timeout, response-size, JSON, HTTP-status, and rate-limit handling.
- `src/lib/server/adapters/catalogs/modrinth.ts`, `curseforge.ts`, and `ftb.ts` are the existing source adapters and remain the fallback/version implementations.
- `src/lib/server/composition.ts` is the composition root for catalog dependencies.
- `src/routes/shards/new/modrinth/search/+server.ts` currently fans out to all selected providers and returns the search envelope consumed by the picker.
- `src/routes/shards/new/modrinth/versions/+server.ts` resolves releases from the selected provider.
- `src/routes/shards/new/+page.server.ts` verifies the selected exact version before creating a shard.
- `src/routes/shards/new/modpacks/+page.svelte` owns picker state, pagination, source labels, and the handoff into shard creation.
- `tests/unit/adapters/catalogs.test.ts` and `tests/unit/adapters/modrinth.test.ts` show the existing real-fetch seam and malformed-response expectations.
- `tests/integration/smoke.test.ts` builds and starts the production server, which is the required route-level verification pattern.

### External References

- Uploaded contract: `api-1.json` (Modpack Index OpenAPI 3.0.3).
- Modpack Index API: `https://www.modpackindex.com/api/v1`.

## Key Technical Decisions

- **Separate discovery from installation catalogs.** Add a small discovery contract rather than forcing Modpack Index to implement `getVersions`/`getVersion` it cannot provide. Existing `Catalog` implementations continue to own source-specific releases.
- **Canonical pack, multiple install sources.** A normalized result has one Modpack Index identity and an `installSources` collection. A pack present on both Modrinth and CurseForge is one card with two source choices, not two cards.
- **Source filtering is a result filter, not a different primary API.** `all` returns every canonical pack; a selected platform keeps only packs with that install source. For filtered primary searches, scan only the API’s bounded top-250 search window until the requested page is filled, so later matching source records are not hidden. Do not query provider APIs merely because a valid Modpack Index response has no matching source.
- **Fallback is failure-class based.** Fallback on timeout/network failure, HTTP 429/5xx/other non-OK responses, invalid JSON, oversized bodies, or schema-invalid responses. Do not fallback on empty `data`, invalid user input, or a valid response with no pack for the requested source.
- **Name the two source concepts explicitly.** Use `discoverySource` (`modpack-index` or `provider-fallback`) for provenance and `installSources` for provider choices. Serialize API-facing fields in the existing camelCase convention (`modpackIndexId`, `modpackIndexUrl`, `hasNextPage`).
- **Keep the public route envelope compatible where possible.** Add `hasNextPage`, `discoverySource`, and install-source metadata rather than forcing callers to learn a new URL. The picker should use `hasNextPage`, not expanded result counts, for navigation.
- **No per-result detail requests during search.** The list response already contains the source identifiers needed to construct the picker result. Avoid N+1 calls and respect the API’s anti-bulk-scraping guidance.
- **No database migration.** Persist only the selected provider IDs/version IDs already used by manifests. The Modpack Index record is discovery provenance, not an installation identifier.

## Open Questions

### Resolved During Planning

- **Can Modpack Index replace version lookup?** No. Its documented paths expose Minecraft versions and pack metadata, not exact pack releases/files; source adapters remain necessary after source selection.
- **What does `platform=all` mean?** All canonical Modpack Index packs, with every supported install source shown on each pack.
- **Should a valid empty primary response fall back?** No. Empty is a successful authoritative answer; fallback is for an unavailable or malformed primary source only.
- **How is FTB identified?** Parse the numeric pack ID from the documented `feed-the-beast` link (for example `/modpacks/127_...`) and omit an FTB source when a safe ID cannot be extracted.

### Deferred to Implementation

- Exact helper/type names and whether the discovery use case lives under `use-cases/modpacks/` or alongside existing catalog adapters.
- The final fallback diagnostic payload/log wording; do not expose upstream response bodies or stack traces to browsers. The browser contract should expose only `discoverySource`, keyed safe provider errors, and a retryable unavailable response.

## High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.

```mermaid
sequenceDiagram
    participant UI as Modpack picker
    participant Route as Search route
    participant UseCase as Modpack search use case
    participant MPI as Modpack Index
    participant Source as Existing source APIs
    participant Version as Version route

    UI->>Route: q, platform, page/offset
    Route->>UseCase: validated search request
    UseCase->>MPI: GET /modpacks?name=&limit=&page=
    alt valid primary response
        MPI-->>UseCase: canonical pack records + source IDs
        UseCase-->>Route: filtered canonical packs, discoverySource=modpack-index
    else recoverable primary failure
        UseCase->>Source: selected provider(s), in parallel
        Source-->>UseCase: provider results or per-source errors
        UseCase-->>Route: fallback results, discoverySource=provider-fallback
    end
    Route-->>UI: cards + source choices + pagination metadata
    UI->>Version: selected provider + provider project ID
    Version->>Source: exact release lookup
    Source-->>Version: installable release IDs
    Version-->>UI: release choices
```

The important boundary is that the primary result owns identity and source availability, while the selected source owns exact release resolution. The source choice must be explicit before the existing version route is called when a pack has more than one source. `selectedSource` is reset whenever the selected card or platform filter changes; a missing source is never silently treated as Modrinth.

## Implementation Units

- [x] U1. **Define the canonical discovery contract**

**Goal:** Replace the one-provider-per-result assumption with a normalized pack plus source list, while keeping provider version contracts intact.

**Requirements:** R3, R4, R5, R6

**Dependencies:** None

**Files:**
- Modify: `src/lib/server/contracts/catalog.ts`
- Create or modify: `src/lib/server/contracts/modpack-search.ts` (only if keeping discovery types separate is clearer)
- Test: `tests/unit/contracts/catalog.test.ts` or the nearest existing catalog contract test location

**Approach:**
- Add an `InstallSource` record containing `platform`, provider `projectId`, required `projectSlug`, and optional provider URL. Derive missing slugs from a validated provider URL, the canonical slug, or the provider ID; never leave an unusable source half-populated.
- Add canonical result metadata for the Modpack Index record ID and attribution page URL, plus `installSources` and existing display fields.
- Keep `CatalogVersion` and the existing `Catalog` release methods provider-specific.
- Add `hasNextPage`/equivalent page metadata so the UI does not infer continuation from the number of source choices on a card.
- Update fallback adapters’ result mapping to emit a one-source result, avoiding a second result shape. Fallback `all` results remain provider-specific and are not heuristically deduplicated across providers because they have no shared canonical ID.
- Define `totalHits` as the count of canonical results after source filtering for the bounded primary scan; the UI may display the current page count instead when the result set is partial.

**Patterns to follow:** Existing `CatalogSearchPage` and `CatalogVersion` types; no new generic repository or result wrapper.

**Test scenarios:**
- Happy path — a provider result normalizes to one source and remains usable by the existing version route.
- Happy path — a canonical result can contain Modrinth, CurseForge, and FTB sources simultaneously.
- Edge case — a result with no safe install source is excluded from selectable results rather than producing an unusable card.
- Edge case — optional attribution/source URLs are absent without breaking the result contract.

**Verification:** All callers can distinguish canonical pack identity from the provider ID used for release lookup, and TypeScript no longer requires a single platform on every canonical search result.

---

- [x] U2. **Add the Modpack Index discovery adapter**

**Goal:** Implement the primary API client and map its `/modpacks` response into the canonical discovery contract.

**Requirements:** R1, R3, R7

**Dependencies:** U1

**Files:**
- Create: `src/lib/server/adapters/catalogs/modpack-index.ts`
- Modify: `src/lib/server/adapters/catalogs/http.ts` only if a small shared status/error distinction is needed
- Test: `tests/unit/adapters/modpack-index.test.ts`
- Test fixture: `tests/fixtures/modpack-index/modpacks.json` (or the project’s existing fixture convention)

**Approach:**
- Use `GET /modpacks` on the documented `/api/v1` base URL with `name`, `limit`, and page parameters.
- Map API fields explicitly: `data[].id/name/slug/summary/thumbnail_url` to canonical identity/display fields; `data[].minecraft_versions[].name` to display versions; `data[].modrinth_info.project_id`, `data[].curse_info.curse_id`, and `data[].links.feed-the-beast` to install sources; `data[].page_url` to attribution; and `meta.current_page/last_page/per_page/total` plus `links.next` to pagination.
- Convert offset/limit requests to API page requests and return canonical page metadata, including the API’s next-page state.
- For a source-filtered request, fetch only the first three pages/250-match search window as needed, filter records by supported install source, then slice the requested canonical page. Mark the bounded ceiling in code (`ponytail: source-filter scan capped at Modpack Index’s top 250; use a provider-side source filter if the API adds one`).
- Map `modrinth_info.project_id`, `curse_info.curse_id`, and a safely parsed Feed The Beast link into provider sources. Prefer source-aware links from the response and preserve `page_url` for attribution.
- Derive every source’s slug from source metadata, a validated source URL, the canonical slug, or its ID. Use `minecraft_versions[].name` for display metadata only; do not pretend these are exact installable release IDs.
- Validate the outer object, `data` array, required IDs/names, HTTPS/HTTP source URLs, and source fields before returning results. Skip individual records that cannot be installed through a supported source; an all-skipped valid page is an authoritative empty result, not a fallback trigger.
- Send the existing HTTP helper’s descriptive Worldweaver user agent; keep response-size and timeout protections.
- Keep the production base URL fixed to the named HTTPS API. Provide a base URL/fetch override only through test dependency injection or an explicitly test-mode composition seam; do not create a user-controlled URL or production SSRF surface.

**Test scenarios:**
- Happy path — the uploaded/live-shaped response maps one CurseForge-only pack, one Modrinth-only pack, one FTB pack, and one multi-source pack correctly.
- Happy path — `minecraft_versions` become display versions and `page_url` is preserved for attribution.
- Edge case — missing/null `curse_info`, `modrinth_info`, or source links do not crash the adapter; unsupported records are omitted.
- Edge case — Feed The Beast URLs with an ID parse to the provider project ID; malformed URLs do not create a fake ID.
- Edge case — page/limit values produce the correct Modpack Index `page` request and canonical continuation metadata.
- Error path — network failure, timeout, 429, 5xx, invalid JSON, oversized body, and malformed `data` all produce existing recoverable catalog errors.
- Error path — a valid `{ data: [] }` response resolves to an empty page, not an exception.

**Verification:** A bounded primary adapter scan produces source-complete, installable canonical cards without any per-result detail requests or unbounded catalog traversal.

---

- [x] U3. **Compose primary-first fallback search**

**Goal:** Centralize primary/fallback policy outside the route and make the route depend on one search use case.

**Requirements:** R1, R2, R4, R6, R7

**Dependencies:** U1, U2

**Files:**
- Create: `src/lib/server/use-cases/modpacks/search.ts`
- Modify: `src/lib/server/composition.ts`
- Modify: `src/lib/server/adapters/catalogs/modrinth.ts`
- Modify: `src/lib/server/adapters/catalogs/curseforge.ts`
- Modify: `src/lib/server/adapters/catalogs/ftb.ts`
- Test: `tests/unit/use-cases/modpack-search.test.ts`
- Test: `tests/unit/adapters/catalogs.test.ts`

**Approach:**
- Inject the Modpack Index discovery source and the existing provider catalog map into a small use case/service.
- Validate query, platform, offset/page, and limit once before trying any source.
- Call Modpack Index first. On success, return canonical results filtered by the requested install source; never fall back for a valid empty/filter-empty/all-skipped result.
- On only recoverable primary errors, call the selected provider fallback, or all three fallbacks for `all`, using the existing partial-error behavior. Return `discoverySource` as `modpack-index` or `provider-fallback`; keep only safe keyed provider errors in the browser envelope. If every fallback fails, return a 502-style unavailable response that the picker can retry.
- Do not catch validation errors as fallback triggers. Do not retry the primary in a loop or introduce a circuit breaker/cache in this pass.
- Keep provider adapters’ search methods available because they are both fallback implementations and the source-specific release boundary. Provider-fallback `all` results are one-source cards and may contain cross-provider duplicates; do not invent title/slug deduplication.

**Test scenarios:**
- Happy path — primary success returns canonical Modpack Index cards and no fallback API is called.
- Happy path — `platform=modrinth|curseforge|ftb` filters canonical cards by available source without changing the canonical card identity.
- Happy path — primary failure falls back to exactly the requested provider; `all` fans out to the three existing providers.
- Edge case — primary success with zero records does not call fallback.
- Edge case — primary success with records but no requested source does not call fallback.
- Error path — validation failure is returned immediately and never invokes any external API.
- Error path — one fallback provider fails while another succeeds; successful results and keyed errors are both returned.
- Error path — all fallback providers fail; the route returns a safe 502-style unavailable response without upstream bodies or stack traces.
- Error path — a valid primary page where all records are unsupported for the selected source returns an empty page with `hasNextPage`/continuation state and does not fall back.
- Integration — a fake primary endpoint returning 503 causes the production search route to use the fake fallback endpoint, while a fake primary empty response does not.
- Integration — a source-filtered primary query finds matching records on a later bounded page and returns them with truthful continuation metadata.

**Verification:** There is one policy decision point for primary/fallback behavior; no route or UI caller can accidentally bypass Modpack Index.

---

- [x] U4. **Adapt routes and picker source selection**

**Goal:** Keep the current picker flow while allowing a canonical pack with multiple install sources to resolve an exact release through the chosen source.

**Requirements:** R3, R4, R5, R6, R7

**Dependencies:** U3

**Files:**
- Modify: `src/routes/shards/new/modrinth/search/+server.ts`
- Modify: `src/routes/shards/new/modpacks/+page.svelte`
- Modify: `src/routes/shards/new/modrinth/versions/+server.ts` only if request validation/source metadata needs tightening
- Modify: `src/routes/shards/new/+page.server.ts` only if the selected-source handoff needs a compatibility field
- Test: `tests/integration/modpack-search.test.ts` or the existing route integration suite
- Test: `tests/unit/routes/modpack-search.test.ts` if route unit coverage is already used

**Approach:**
- Make the search route a thin adapter from HTTP query parameters to the search use case; preserve the legacy route path and response fields where possible.
- Keep the platform tabs, but interpret them as source-availability filters. `all` shows one canonical card; a card displays its available install sources. Provider-fallback `all` results stay one-source cards and may be duplicated across providers rather than being heuristically merged.
- Add explicit `selectedSource` state containing the chosen install source. Auto-select only when a card has exactly one source; for multiple sources render a labeled radiogroup/list of source choices and disable release lookup until one is chosen. Never default a missing source to Modrinth.
- Reset `selectedSource`, selected release, and version errors whenever the selected card or platform filter changes. Abort the prior versions request or guard it with a request generation so a stale response cannot overwrite the current card/source.
- Keep `/versions` source-specific: it receives the chosen source platform and provider project ID, then uses the existing catalog adapter. Continue filtering Modrinth releases to installable `.mrpack` files. Reject missing/unknown source values with 400 rather than defaulting.
- Preserve hidden form fields and the existing provider driver mapping so shard creation and manifest persistence remain unchanged.
- Add a compact Modpack Index attribution link when `modpackIndexUrl` is available; render only validated HTTP(S) links, use safe external-link attributes, and do not proxy or re-host images/data.
- Switch next/previous controls to `hasNextPage`; render a filtered-empty page with a next action when the bounded source scan found no current-page matches. Display truthful page/result counts rather than treating raw aggregate totals as expanded-card totals.
- Define distinct UI states: valid empty (no error), partial fallback (warning plus results), complete outage (retryable alert and retry action), and release lookup failure (source-specific alert that leaves the card/source available).
- Give the platform controls selected semantics, source choices a group label, result/release updates an accessible live region, and repeated buttons unique accessible names (including pack/source/version names). Preserve keyboard focus and touch-sized controls when results or releases rerender.

**Test scenarios:**
- Happy path — a canonical Modrinth-only result selects automatically and loads Modrinth releases.
- Happy path — a multi-source result requires a source choice, then loads releases from only that chosen provider.
- Happy path — fallback results with one source follow the same selection and shard-creation handoff.
- Edge case — switching platform/filter clears an invalid selected source and does not retain stale release choices.
- Edge case — a result with no installable sources is never selectable.
- Edge case — rapid card/source changes cannot let an older versions response overwrite the current selection.
- Error path — release lookup failure remains a source-specific error, exposes a retry path, and does not trigger a second discovery search.
- Error path — complete discovery outage shows a retryable alert; valid empty discovery shows the empty state without an error.
- Accessibility — platform controls expose selected state, source choices form a labeled group, result/release updates are announced, and repeated actions have unique accessible names.
- Integration — a real HTTP request to the production server returns the search envelope, source choices, and selected-provider version response using controlled fake upstream services.

**Verification:** A user can go from a Modpack Index card to an exact provider release and submit the existing shard creation form without provider IDs being confused with Modpack Index IDs.

---

- [ ] U5. **Harden production verification and rollout coverage**

**Goal:** Prove the end-to-end behavior in the production Bun server and protect the existing exact-version invariants.

**Requirements:** R2, R5, R6, R8

**Dependencies:** U3, U4

**Files:**
- Modify: `tests/integration/smoke.test.ts` or add `tests/integration/modpack-search.test.ts`
- Modify: `tests/unit/operations/update-shard-handler.test.ts` only if the new source contract changes the fake catalog shape
- Modify: `.env.example` only if the test/upstream base-url override is intentionally documented
- Optional: `docs/decisions/ADR-008-modpack-index-discovery-contract.md` if the team wants the source/version boundary recorded

**Approach:**
- Run the integration test against `bun run build` and `bun ./build/index.js`, not Vite SSR dev-only modules.
- Start a local fake upstream server and point only the test process at it through the base-url seam; avoid live catalog calls in deterministic tests.
- Cover primary success, primary 503/timeout fallback, primary malformed response fallback, primary valid empty response, partial fallback failure, multi-source selection, provider release lookup, and final shard creation verification.
- Confirm the existing `createShardUseCase`/driver manifest receives provider IDs and exact version IDs, not the Modpack Index aggregate ID.
- During rollout, keep the fallback path enabled and expose only `discoverySource` plus safe keyed partial errors in response metadata; keep detailed fallback reasons in server-side metrics/logs without upstream bodies, URLs containing secrets, or credentials. Do not expose response bodies or stack traces.

**Test scenarios:**
- Integration — production build starts with the fake upstream configuration and the search route returns 200 for primary success.
- Integration — primary 503 produces fallback cards and a safe fallback indicator.
- Integration — primary empty data produces no fallback request and a truthful empty result.
- Integration — primary failure with all fallbacks unavailable returns the retryable 502-style error envelope.
- Integration — a source-filtered primary query finds a later-page match without reporting a false empty terminal page.
- Integration — selecting a Modrinth/CurseForge/FTB source loads provider releases and exact-version verification still succeeds.
- Regression — existing provider catalog unit tests and update-shard tests still pass with the normalized one-source fallback result.

**Verification:** The required project checks pass, the production build serves the new route, and the old release/update behavior is unchanged.

## System-Wide Impact

- **Interaction graph:** The picker search route changes from direct provider fan-out to a modpack search use case; the versions route and create-shard action remain provider-specific.
- **Error propagation:** Recoverable primary errors are consumed by the fallback policy; validation errors remain 400-level; a valid empty/filtered-empty primary response remains 200; and an unrecoverable/fully unavailable search state returns a safe retryable 502 browser envelope.
- **State lifecycle risks:** Changing platform/filter or source selection must clear stale releases and hidden provider IDs. No database or manifest migration is expected.
- **API surface parity:** The legacy search and versions URLs remain. The response adds canonical `installSources`, `modpackIndexId`, `modpackIndexUrl`, `hasNextPage`, and `discoverySource` fields without exposing upstream payloads. The versions route rejects missing/unknown source values rather than defaulting.
- **Integration coverage:** The production server must prove the complete path from HTTP search to source-specific release lookup and existing shard creation verification, including later-page source filtering, complete outage, retryable UI state, and stale-release protection.
- **Unchanged invariants:** Provider IDs/version IDs remain the values passed to drivers and manifests; exact release verification remains fail-closed; Modpack Index is never treated as an install/download API.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Modpack Index has no exact release endpoint | Keep source adapters for versions and verification; document the boundary in the contract. |
| A pack has multiple install sources and pagination becomes misleading | Return one canonical card with `installSources`; use explicit `hasNextPage`, not card count, for navigation. |
| Source IDs/links are incomplete or merged | Validate IDs, parse FTB IDs defensively, skip unusable sources, and never invent IDs. |
| Fallback accidentally hides an authoritative empty result | Test and enforce fallback only for transport/status/schema failures. |
| Modpack Index rejects generic/missing user agents or rate-limits the host | Use the centralized descriptive user agent, bounded requests, and no bulk/detail fan-out. |
| Untrusted source URLs or test overrides create an SSRF/XSS boundary | Keep the production base URL fixed, validate outbound source URLs, render API URLs only as HTTP(S) links, and keep test overrides behind test-only injection. |
| Existing worktree changes conflict with this refactor | Implement on top of the current settings/FTB changes; isolate unrelated edits in review. |
| Live external APIs make integration tests flaky | Add a base-url seam and controlled local upstream fixtures for production-server tests. |

## Phased Delivery

### Phase 1 — Contract and primary adapter

Land the canonical result/source contract and Modpack Index adapter with fixture-based tests. Existing provider search/version behavior remains available.

### Phase 2 — Fallback policy and composition

Move primary/fallback selection into the use case and composition root. Add explicit tests for empty-vs-failure semantics.

### Phase 3 — Picker/source handoff

Update the route and UI to display canonical packs, choose an install source, and continue using provider release endpoints.

### Phase 4 — Production verification

Add deterministic production-server integration coverage, update documentation/ADR if desired, then run the project’s full check/test/build workflow before rollout.

## Documentation / Operational Notes

- Keep `api-1.json` as the contract fixture/reference for the adapter; do not generate a full local catalog.
- Add the Modpack Index API URL and attribution behavior to the relevant developer documentation if this becomes a maintained integration.
- Monitor safe counts of primary success, fallback activation, empty responses, and per-provider failures; never log API keys, full upstream bodies, or user secrets.
- The fallback is intentionally retained as an availability safety net, not as a second source to merge with successful Modpack Index results.

## Sources & References

- Uploaded OpenAPI contract: `api-1.json`
- Modpack Index API: `https://www.modpackindex.com/api/v1`
- Current search route: `src/routes/shards/new/modrinth/search/+server.ts`
- Current catalog contracts: `src/lib/server/contracts/catalog.ts`
- Current version route: `src/routes/shards/new/modrinth/versions/+server.ts`
- Modrinth image contract: `docs/decisions/ADR-007-modrinth-image-contract.md`
