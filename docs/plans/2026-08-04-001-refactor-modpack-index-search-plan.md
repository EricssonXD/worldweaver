---
title: "refactor: Make Modpack Index the primary modpack search source"
type: refactor
status: active
date: 2026-08-04
---

# Make Modpack Index the Primary Modpack Search Source

## Overview

Replace the current parallel Modrinth/CurseForge/FTB search fan-out with one
primary Modpack Index search. The existing provider adapters remain available as
a controlled fallback when the Modpack Index search fails technically. Search
results stay in Worldweaver's normalized shape; raw Modpack Index responses do
not leak into routes, Svelte components, or shard manifests.

The supplied API contract and live API response agree on the relevant shape:
`GET /modpacks?name=&page=&limit=` for ranked discovery and
`GET /modpack/{id}` for source metadata. The API does **not** expose modpack
release/version records. Exact release lookup therefore still delegates to the
existing source adapter after Modpack Index resolves the install source. That
is a capability boundary, not a search fallback.

---

## Problem Frame

The current search route calls each selected provider independently and merges
incompatible provider result sets. This makes the search ranking inconsistent,
requires provider credentials during discovery, and cannot treat one catalog as
the authoritative answer. Modpack Index already aggregates CurseForge,
Modrinth, and FTB records, exposes source links/IDs, and handles merged records.

The new flow must make one request authoritative, preserve the current exact
version and shard-creation flow, and fail predictably when either the primary
or fallback services are unavailable.

---

## Requirements Trace

- R1. Use `https://www.modpackindex.com/api/v1` as the only primary modpack discovery source.
- R2. Call current Modrinth, CurseForge, and FTB search adapters only after a primary search failure; never use them to enrich a valid primary result or replace a valid empty result.
- R3. Preserve normalized search results, pagination, exact release selection, and shard creation.
- R4. Keep provider/source identity explicit so a Modpack Index ID is never sent to a provider adapter or persisted as a provider project ID.
- R5. Handle required User-Agent, malformed responses, timeouts, rate limits, merged IDs (`301`), and removed IDs (`410`) without leaking upstream payloads.
- R6. Keep the fallback and error behavior testable without making unit tests depend on live third-party services.

---

## Scope Boundaries

- Do not add a local modpack database, cache, bulk mirror, or background indexer.
- Do not persist Modpack Index IDs in shard manifests; persist the resolved provider and provider version IDs that the existing drivers understand.
- Do not invent a Modpack Index release endpoint; source adapters remain responsible for exact release metadata and install URLs.
- Do not change the current provider adapters' installation behavior or the update handler's existing Modrinth-only policy.
- Do not silently fall back on a valid `200` response with zero matches.
- Do not rely on undocumented API query parameters for platform filtering. The primary UI should be aggregate/source-aware; provider-specific filtering remains a fallback concern.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/server/contracts/catalog.ts` is the existing provider-neutral contract for normalized search pages and versions.
- `src/lib/server/adapters/catalogs/http.ts` already centralizes timeout, User-Agent, response-size, JSON, HTTP-status, and `WorldweaverError` handling.
- `src/lib/server/adapters/catalogs/modrinth.ts`, `curseforge.ts`, and `ftb.ts` are the current provider adapters and must remain the fallback implementations.
- `src/lib/server/composition.ts` is the composition root; routes should receive catalog services from here rather than instantiate adapters directly.
- `src/routes/shards/new/modrinth/search/+server.ts` currently fans out with `Promise.allSettled` and exposes the normalized search-page DTO.
- `src/routes/shards/new/modrinth/versions/+server.ts` maps provider versions into the picker DTO.
- `src/routes/shards/new/+page.server.ts` verifies the selected provider version before creating a shard.
- `src/routes/shards/new/modpacks/+page.svelte` owns search pagination and the choose-release flow.
- `tests/unit/adapters/modrinth.test.ts` and `tests/unit/adapters/catalogs.test.ts` show the existing fetch-fixture style.
- `tests/integration/smoke.test.ts` proves the production-built server and real HTTP route flow.

### External References

- [Modpack Index API](https://www.modpackindex.com/api)
- User-supplied OpenAPI document for the API. Relevant documented endpoints are `/modpacks`, `/modpack/{modpack_id}`, `/modpack/{modpack_id}/mods`, and `/minecraft/versions`.
- Live API responses confirm that list records may already include `links`, `curse_info`, and `modrinth_info`, but the adapter must treat those fields as optional because the supplied schema does not require them.

---

## Key Technical Decisions

- **Use a dedicated Modpack Index client, not the existing `Catalog` interface.** The existing interface promises source-specific release methods; Modpack Index supplies discovery/detail metadata but no release list. A separate narrow client avoids fake version methods and keeps provider adapters honest.
- **Put fallback policy in one orchestrator.** The route should not know which errors are fallback-eligible or how to merge provider failures. The orchestrator calls primary once, then the selected/all existing providers only on primary technical failure.
- **Treat valid empty primary results as authoritative.** Falling back on zero results would make the system contradict the stated source of truth and could return stale/duplicate records.
- **Use explicit source identity.** A primary result carries its Modpack Index ID and ordered install-source candidates separately from the eventual provider project ID. The create form receives only the resolved provider identity.
- **Resolve releases through an existing provider adapter.** For a selected primary result, fetch the Modpack Index detail, resolve `modrinth_info.project_id`, `curse_info.curse_id`, or the numeric ID in a `feed-the-beast` link, then ask that provider adapter for versions. Prefer Modrinth, then FTB, then CurseForge when multiple usable sources exist; keep this deterministic and unconfigurable.
- **Keep the current route path for compatibility.** `/shards/new/modrinth/search` and `/shards/new/modrinth/versions` are legacy names, but changing them is unnecessary churn. Update their internals and DTOs instead.
- **No migration.** Modpack Index IDs are transient discovery IDs; only source provider IDs and release IDs are persisted by the existing shard flow.
- **Make the primary base URL injectable for tests.** Production defaults to the documented URL; integration tests can point it at a local HTTP fixture without changing provider behavior or depending on the public API's availability.
- **Keep fallback merging conservative.** Preserve the current provider-result merge and provenance when degraded; do not invent cross-provider deduplication without a stable shared identity.
- **Use response provenance as the first observability signal.** Expose primary/fallback origin and safe provider errors already present in the route response; add metrics only if production evidence shows this needs more visibility.

### Source Resolution Matrix

| Primary detail evidence | Provider identity | Existing adapter/driver |
|---|---|---|
| `modrinth_info.project_id` | Modrinth project ID and slug | `ModrinthCatalog` / `minecraft.modrinth` |
| `links.feed-the-beast` containing `/modpacks/{number}_...` | FTB pack ID from the numeric path prefix | `FtbCatalog` / `minecraft.ftb` |
| `curse_info.curse_id` plus CurseForge link | CurseForge project ID and slug | `CurseForgeCatalog` / `minecraft.curseforge` |
| No usable source identity | No installable result | `CATALOG_RESPONSE_INVALID` or an unavailable-source error |

When a detail request follows a `301`, the HTTP client should receive the
surviving record. If an old ID is ever stored later, the client must expose the
survivor ID rather than silently keeping the merged ID. A `410` is a removed
record, not a reason to search a different provider.

---

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

```mermaid
flowchart TB
    R[Search route] --> S[Modpack search orchestrator]
    S --> P[Modpack Index client]
    P -->|valid page, including empty| N[Normalized primary results]
    P -->|timeout, HTTP failure, rate limit, malformed body| F[Existing provider fallback]
    F --> N2[Normalized fallback results]
    N --> V[Versions route]
    N2 --> V
    V --> D[Modpack Index detail for primary result]
    D --> I[Resolve provider identity]
    I --> C[Existing provider Catalog.getVersions]
    C --> CR[Create form with provider IDs]
```

The primary search result should be shaped conceptually like this, without
copying the upstream JSON into the UI:

```text
SearchResult {
  origin: "modpack-index" | "modrinth" | "curseforge" | "ftb"
  indexId?: string
  title, slug, description, iconUrl
  sourceCandidates: [{ platform, projectId, projectSlug }]
  versions: string[]
}
```

A fallback result has `origin` equal to its provider and one source candidate.
The UI may display source badges, but `platform` used for shard creation is
always taken from the resolved version response, never inferred from an index
ID.

---

## Implementation Units

- [ ] U1. **Add the Modpack Index adapter and source-aware contracts**

**Goal:** Parse the primary API into a small, validated discovery/detail client and a normalized source identity model.

**Requirements:** R1, R3, R4, R5

**Dependencies:** None

**Files:**
- Create: `src/lib/server/contracts/modpack-index.ts`
- Create: `src/lib/server/adapters/catalogs/modpack-index.ts`
- Create: `tests/unit/adapters/modpack-index.test.ts`

**Approach:**
- Define `ModpackSearchResult`, `ModpackSearchPage`, and source-candidate types in the new narrow contract file. Keep the existing `Catalog` contract provider-specific.
- Use the existing `fetchCatalogJson` helper with a descriptive Modpack Index User-Agent and an injectable base URL defaulting to the documented API URL.
- Convert page-number pagination into the existing offset/limit shape: `page = floor(offset / limit) + 1`, `totalHits = meta.total`, and returned offset from `meta.current_page`.
- Validate the response envelope and required list fields; treat optional source fields as absent rather than fabricating provider IDs.
- Parse source candidates from the documented/live fields. Extract the numeric FTB ID only from the known `feed-the-beast` URL form.
- Expose a detail lookup for selected primary records. Let the shared HTTP client follow ordinary redirects; preserve `410` as an unavailable/removed record.

**Patterns to follow:** `src/lib/server/adapters/catalogs/http.ts`, `ModrinthCatalog.searchPage`, and existing adapter mapping functions.

**Test scenarios:**
- Happy path — list response with Modrinth metadata maps title, summary, thumbnail, index ID, and Modrinth source identity.
- Happy path — CurseForge plus Feed the Beast links map both source candidates with the numeric FTB ID.
- Happy path — page 2 with a limit maps to the correct normalized offset `((current_page - 1) * limit)` and total.
- Edge case — valid response with no source metadata remains a discovery result but has no installable candidate.
- Edge case — valid empty `data` returns an empty page without throwing.
- Error path — missing `data` or invalid `meta` maps to `CATALOG_RESPONSE_INVALID`; shared HTTP-helper behavior remains covered by its existing tests.
- Error path — a 410 detail response is surfaced as removed rather than translated into a provider search.

**Verification:** The adapter can parse representative OpenAPI/live fixtures without depending on the live service, and no raw Modpack Index type is required outside the adapter/use-case boundary.

---

- [ ] U2. **Centralize primary-first fallback orchestration**

**Goal:** Make Modpack Index the sole discovery attempt and make fallback behavior deterministic and testable.

**Requirements:** R1, R2, R3, R5, R6

**Dependencies:** U1

**Files:**
- Create: `src/lib/server/use-cases/catalogs/search-modpacks.ts`
- Create: `tests/unit/use-cases/search-modpacks.test.ts`
- Modify: `src/lib/server/composition.ts`

**Approach:**
- Accept the Modpack Index client and existing provider catalog map as dependencies.
- Map provider `CatalogSearchResult` values into the new source-aware `ModpackSearchResult` shape for fallback responses; keep provider `Catalog` types unchanged.
- Call the primary exactly once for a request. Return its valid page unchanged in ranking/order, including zero results.
- On `CATALOG_UNAVAILABLE` or `CATALOG_RESPONSE_INVALID`, call the existing provider catalogs using the requested fallback scope; preserve `Promise.allSettled` behavior and aggregate safe provider errors.
- Mark fallback result provenance so the route/UI can explain degraded mode without exposing upstream stack traces.
- Do not retry every provider after a valid primary response, and do not merge primary and fallback results.

**Patterns to follow:** The current `Promise.allSettled` block in `src/routes/shards/new/modrinth/search/+server.ts`, `WorldweaverError.toSafe`, and the existing `CatalogSearchPage` contract.

**Test scenarios:**
- Happy path — primary returns results; no fallback catalog is called and result order is preserved.
- Happy path — primary returns a valid empty page; fallback catalogs are not called.
- Error path — primary timeout/429/malformed response triggers the configured fallback provider(s).
- Error path — primary fails and one fallback succeeds; successful results and remaining provider errors are returned.
- Error path — primary and every fallback fail; response contains safe errors and no partial data from a failed call.
- Edge case — invalid query is rejected before any upstream request.

**Verification:** All fallback decisions live in one use-case; routes only serialize the use-case result.

---

- [ ] U3. **Resolve primary results to exact provider releases**

**Goal:** Preserve the exact-version picker even though Modpack Index has no release-list endpoint.

**Requirements:** R3, R4, R5

**Dependencies:** U1, U2

**Files:**
- Create: `src/lib/server/use-cases/catalogs/resolve-modpack-versions.ts`
- Create: `tests/unit/use-cases/resolve-modpack-versions.test.ts`
- Modify: `src/lib/server/composition.ts`

**Approach:**
- For a fallback provider result, delegate directly to its existing catalog.
- For a primary result, fetch Modpack Index detail, resolve usable source candidates, and ask the selected existing provider catalog for versions.
- Use the source matrix above and preserve the resolved provider project ID/slug in the returned version DTO. Never pass the Modpack Index ID as a Modrinth, CurseForge, or FTB ID. Preserve the current Modrinth installability rule that only `.mrpack` downloads are shown.
- If a candidate has no releases or its provider is unavailable, try the next candidate only when the source identity is valid; if no candidate works, return a safe catalog error. A removed Modpack Index detail is terminal for that selected result.
- Leave version verification in `src/routes/shards/new/+page.server.ts` fail-closed; it should verify against the resolved provider catalog.

**Patterns to follow:** Existing `getVersions`/`getVersion` adapters and the selected-version verification in `src/routes/shards/new/+page.server.ts`.

**Test scenarios:**
- Happy path — Modrinth source metadata resolves to the Modrinth project ID and returns normalized versions.
- Happy path — Feed the Beast URL resolves to the numeric FTB pack ID and returns FTB versions.
- Happy path — CurseForge-only metadata resolves to the CurseForge project ID and returns versions.
- Edge case — multiple source candidates follow the deterministic preference order and expose the chosen provider in the response.
- Error path — no source identity, malformed detail, 410 removed record, or all source adapters unavailable produces a safe failure.
- Error path — a version returned by a provider is not accepted unless it belongs to the resolved source project.

**Verification:** Choosing a primary result yields a provider-native version ID that the existing create and verification paths can use unchanged.

---

- [ ] U4. **Wire routes, composition, and picker UI to the new flow**

**Goal:** Replace the route-level provider fan-out while preserving the search and exact-release user journey.

**Requirements:** R1, R2, R3, R4, R5

**Dependencies:** U2, U3

**Files:**
- Modify: `src/lib/server/composition.ts`
- Modify: `src/routes/shards/new/modrinth/search/+server.ts`
- Modify: `src/routes/shards/new/modrinth/versions/+server.ts`
- Modify: `src/routes/shards/new/modpacks/+page.svelte`
- Modify: `tests/integration/smoke.test.ts`

**Approach:**
- Keep the legacy route paths, but make search use the primary-first orchestrator and versions use the release resolver.
- Retain the existing platform controls as the fallback scope so the route remains compatible. In primary mode, results are aggregate/source-aware because the Modpack Index contract does not document a platform filter; the UI should make that distinction clear with source/provenance badges rather than claiming exact filtered pagination.
- For primary results, show available source badges and the selected source's releases. For fallback results, retain current provider labels and behavior.
- Make the versions response carry the resolved provider platform/project ID. The picker must build create-form parameters from that response, not from the Modpack Index result's transient ID. The existing create action should remain unchanged unless implementation proves otherwise.
- Keep safe error response shape (`error`, `message`, optional details) and preserve current HTTP status behavior.
- Compose all new services once with the existing adapters; no route-level `new ModrinthCatalog()` remains for this flow.

**Test scenarios:**
- Integration — production-built server returns Modpack Index-backed normalized search results for a valid query.
- Integration — the fixture asserts the descriptive User-Agent and returns representative list/detail payloads.
- Integration — primary returns a valid empty page and the route does not call or display fallback results.
- Integration — a primary HTTP failure (429/500/malformed JSON) returns fallback provider results and degraded-mode provenance.
- Integration — selecting a primary result loads source-native versions and posts a create request with provider IDs, not the Modpack Index ID.
- Integration — malformed/removed primary detail returns a user-safe release error and does not create a shard.
- UI edge case — stale search requests are aborted and a previous result cannot overwrite a newer query.
- UI error path — all upstreams fail and the picker displays the existing safe error state.

**Verification:** The browser flow remains search → choose pack → choose exact release → create shard, with the primary API visible as the discovery source and no raw upstream payload rendered.

---

## System-Wide Impact

- **Interaction graph:** The search route changes from direct provider fan-out to the composed search orchestrator. The versions route gains a Modpack Index detail lookup before calling a provider catalog. The create route continues to verify the resolved provider version.
- **Error propagation:** Adapter failures become `WorldweaverError` values at the use-case boundary. Routes expose only the existing safe error fields. A valid primary empty result is not an error.
- **State lifecycle risks:** No new persistent state is introduced. The important invariant is that transient Modpack Index IDs never become manifest provider IDs.
- **API surface parity:** The existing route URLs remain stable. The JSON result gains provenance/source fields and the versions response must expose the resolved provider identity.
- **Integration coverage:** Unit tests prove adapters and orchestration; production HTTP integration proves route serialization, composition, form IDs, and runtime behavior.
- **Unchanged invariants:** Current provider adapters, driver IDs, provider-native version verification, Modrinth shard manifests, and update-handler catalog verification remain valid.

```mermaid
flowchart TB
    A[Search route] --> B[Primary-first use case]
    B --> C[Modpack Index adapter]
    B --> D[Existing provider adapters]
    E[Versions route] --> F[Source resolver]
    F --> C
    F --> D
    G[Create action] --> H[Provider-native verification]
    H --> D
```

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| API list fields differ from the OpenAPI schema or change over time | Validate required fields, treat source metadata as optional, and keep fixtures for both documented and live shapes. |
| The API has no release endpoint | Explicitly resolve a source and delegate only release lookup to an existing provider adapter; do not pretend Modpack Index owns releases. |
| A valid empty primary page incorrectly triggers stale fallback data | Test and enforce the distinction between valid response and upstream failure in the single orchestrator. |
| One pack has multiple provider identities | Keep candidates separate and resolve with a deterministic preference order; never overload one ID field. |
| FTB source URLs change format | Keep the numeric-ID parser narrow and fail safely when the URL is not recognized instead of guessing. |
| Public API rate limits or rejects generic clients | Send the required descriptive User-Agent, use existing timeout/size limits, and avoid retries/bulk scraping. |
| Existing dirty worktree changes are overwritten during implementation | Implement only the plan's listed files and preserve unrelated settings/migration/UI changes already present on the branch. |

---

## Open Questions

### Resolved During Planning

- **Should Modpack Index results be merged with provider search results?** No. A valid primary page is authoritative; fallback is used only when the primary request fails.
- **Should Modpack Index IDs be persisted?** No. Persist the resolved provider IDs already understood by the drivers.
- **How should platform-specific search tabs work?** Primary search is aggregate/source-aware. The UI should not promise provider-filtered pagination using undocumented API parameters; provider filtering can remain a fallback hint.
- **What happens when the primary API returns a merged or removed ID?** Follow `301` to the survivor; treat `410` as removed and surface a safe error for the selected record.

### Deferred to Implementation

- Exact method names for the new client and use-case functions.
- Exact HTTP fixture wiring for the production integration test, after confirming how the built server reads the base URL.
- Whether the primary search list's optional source fields are sufficient in all environments or whether the versions route must always fetch detail before source resolution.

---

## Phased Delivery

### Phase 1 — Primary adapter and policy

Land U1 and U2 with unit tests. This proves the Modpack Index contract and
fallback semantics without changing the browser flow.

### Phase 2 — Exact-release compatibility

Land U3. This is the key boundary that prevents an aggregate index ID from being
mistaken for a provider project ID.

### Phase 3 — Route and picker migration

Land U4 and update production integration coverage. Keep the old route paths and
provider drivers to minimize blast radius.

### Phase 4 — Verification

Run the full project verification suite and only then consider whether
observability, caching, or extra source-selection UX is justified.

---

## Documentation / Operational Notes

- Include the Modpack Index attribution link or relevant `page_url` in the picker when displaying primary results.
- Keep the descriptive User-Agent stable and identifiable; add a contact URL/email only if the project has a preferred public contact.
- Do not add caching, retries, or cross-provider deduplication in this change. `ponytail: no cache/retry/dedup layer; add only after measured rate-limit or identity evidence.`
- If source resolution failures become common, add a small diagnostic field/metric before adding another abstraction.

---

## Sources & References

- [Modpack Index API](https://www.modpackindex.com/api)
- `src/lib/server/contracts/catalog.ts`
- `src/lib/server/adapters/catalogs/http.ts`
- `src/lib/server/adapters/catalogs/modrinth.ts`
- `src/lib/server/adapters/catalogs/curseforge.ts`
- `src/lib/server/adapters/catalogs/ftb.ts`
- `src/routes/shards/new/modrinth/search/+server.ts`
- `src/routes/shards/new/modrinth/versions/+server.ts`
- `src/routes/shards/new/+page.server.ts`
- `tests/integration/smoke.test.ts`
