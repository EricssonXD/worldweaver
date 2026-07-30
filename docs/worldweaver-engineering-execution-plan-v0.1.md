# Worldweaver Engineering Execution Plan

**Version:** 0.1  
**Mode:** Engineering-manager review and executable delivery plan  
**Companion architecture:** `worldweaver-implementation-plan-v0.5.md`  
**Audience:** Junior developers and constrained/weak coding agents  
**Target release:** Worldweaver v0.1, private single-host Docker appliance  
**Status:** Implementation in progress — last updated 2026-07-31

## Overall status summary

| Phase | Status | Done | Total |
|---|---|---:|---:|
| Phase 0 — Repository & design baseline | 🟡 | 3 | 5 |
| Phase 1 — Domain spine & module boundaries | ✅ | 5 | 6 |
| Phase 2 — Filesystem, DB, auth | ✅ | 6 | 7 |
| Phase 3 — Privileged host adapters | 🟡 | 4 | 6 |
| Phase 4 — Operations, ports, reconciliation | 🟡 | 3 | 6 |
| Phase 5 — Paper vertical slice | 🟡 | 4 | 8 |
| Phase 6 — Live management & safe deletion | 🟡 | 3 | 6 |
| Phase 7 — Backup & restore | ❌ | 0 | 5 |
| Phase 8 — Vanilla, Modrinth, update | ❌ | 0 | 5 |
| Phase 9 — Core Keeper | ❌ | 0 | 4 |
| Phase 10 — Release hardening & deployment | ❌ | 0 | 7 |
| **Total** | | **28** | **65** |

**Legend:** ✅ Done &nbsp; 🟡 Partial &nbsp; ❌ Not started &nbsp; ⬜ Unknown

---

## 1. Purpose

This document converts the Worldweaver implementation plan into a sequence of bounded engineering tasks.

It is intentionally more prescriptive than the implementation plan. It defines:

- exact system boundaries
- authoritative data ownership
- module responsibilities
- state transitions
- synchronous and queued work
- failure handling
- trust boundaries
- required tests
- task ordering
- review gates
- handoff requirements

A developer or coding agent should be able to take one task card, implement it, run the required checks, and hand it back without inventing a new architecture.

This document does **not** expand product scope. It makes the approved scope buildable.

---

## 2. Document authority and conflict resolution

The delivery team will receive three document classes:

1. **Product/design documents** — visual behavior, copy, information architecture, interaction details.
2. **Worldweaver Implementation Plan v0.5** — product scope, technology choices, architecture constraints, security posture, and deferred features.
3. **This Engineering Execution Plan** — implementation sequence, contracts, state machines, test requirements, and task acceptance criteria.

Use this precedence when documents conflict:

1. Security and data-integrity constraints in the implementation plan.
2. Explicit product behavior in approved design documents.
3. Technical contracts and sequencing in this execution plan.
4. Developer preference.

Do not silently choose between conflicting requirements. Record the conflict in `docs/decisions/open-questions.md` and stop the affected task.

### 2.1 Decisions developers may not change

Do not replace or add alternatives to these decisions during v0.1 implementation:

- product name: **Worldweaver**
- managed game-server deployment noun: **Shard**
- one repository
- one Worldweaver application process
- one Worldweaver Docker container
- SvelteKit and Svelte 5
- Bun runtime and tooling
- Tailwind CSS and shadcn-svelte
- bootstrap preset: `b1VlItuK`
- SQLite through `bun:sqlite`
- no ORM
- Docker CLI and Docker Compose plugin through argument-array `Bun.spawn()` calls
- one owner account
- no public registration
- one global destructive-operation worker
- filesystem shard manifest as shard configuration source of truth
- SQLite for panel concerns only
- local host only
- no arbitrary Compose input
- no arbitrary image, command, mount, device, capability, or host path input
- no generic plugin loader
- no remote agent

A change to this list requires an approved architecture decision record.

---

## 3. Engineering review findings and resolved ambiguities

The implementation plan is directionally correct, but junior agents need several details made explicit.

### 3.1 Central Compose rendering

A `ServerDriver` must **not** render arbitrary Compose YAML.

Allowing every driver to render Compose would duplicate security logic and let a future driver bypass the container policy. Instead:

- drivers produce a narrow `ShardDeploymentSpec`
- one trusted Compose renderer converts that spec into `compose.yaml`
- one policy validator validates the spec before rendering
- `docker compose config --quiet` validates generated output before deployment

This preserves extension through built-in drivers while keeping one security choke point.

### 3.2 Runtime state is derived

Do not store `running`, `stopped`, or `healthy` as authoritative state in `shard.json` or SQLite.

Runtime state is derived from:

1. valid shard manifest
2. matching Docker resources and Worldweaver labels
3. active operation, when present
4. readiness result, when the container is running

Persisted operation records explain work history; they are not runtime truth.

### 3.3 Interrupted work is reconciled, not resumed

On Worldweaver startup:

- database operations left in `running` become `interrupted`
- temporary directories remain until inspected
- Docker and filesystem state are reconciled
- no destructive operation automatically resumes in v0.1
- the owner receives a clear recovery action

Automatic resumption is intentionally deferred because idempotency differs by operation stage.

### 3.4 Drivers describe game behavior

Drivers own game-specific decisions:

- create-input validation
- manifest game configuration
- container environment values
- required ports
- container data path
- readiness rule
- graceful shutdown command
- backup preparation behavior

Drivers do not:

- access SQLite
- select host paths directly
- execute Docker
- create arbitrary mounts
- write audit events
- manage operation state
- return arbitrary Compose fragments

### 3.5 Permissions must be tested, not guessed

The panel and game images may require specific filesystem ownership and Linux capabilities.

The plan therefore includes compatibility tasks that produce a checked-in security profile and tests. Agents must not independently weaken container security when an image fails.

### 3.6 The first vertical slice is the architecture proof

Do not build Vanilla, Modrinth, Core Keeper, approved applications, or generalized abstractions before the Paper vertical slice passes its gate.

The Paper vertical slice must prove:

- installation from a clean host
- owner setup
- safe workspace creation
- Compose generation
- Docker lifecycle
- persistent world data
- runtime reconciliation
- logs
- commands
- deletion to trash

---

## 4. Rules for junior developers and coding agents

### 4.1 One task per change set

Each task ID in this plan is one pull request or one independently reviewable commit series.

Do not combine unrelated task IDs.

### 4.2 Work only inside the task boundary

Before coding, write down:

- task ID
- prerequisites
- files expected to change
- acceptance criteria

Do not refactor neighboring modules unless the task explicitly asks for it.

### 4.3 No unapproved dependencies

A task may add a dependency only when the task card names it or an approved ADR permits it.

Do not add:

- an ORM
- a dependency-injection container
- a job queue package
- a Docker SDK
- a generic repository library
- a validation framework without approval
- a YAML templating engine
- a WebSocket package
- a state-management library merely for convenience

### 4.4 Never weaken a guard to make a test pass

Do not remove or bypass:

- path confinement
- input validation
- authentication
- origin checks
- operation locks
- Compose policy validation
- backup checksum validation
- archive safety limits
- Docker ownership-label checks

Fix the implementation or escalate the incompatibility.

### 4.5 Required completion report

Every task handoff must include:

```text
Task:
Summary:
Files changed:
Tests added:
Commands run:
Acceptance criteria status:
Known limitations:
Follow-up task dependencies:
```

### 4.6 Stop conditions

Stop and report `BLOCKED` when:

- a required design document is missing
- an upstream image does not support the required security profile
- a task requires a scope item explicitly deferred in v0.1
- a migration would destroy or rewrite user data without a tested backup
- a test needs the production `/srv/worldweaver` directory
- a Docker operation cannot be performed without shell interpolation
- expected upstream environment variables or image behavior cannot be verified

---

## 5. System architecture

### 5.1 Component diagram

```mermaid
flowchart TB
    Browser[Browser]

    subgraph WW[Worldweaver container]
        Routes[SvelteKit routes and form actions]
        UseCases[Application use cases]
        Domain[Domain types and policies]
        Drivers[Built-in shard drivers]
        Persist[SQLite persistence adapter]
        Files[Filesystem adapter and path guard]
        Runtime[Docker CLI runtime adapter]
        Compose[Central Compose policy and renderer]
        Backup[Local backup adapter]
        Catalog[Modrinth catalog adapter]
        Worker[Single destructive-operation worker]
    end

    DB[(worldweaver.db)]
    Root[/srv/worldweaver]
    Socket[/var/run/docker.sock]
    Docker[Docker Engine]
    Shards[Managed shard containers]
    Modrinth[Modrinth API]

    Browser -->|HTTP / form actions / SSE| Routes
    Routes --> UseCases
    UseCases --> Domain
    UseCases --> Worker
    UseCases --> Drivers
    UseCases --> Persist
    UseCases --> Files
    UseCases --> Runtime
    UseCases --> Backup
    Drivers --> Domain
    Drivers --> Compose
    Persist --> DB
    Files --> Root
    Backup --> Root
    Runtime --> Socket
    Socket --> Docker
    Docker --> Shards
    Catalog --> Modrinth
    UseCases --> Catalog
```

### 5.2 Dependency direction

```mermaid
flowchart LR
    UI[Routes and UI] --> APP[Application use cases]
    APP --> CORE[Domain types and policies]
    ADAPTERS[Concrete adapters] --> CONTRACTS[Core contracts]
    APP --> CONTRACTS
    DRIVERS[Built-in drivers] --> CORE
    DRIVERS --> CONTRACTS
    BOOT[composition.ts] --> APP
    BOOT --> ADAPTERS
    BOOT --> DRIVERS

    CORE -. must not import .-> UI
    CORE -. must not import .-> ADAPTERS
    APP -. must not import .-> UI
```

Allowed direction:

```text
routes -> use cases -> core/contracts
adapters -> core/contracts
built-in drivers -> core/contracts
composition root -> everything concrete
```

Forbidden direction:

```text
core -> SvelteKit/Bun/SQLite/Docker/UI
use cases -> SvelteKit route modules
routes -> SQLite/Docker/filesystem mutation
server drivers -> SQLite or Docker execution
```

### 5.3 Trust-boundary diagram

```mermaid
flowchart TB
    User[Authenticated owner browser]

    subgraph PublicSurface[HTTP trust boundary]
        Auth[Session and origin validation]
        Validate[Typed request validation]
    end

    subgraph PrivilegedProcess[Worldweaver privileged process]
        UseCase[Authorized use case]
        PathGuard[Path confinement]
        ComposePolicy[Deployment policy]
        SpawnGuard[Argument-array process runner]
    end

    HostFS[Host filesystem]
    DockerSocket[Docker socket: host-level control]
    ExternalAPI[External catalog API]

    User --> Auth --> Validate --> UseCase
    UseCase --> PathGuard --> HostFS
    UseCase --> ComposePolicy --> SpawnGuard --> DockerSocket
    UseCase --> ExternalAPI
```

Trust rules:

- browser input is always untrusted
- manifest files are untrusted until parsed and validated
- Compose files on disk are generated artifacts, but still revalidated before execution
- Docker labels are untrusted until correlated with a valid manifest
- external catalog responses are untrusted
- archive contents are hostile until preflight and post-extraction validation pass
- Docker socket access is equivalent to host administration

### 5.4 Data ownership

```mermaid
flowchart LR
    Manifest[shard.json] -->|authoritative shard configuration| Reconcile[Reconciliation]
    Docker[Docker inspect and labels] -->|authoritative runtime observation| Reconcile
    Operations[(operations table)] -->|authoritative operation history| Reconcile
    Settings[(settings table)] -->|panel settings| Reconcile

    Reconcile --> View[Derived shard view model]
```

Source-of-truth rules:

| Data | Authority |
|---|---|
| Shard identity and desired configuration | `shard.json` |
| Generated deployment artifact | `compose.yaml`, reproducible from manifest and driver |
| Secrets required by shard | `.env`, never `shard.json` |
| Current container state | Docker inspect |
| Current readiness | driver readiness probe |
| Active and historical work | `operations` table |
| Owner, sessions, audit, panel settings | SQLite |
| Backups | archive plus backup manifest and checksum |

---

## 6. Canonical repository structure

```text
worldweaver/
├── src/
│   ├── lib/
│   │   ├── components/
│   │   │   ├── ui/
│   │   │   └── worldweaver/
│   │   ├── shared/
│   │   │   ├── constants.ts
│   │   │   ├── schemas.ts
│   │   │   └── view-models.ts
│   │   └── server/
│   │       ├── core/
│   │       │   ├── errors.ts
│   │       │   ├── shard.ts
│   │       │   ├── operation.ts
│   │       │   ├── deployment.ts
│   │       │   ├── runtime-state.ts
│   │       │   └── policies/
│   │       ├── contracts/
│   │       │   ├── container-runtime.ts
│   │       │   ├── server-driver.ts
│   │       │   └── catalog.ts
│   │       ├── use-cases/
│   │       │   ├── auth/
│   │       │   ├── shards/
│   │       │   ├── backups/
│   │       │   └── system/
│   │       ├── drivers/
│   │       │   ├── registry.ts
│   │       │   ├── minecraft-paper.ts
│   │       │   ├── minecraft-vanilla.ts
│   │       │   ├── minecraft-modrinth.ts
│   │       │   └── corekeeper.ts
│   │       ├── adapters/
│   │       │   ├── persistence/
│   │       │   ├── filesystem/
│   │       │   ├── runtime/
│   │       │   ├── compose/
│   │       │   ├── backup/
│   │       │   └── catalogs/
│   │       ├── operations/
│   │       ├── startup/
│   │       └── composition.ts
│   ├── routes/
│   │   ├── +layout.server.ts
│   │   ├── +layout.svelte
│   │   ├── health/+server.ts
│   │   ├── setup/
│   │   ├── login/
│   │   ├── logout/
│   │   ├── shards/
│   │   ├── backups/
│   │   └── settings/
│   ├── app.css
│   └── hooks.server.ts
├── migrations/
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── docker/
│   ├── e2e/
│   ├── fixtures/
│   └── helpers/
├── docs/
│   ├── decisions/
│   ├── security/
│   ├── operations/
│   └── development/
├── scripts/
├── Dockerfile
├── compose.yaml
├── components.json
├── bun.lock
├── package.json
├── svelte.config.js
└── vite.config.ts
```

Do not create additional top-level packages or services in v0.1.

---

## 7. Canonical domain contracts

### 7.1 Identifiers

```ts
export type ShardId = string;
export type OperationId = string;
export type DriverId =
  | 'minecraft.paper'
  | 'minecraft.vanilla'
  | 'minecraft.modrinth'
  | 'corekeeper';

export type Protocol = 'tcp' | 'udp';
```

Use UUIDv7 when available through the selected implementation; otherwise use `crypto.randomUUID()` consistently. Do not introduce a second ID library solely for UUIDv7.

### 7.2 Shard manifest

```ts
export interface ShardManifestV1 {
  schemaVersion: 1;
  id: ShardId;
  slug: string;
  displayName: string;
  driver: DriverId;
  createdAt: string;

  runtime: {
    projectName: string;
    containerName: string;
    image: string;
    resources: {
      memoryMb: number;
      cpuLimit: number;
      pidsLimit: number;
    };
    ports: Array<{
      name: string;
      hostPort: number;
      containerPort: number;
      protocol: Protocol;
    }>;
  };

  game: Record<string, unknown>;
}
```

Manifest requirements:

- no passwords, tokens, API keys, or session secrets
- exact selected game/modpack versions
- exact image reference used for deployment
- immutable `id`, `slug`, `driver`, and `createdAt`
- validated before every mutating operation
- written atomically through temporary file plus rename
- JSON formatted with two-space indentation and final newline

### 7.3 Deployment specification

```ts
export interface ShardDeploymentSpec {
  image: string;
  containerDataPath: string;
  environment: Record<string, string>;
  ports: ShardManifestV1['runtime']['ports'];
  resources: ShardManifestV1['runtime']['resources'];
  stopGracePeriodSeconds: number;
  readiness: ReadinessRule;
}
```

The specification intentionally has no fields for:

- arbitrary commands
- entrypoints
- extra bind mounts
- devices
- capabilities supplied by browser input
- privileged mode
- host network
- host namespaces
- Docker socket
- arbitrary labels

The central Compose renderer supplies fixed labels and the one managed `data/` mount.

### 7.4 Driver contract

```ts
export interface ServerDriver<CreateInput = unknown> {
  readonly id: DriverId;

  parseCreateInput(raw: unknown): CreateInput;

  createManifest(
    input: CreateInput,
    context: CreateShardContext
  ): ShardManifestV1;

  createDeployment(
    manifest: ShardManifestV1,
    secrets: ShardSecrets
  ): ShardDeploymentSpec;

  gracefulStopCommand(manifest: ShardManifestV1): string | null;

  prepareBackup(
    manifest: ShardManifestV1,
    runtime: ContainerRuntime
  ): Promise<BackupPreparationResult>;
}
```

`ServerDriver` remains an in-tree built-in contract. There is no dynamic loading.

### 7.5 Runtime contract

```ts
export interface ContainerRuntime {
  validateCompose(composePath: string, projectName: string): Promise<void>;
  pull(composePath: string, projectName: string): Promise<void>;
  up(composePath: string, projectName: string): Promise<void>;
  stop(composePath: string, projectName: string, timeoutSeconds: number): Promise<void>;
  down(composePath: string, projectName: string): Promise<void>;
  inspect(containerName: string): Promise<ContainerObservation | null>;
  streamLogs(containerName: string, signal: AbortSignal): ReadableStream<Uint8Array>;
  execute(containerName: string, argv: string[]): Promise<CommandResult>;
  currentStats(containerName: string): Promise<CurrentStats | null>;
  listManaged(): Promise<ContainerObservation[]>;
}
```

All methods:

- accept validated identifiers or paths derived by Worldweaver
- enforce timeouts
- cap captured stdout/stderr
- never invoke a shell
- redact secrets from structured logs

### 7.6 Error contract

All expected errors use a stable code:

```ts
export class WorldweaverError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly safeDetails?: Record<string, unknown>,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}
```

Initial codes:

```text
AUTH_REQUIRED
AUTH_INVALID_CREDENTIALS
AUTH_RATE_LIMITED
SETUP_TOKEN_INVALID
VALIDATION_FAILED
SHARD_NOT_FOUND
SHARD_ALREADY_EXISTS
SHARD_MANIFEST_INVALID
SHARD_BUSY
SHARD_STATE_CONFLICT
DRIVER_NOT_FOUND
PORT_UNAVAILABLE
PATH_OUTSIDE_ROOT
PATH_SYMLINK_ESCAPE
DOCKER_UNAVAILABLE
DOCKER_COMMAND_FAILED
COMPOSE_POLICY_VIOLATION
COMPOSE_VALIDATION_FAILED
READINESS_TIMEOUT
RCON_UNAVAILABLE
BACKUP_FAILED
BACKUP_CHECKSUM_MISMATCH
RESTORE_FAILED
OPERATION_INTERRUPTED
CATALOG_UNAVAILABLE
CATALOG_RESPONSE_INVALID
INTERNAL_ERROR
```

Browser responses expose the code, safe message, and correlation ID. They never expose a stack trace or raw process stderr.

---

## 8. Filesystem and permission contract

### 8.1 Layout

```text
/srv/worldweaver/
├── worldweaver.db
├── worldweaver.db-wal
├── worldweaver.db-shm
├── secrets/
│   └── setup-token.sha256
├── shards/
│   ├── minecraft/
│   └── corekeeper/
├── tmp/
├── trash/
├── migration-backups/
└── logs/
```

Each shard:

```text
/srv/worldweaver/shards/<family>/<slug>/
├── shard.json
├── compose.yaml
├── .env
├── data/
└── backups/
```

### 8.2 Modes

Target modes:

```text
worldweaver.db             0600
secrets/                   0700
shard.json                 0640
compose.yaml               0640
.env                       0600
data/                      0750
backups/                   0750
backup archives            0640
tmp/                       0700
trash/                     0700
```

The exact UID/GID mapping is established by task `WW-033`. No agent may use `0777` as a workaround.

### 8.3 Path derivation

Browser requests may supply only:

- driver selected from the built-in registry
- slug matching `^[a-z0-9][a-z0-9-]{0,47}$`
- IDs that are looked up in validated manifests or SQLite

Every path is derived from the fixed root and validated after `realpath`/resolution.

Never accept an absolute path, relative path, Compose path, backup path, or container name directly from a browser request.

---

## 9. Database contract

### 9.1 Schema

Use numbered SQL migrations.

```sql
CREATE TABLE owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  shard_id TEXT,
  shard_type TEXT,
  shard_slug TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'queued', 'running', 'succeeded', 'failed', 'interrupted'
  )),
  stage TEXT NOT NULL,
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX operations_status_created_idx
  ON operations(status, created_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  target TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  tcp_port_start INTEGER NOT NULL,
  tcp_port_end INTEGER NOT NULL,
  udp_port_start INTEGER NOT NULL,
  udp_port_end INTEGER NOT NULL
);

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
```

Do not add a `shards` table in v0.1.

### 9.2 Transactions

Use transactions for:

- owner setup token consumption and owner creation
- session creation and expired-session cleanup
- claiming a queued operation
- completing/failing an operation and writing its audit event
- settings updates

Do not hold a database transaction open while executing Docker, network, archive, or filesystem work.

---

## 10. State models

### 10.1 Operation state machine

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: worker claims
    running --> succeeded: all stages complete
    running --> failed: handled failure
    running --> interrupted: Worldweaver restarts
    interrupted --> [*]
    failed --> [*]
    succeeded --> [*]
```

Rules:

- only the worker changes `queued` to `running`
- only one destructive operation may be `running`
- operations are never deleted automatically
- startup changes stale `running` records to `interrupted`
- retries create a new operation linked in `details_json`; they do not mutate history back to `queued`

### 10.2 Derived shard runtime state

```mermaid
stateDiagram-v2
    [*] --> missing
    missing --> stopped: valid manifest, no container
    stopped --> starting: start/create operation running
    starting --> running: container running and ready
    starting --> unhealthy: container running, readiness failed
    starting --> stopped: start failed and container absent/stopped
    running --> stopping: stop/delete/restore operation running
    running --> unhealthy: readiness lost
    unhealthy --> running: readiness recovered
    unhealthy --> stopping: stop requested
    stopping --> stopped: container stopped
    stopped --> running: external start detected and ready
    stopped --> inconsistent: labels/config mismatch
    running --> inconsistent: labels/config mismatch
    inconsistent --> stopped: owner reconciles
    inconsistent --> running: owner reconciles
```

`missing` means the requested manifest does not exist. It is not displayed as a shard.

UI overlays the current operation on the derived runtime state. For example:

```text
runtime=running + operation=backup/running -> "Backing up"
runtime=stopped + operation=restore/running -> "Restoring"
runtime=running + operation=delete/running -> "Deleting"
```

### 10.3 Shard creation sequence

```mermaid
sequenceDiagram
    actor Owner
    participant Route as SvelteKit action
    participant UC as CreateShard use case
    participant Queue as Operation queue
    participant Driver as ServerDriver
    participant FS as Filesystem adapter
    participant Compose as Compose renderer
    participant Docker as ContainerRuntime

    Owner->>Route: submit validated form
    Route->>UC: create request + owner context
    UC->>Driver: parseCreateInput
    UC->>Queue: enqueue CREATE_SHARD
    Route-->>Owner: operation ID

    Queue->>FS: create exclusive tmp workspace
    Queue->>Driver: createManifest
    Queue->>Driver: createDeployment
    Queue->>Compose: validate policy + render
    Queue->>FS: write manifest/.env/compose atomically
    Queue->>Docker: validateCompose
    Queue->>FS: atomic move tmp -> final shard path
    Queue->>Docker: pull
    Queue->>Docker: up
    Queue->>Docker: inspect/readiness
    Queue-->>UC: succeeded or failed
```

Atomicity rule:

- before the move, the shard is not visible in the shard list
- after the move, the workspace remains even if image pull/start fails
- failure evidence is preserved
- no failure handler deletes `data/` automatically

### 10.4 Start and stop sequence

```mermaid
sequenceDiagram
    actor Owner
    participant Route
    participant UC as Lifecycle use case
    participant Runtime
    participant Driver
    participant Audit

    Owner->>Route: Start shard
    Route->>UC: start(shardId)
    UC->>UC: authenticate, validate manifest, check no conflict
    UC->>Runtime: up(compose, project)
    UC->>Runtime: inspect until running
    UC->>Driver: evaluate readiness rule
    UC->>Audit: record start result
    UC-->>Route: derived state

    Owner->>Route: Stop shard
    Route->>UC: stop(shardId)
    UC->>Driver: gracefulStopCommand
    alt command available
      UC->>Runtime: execute command
    end
    UC->>Runtime: stop with timeout
    UC->>Audit: record stop result
```

### 10.5 Live-log data flow

```mermaid
sequenceDiagram
    actor Owner
    participant SSE as Log SSE endpoint
    participant Auth
    participant Manifest
    participant Runtime
    participant Docker

    Owner->>SSE: GET /shards/:id/logs
    SSE->>Auth: validate session
    SSE->>Manifest: resolve ID to valid shard
    SSE->>Runtime: streamLogs(container, AbortSignal)
    Runtime->>Docker: docker logs --follow --tail 200
    Docker-->>Runtime: log bytes
    Runtime-->>SSE: byte stream
    SSE-->>Owner: SSE data events
    Owner--xSSE: disconnect
    SSE->>Runtime: abort child process
```

### 10.6 Backup sequence

```mermaid
sequenceDiagram
    actor Owner
    participant Queue
    participant Driver
    participant Runtime
    participant Backup
    participant FS

    Owner->>Queue: enqueue BACKUP
    Queue->>Driver: prepareBackup
    Driver->>Runtime: save commands or stop requirement
    Queue->>Backup: archive data into temporary file
    Backup->>Backup: calculate SHA-256
    Backup->>FS: atomically publish archive + manifest
    Queue->>Runtime: resume saving/start if needed
    Queue-->>Owner: backup metadata
```

### 10.7 Restore sequence

```mermaid
sequenceDiagram
    actor Owner
    participant Queue
    participant Runtime
    participant Backup
    participant FS

    Owner->>Queue: enqueue RESTORE after confirmation
    Queue->>Backup: verify selected checksum
    Queue->>Runtime: stop shard
    Queue->>Backup: create safety backup
    Queue->>FS: extract into isolated temporary directory
    Queue->>FS: validate paths, size, links, file count
    Queue->>FS: atomic swap data -> old, restored -> data
    Queue->>Runtime: start shard
    Queue->>Runtime: verify readiness
    alt readiness succeeds
      Queue->>FS: retain safety backup, remove old temp
    else readiness fails
      Queue->>FS: retain all evidence, do not auto-roll back
    end
```

### 10.8 Startup reconciliation

```mermaid
sequenceDiagram
    participant Boot as Startup coordinator
    participant DB
    participant FS
    participant Runtime
    participant View as Reconciliation report

    Boot->>DB: backup DB if migration needed
    Boot->>DB: run migrations
    Boot->>DB: mark running operations interrupted
    Boot->>FS: scan and validate shard manifests
    Boot->>Runtime: list Worldweaver-labeled containers
    Boot->>Boot: correlate manifests and containers
    Boot->>View: record missing/orphaned/inconsistent findings
    Note over Boot: never delete or recreate automatically
```

---

## 11. Operation conflict matrix

`start`, `stop`, metrics, and log streaming are not queued unless a conflicting destructive operation exists.

| Existing operation | Start | Stop | Logs | Command | Backup | Restore | Update | Delete |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| None | Allow | Allow | Allow | If running | Queue | Queue | Queue | Queue |
| Create | Reject | Reject | Allow when container exists | Reject | Reject | Reject | Reject | Reject |
| Backup | Allow only if backup protocol permits | Reject | Allow | Reject | Reject | Reject | Reject | Reject |
| Restore | Reject | Reject | Allow for diagnostics | Reject | Reject | Reject | Reject | Reject |
| Update | Reject | Reject | Allow for diagnostics | Reject | Reject | Reject | Reject | Reject |
| Delete | Reject | Reject | Allow until container removal | Reject | Reject | Reject | Reject | Reject |

Simplification rule: because only one destructive operation runs globally, the implementation may reject more combinations than strictly necessary. It must never allow a combination marked `Reject`.

---

## 12. Route contract

The exact visual layout comes from design documents. Server behavior follows this table.

| Route | Method | Auth | Purpose | Calls |
|---|---|---|---|---|
| `/health` | GET | No | process, DB, root, Docker diagnostics | health use case |
| `/setup` | GET/POST | setup token | create first owner | setup use case |
| `/login` | GET/POST | No | owner login | auth use case |
| `/logout` | POST | Yes | delete current session | auth use case |
| `/` | GET | Yes | dashboard and reconciliation summary | list shards, health |
| `/shards` | GET | Yes | shard list | list shards |
| `/shards/new` | GET/POST | Yes | create shard form and enqueue | driver registry, create use case |
| `/shards/[id]` | GET | Yes | shard overview | get shard view |
| `/shards/[id]/start` | POST | Yes | start shard | lifecycle use case |
| `/shards/[id]/stop` | POST | Yes | graceful stop | lifecycle use case |
| `/shards/[id]/restart` | POST | Yes | stop then start | lifecycle use case |
| `/shards/[id]/logs` | GET SSE | Yes | live logs | runtime stream |
| `/shards/[id]/command` | POST | Yes | typed game command | command use case |
| `/shards/[id]/settings` | GET/POST | Yes | typed supported settings | settings use case |
| `/shards/[id]/backups` | GET | Yes | backup list | backup adapter |
| `/shards/[id]/backups/create` | POST | Yes | enqueue backup | operation queue |
| `/shards/[id]/backups/[backupId]/restore` | POST | Yes | enqueue restore | operation queue |
| `/shards/[id]/delete` | POST | Yes | move to trash | delete use case |
| `/operations/[id]` | GET | Yes | operation progress | operation persistence |
| `/settings` | GET/POST | Yes | panel port ranges and diagnostics | settings use case |

All state-changing routes:

- require owner session
- require same-origin request validation
- validate body server-side
- return a stable error code
- write audit events when the action is accepted or rejected for a security-sensitive reason

---

## 13. Security requirements

### 13.1 Docker

Worldweaver may execute only a fixed command vocabulary.

Allowed executable names in application code:

```text
docker
tar
zstd
```

Prefer Bun/Node APIs for hashing and file operations. External tools require the guarded process runner.

No command may use:

- `shell: true`
- `sh -c`
- `bash -c`
- backticks
- string concatenation to form a command line
- an executable path supplied by a request

### 13.2 Compose policy

The central deployment spec and renderer must guarantee:

- release-controlled image reference
- one bind mount: shard `data/` to driver-declared container data path
- no mount of `/var/run/docker.sock`
- bridge networking
- only driver-declared ports
- memory, CPU, and process limits
- fixed Worldweaver labels
- no privileged mode
- no host PID/IPC/network/user namespace
- no devices
- no arbitrary command or entrypoint
- no arbitrary capabilities
- stop grace period
- `no-new-privileges`

Each released image profile must have a compatibility test. Do not assume `cap_drop: ALL` works for every upstream image.

### 13.3 Authentication

- when no owner exists, generate a new setup token at each process start, print it once, and store only its SHA-256; a restart invalidates the previous token
- setup route disabled permanently after owner exists
- Argon2id through asynchronous `Bun.password.hash()` with `memoryCost: 65536` KiB and `timeCost: 3`; store the PHC string exactly as returned
- opaque session token generated from 32 random bytes and encoded as base64url
- only token hash stored
- `HttpOnly`, `SameSite=Strict`
- `Secure` when configured origin uses HTTPS
- 30-day absolute session expiration; update `last_seen_at` at most once every 15 minutes to avoid write amplification
- at most five failed login attempts per 15 minutes for the same normalized username and source address; use a bounded in-memory map and clear it on restart
- no JWT
- no password or token in logs

### 13.4 Filesystem

- fixed root
- canonical path check
- no symlink traversal
- exclusive shard creation
- atomic writes
- no `0777`
- no browser-supplied path
- archive preflight and post-extraction validation
- failed destructive operations retain evidence

### 13.5 External catalog

- HTTPS only
- request timeout
- response-size cap
- typed response parsing
- no trusting catalog filenames as host paths
- checksum verification when a downloadable artifact is managed by Worldweaver
- exact selected project/version IDs stored in manifest

---

## 14. Failure-mode matrix

| Failure | Required behavior | Data-loss risk | Automatic action |
|---|---|---:|---|
| Docker socket unavailable at boot | health degraded; block mutations; UI diagnostic | None | Retry health checks only |
| SQLite cannot open | fail startup with clear log | Possible metadata loss | Do not recreate DB |
| Migration fails | restore pre-migration copy; fail startup | High | Automatic DB restore allowed only when verified |
| Invalid shard manifest | quarantine from normal operations; show error | None | Do not rewrite |
| Duplicate shard slug | reject before workspace creation | None | None |
| Port becomes occupied after selection | fail Compose start; retain workspace | None | Do not choose another silently |
| Image pull fails | operation failed; retain workspace | None | Manual retry creates new operation |
| Container starts then exits | operation failed; preserve logs | Low | Do not delete data |
| Readiness timeout | mark unhealthy/failed stage; container may remain running | Low | Owner chooses stop or inspect |
| Worldweaver restarts during create | operation interrupted; reconcile tmp/final/container | Medium | No auto-resume |
| Worldweaver restarts during backup | discard incomplete temp archive after path validation | Low | Keep existing backups |
| Worldweaver restarts during restore | mark interrupted; preserve original/safety/temp paths | High | Block shard until manual recovery path is chosen |
| Backup checksum mismatch | refuse restore | High | None |
| Disk full during archive | fail; remove incomplete temp archive only | Low | None |
| RCON unavailable | command fails; shard may remain running | None | Do not expose raw TTY |
| Modrinth unavailable | reject/failed operation with retry advice | None | No infinite retry |
| Trash move fails | shard remains in original location; do not remove DB/history | Medium | None |
| Orphaned labeled container | show reconciliation warning | None | Never delete automatically |
| Manifest without container | derive stopped state | None | Owner may start/recreate |
| Container labels disagree with manifest | mark inconsistent; block destructive mutation | Medium | Manual reconciliation |

---

## 15. Testing architecture

### 15.1 Test layers

```mermaid
flowchart TB
    Unit[Unit tests: pure policies, validation, parsing]
    Adapter[Adapter tests: SQLite, filesystem, command construction]
    Docker[Docker integration tests: real daemon, disposable root]
    E2E[Browser E2E: built app and real/fake runtime]
    Smoke[Clean-host release smoke test]

    Unit --> Adapter --> Docker --> E2E --> Smoke
```

### 15.2 Required test isolation

All automated tests must use:

```text
WORLDWEAVER_ROOT=/tmp/worldweaver-tests/<run-id>
```

Docker tests must add:

```text
worldweaver.test-run=<run-id>
```

Cleanup may remove only resources with the matching test-run label.

Automated tests must fail immediately if the configured root equals `/srv/worldweaver`.

### 15.3 Test doubles

Provide:

- `FakeContainerRuntime`
- temporary filesystem fixture
- in-memory or temporary-file SQLite database
- `FakeCatalogClient`
- deterministic clock helper
- deterministic ID helper

Do not mock internal use-case functions. Substitute only external/privileged boundaries.

### 15.4 Core test matrix

| Area | Unit | Adapter | Docker | E2E |
|---|---:|---:|---:|---:|
| Slug and input validation | Required | — | — | Required |
| Path confinement and symlinks | Required | Required | — | — |
| Manifest parse/write | Required | Required | — | — |
| Compose policy/rendering | Required | Required | Required | — |
| SQLite migrations | — | Required | — | — |
| Auth/session/origin | Required | Required | — | Required |
| Operation state transitions | Required | Required | — | Required |
| Port selection | Required | Required | Optional | — |
| Docker command construction | Required | Required | Required | — |
| Paper create/start/stop | — | — | Required | Required |
| Logs and child cancellation | Required | Required | Required | Required |
| RCON command restrictions | Required | — | Required | Required |
| Backup archive/checksum | Required | Required | Required | Required |
| Restore atomic swap | Required | Required | Required | Required |
| Reconciliation | Required | Required | Required | Required |
| Modrinth parser | Required | Required | — | Required |
| Core Keeper lifecycle | — | — | Required | Required |

### 15.5 Required commands before handoff

Every task runs the applicable commands:

```bash
bun install --frozen-lockfile
bun run check
bun test
bun run build
```

Tasks touching Docker also run:

```bash
RUN_DOCKER_TESTS=1 bun test tests/docker
```

Release tasks also run:

```bash
docker build -t worldweaver:test .
docker compose -f compose.yaml config --quiet
```

Do not claim tests passed if a command was skipped. State why it was skipped.

---

## 16. Delivery phases and review gates

The phases below are sequential. Tasks inside a phase may run in parallel only when their prerequisites allow it.

---

# Phase 0 — Repository and design baseline

## 🟡 WW-000 — Freeze source documents

**Prerequisites:** Approved implementation plan and initial design documents.  
**Goal:** Make the exact planning inputs discoverable in the repository.

**Create:**

```text
docs/product/
docs/architecture/
docs/decisions/
docs/decisions/open-questions.md
```

**Steps:**

1. Copy the approved implementation plan into `docs/architecture/implementation-plan-v0.5.md`.
2. Copy approved design documents into `docs/product/` without rewriting them.
3. Add `docs/README.md` explaining document precedence.
4. Record unresolved conflicts in `open-questions.md`.
5. Do not begin feature implementation while a blocking conflict exists.

**Acceptance:**

- all source documents are version-controlled
- each document has version/date/status metadata
- no unresolved blocking conflict is hidden

---

## ✅ WW-001 — Scaffold SvelteKit, Tailwind, and shadcn-svelte

**Prerequisites:** WW-000.  
**Goal:** Produce the canonical project scaffold.

**Commands:**

```bash
bun x sv create worldweaver --add tailwindcss
cd worldweaver
bun x shadcn-svelte init --preset b1VlItuK
```

**Steps:**

1. Use TypeScript.
2. Use SvelteKit and Svelte 5 defaults compatible with the plan.
3. Install and configure `svelte-adapter-bun`.
4. Commit generated `components.json`, global CSS, aliases, and `bun.lock` before app-specific changes.
5. Record exact Bun, `sv`, and shadcn-svelte CLI versions in `docs/development/bootstrap.md`.
6. Add only the initial shadcn components listed in the implementation plan.

**Tests:**

```bash
bun run check
bun run build
```

**Acceptance:** clean scaffold builds and runs under Bun.

**Do not:** manually recreate preset output or add a second UI framework.

---

## 🟡 WW-002 — Establish scripts and quality checks

**Prerequisites:** WW-001.  
**Goal:** Make all later task validation consistent.

**Required package scripts:**

```json
{
  "dev": "vite dev",
  "build": "vite build",
  "preview": "vite preview",
  "check": "svelte-kit sync && svelte-check --tsconfig ./tsconfig.json",
  "test": "bun test",
  "test:docker": "RUN_DOCKER_TESTS=1 bun test tests/docker"
}
```

Keep scaffold-provided lint/format scripts if present. Do not switch tooling during v0.1.

**Create:** CI workflow running install, check, test, and build on every change.

**Acceptance:** a deliberately broken TypeScript file fails CI.

---

## 🟡 WW-003 — Create the application shell from design docs

**Prerequisites:** WW-001 and approved navigation designs.  
**Goal:** Implement layout only, without server operations.

**Create:**

- authenticated application shell placeholder
- navigation entries: Dashboard, Shards, Backups, Settings
- responsive desktop/mobile layout per design docs
- loading, empty, warning, and error presentation primitives

**Tests:**

- keyboard navigation
- visible focus states
- mobile viewport smoke test
- no inaccessible unlabeled controls

**Acceptance:** shell matches design docs with placeholder data.

**Do not:** connect Docker or SQLite.

---

## ❌ WW-004 — Write initial ADRs

**Prerequisites:** WW-000.  
**Goal:** Lock decisions agents are most likely to re-litigate.

**Create:**

```text
docs/decisions/ADR-001-modular-monolith.md
docs/decisions/ADR-002-manifest-source-of-truth.md
docs/decisions/ADR-003-central-compose-renderer.md
docs/decisions/ADR-004-single-operation-worker.md
docs/decisions/ADR-005-no-raw-compose-v0.1.md
```

Each ADR contains context, decision, consequences, rejected alternatives, and change trigger.

**Acceptance:** ADRs agree with this plan and v0.5.

### Phase 0 gate 🟡

Do not continue unless:

- ✅ scaffold builds with Bun
- ✅ preset output is committed
- 🟡 design documents are present (implementation plan & execution plan exist, but no `docs/product/` or `docs/decisions/`)
- ✅ document conflicts are resolved or marked non-blocking
- ❌ CI is green (no CI workflow exists)

---

# Phase 1 — Domain spine and module boundaries

## 🟡 WW-010 — Create module directories and import rules

**Prerequisites:** Phase 0 gate.  
**Goal:** Establish the modular-monolith shape before business logic spreads.

Create the repository structure from section 6 with placeholder `index.ts` files only where necessary.

Add a short `README.md` inside:

- `core/`
- `contracts/`
- `drivers/`
- `adapters/`
- `use-cases/`

Each README states allowed and forbidden imports.

**Test:** build succeeds with no circular imports.

**Acceptance:** routes do not import concrete adapters.

---

## ✅ WW-011 — Implement domain types and error codes

**Prerequisites:** WW-010.  
**Goal:** Define canonical vocabulary once.

**Create:**

- `core/shard.ts`
- `core/operation.ts`
- `core/deployment.ts`
- `core/runtime-state.ts`
- `core/errors.ts`

Implement exact contracts from section 7.

**Tests:**

- valid/invalid manifest fixtures
- immutable-field comparison helper
- error serialization hides causes/stacks

**Acceptance:** no Bun, SvelteKit, Docker, SQLite, or UI imports in core.

---

## ✅ WW-012 — Implement validation policies

**Prerequisites:** WW-011.  
**Goal:** Centralize validation that protects boundaries.

Implement:

- slug validation
- display-name length and control-character rules
- port and protocol validation
- memory/CPU/PID ranges
- driver ID validation
- manifest version validation
- image reference must be release-controlled

**Tests:** table-driven boundary tests and malicious strings.

**Acceptance:** validation functions return typed results or stable `WorldweaverError` codes.

---

## ✅ WW-013 — Define `ServerDriver` and registry

**Prerequisites:** WW-011.  
**Goal:** Preserve extension without a plugin system.

**Create:**

- `contracts/server-driver.ts`
- `drivers/registry.ts`

Registry is an explicit map of built-in driver objects. Unknown IDs fail with `DRIVER_NOT_FOUND`.

**Tests:**

- duplicate driver ID rejected during startup
- unknown driver rejected
- registry returns exact built-in driver

**Do not:** use dynamic imports, filesystem discovery, package plugins, inheritance, or user-supplied code.

---

## ✅ WW-014 — Implement deployment policy and central Compose renderer

**Prerequisites:** WW-011 and WW-012.  
**Goal:** Create one security choke point for every shard deployment.

**Create:**

- `adapters/compose/policy.ts`
- `adapters/compose/render.ts`

Renderer accepts only `ShardManifestV1`, `ShardDeploymentSpec`, and trusted workspace paths.

Generated Compose must include:

- stable project and container names
- release-controlled image
- `.env`
- one managed data bind mount
- required ports
- resource limits
- restart policy
- stop grace period
- Worldweaver labels
- tested security options

**Tests:**

- deterministic snapshot for a fixed manifest
- reject missing limits
- reject mount outside shard data
- reject socket mount
- reject unknown label override
- reject host networking and privileged settings by construction

**Acceptance:** drivers cannot provide raw YAML.

---

## ✅ WW-015 — Create the composition root

**Prerequisites:** WW-013 and WW-014.  
**Goal:** Ensure concrete dependencies are wired in one place.

**Create:** `src/lib/server/composition.ts`.

It constructs and exports an application services object. During this task, use placeholders/fakes for adapters not implemented yet.

**Acceptance:** SvelteKit routes import application services from the composition root or use-case entry points, not adapter constructors.

### Phase 1 gate ✅

- ✅ domain code has no framework imports
- ✅ central renderer exists
- ✅ no driver can emit raw Compose
- ✅ import direction is reviewable
- ✅ tests cover malformed manifests and deployment policy

---

# Phase 2 — Filesystem, database, and owner authentication

## ✅ WW-020 — Implement root bootstrap and permission checks

**Prerequisites:** Phase 1 gate.  
**Goal:** Safely create and validate `/srv/worldweaver`.

**Create:** `adapters/filesystem/root.ts`.

Behavior:

1. read `WORLDWEAVER_ROOT`, default `/srv/worldweaver`
2. require an absolute path
3. reject `/`, `/etc`, `/var`, `/home`, and other unsafe broad roots
4. create fixed subdirectories
5. verify read/write/rename behavior
6. refuse startup if the root is a symlink
7. refuse tests that target production root

**Tests:** temporary roots, symlink root, unwritable root, unsafe root.

---

## ✅ WW-021 — Implement path guard and atomic file helpers

**Prerequisites:** WW-020.  
**Goal:** Make path safety reusable and mandatory.

Implement:

- `resolveShardWorkspace(family, slug)`
- `resolveShardData(manifest)`
- `assertInside(base, candidate)`
- `assertNoSymlinkComponents(path)`
- `writeJsonAtomic(path, value, mode)`
- `writeTextAtomic(path, value, mode)`
- `moveAtomic(source, destination)`
- exclusive directory creation

**Tests:**

- `..`, dot, slash, encoded-looking strings
- symlink at every path component
- destination collision
- failed temporary write does not replace original

**Acceptance:** no feature code uses string-concatenated paths.

---

## ✅ WW-022 — Implement SQLite connection and migrations

**Prerequisites:** WW-020.  
**Goal:** Create the exact minimal database schema.

**Create:**

- `adapters/persistence/database.ts`
- `adapters/persistence/migrations.ts`
- `migrations/0001_initial.sql`

Apply pragmas from the implementation plan. Migrations run inside transactions where SQLite permits.

Before any non-initial migration, create a verified copy under `migration-backups/`.

**Tests:**

- fresh migration
- repeat startup is idempotent
- migration order
- failure leaves previous schema usable
- foreign keys enabled

---

## ✅ WW-023 — Implement persistence modules

**Prerequisites:** WW-022.  
**Goal:** Keep SQL out of use cases.

Create focused modules:

- `owner-store.ts`
- `session-store.ts`
- `operation-store.ts`
- `audit-store.ts`
- `settings-store.ts`

Use prepared statements. Do not build a generic repository class.

**Tests:** CRUD and transaction behavior against a temporary DB.

---

## ✅ WW-024 — Implement first-run setup token

**Prerequisites:** WW-020 and WW-023.  
**Goal:** Prevent an exposed uninitialized panel from being claimed without host access.

Behavior:

1. if owner exists, setup is disabled
2. on every process start without an owner, generate 32 random bytes, encode as base64url, and invalidate any previous token
3. store only SHA-256 in `secrets/setup-token.sha256`
4. print plaintext token once to container logs for that process start
5. setup form requires token, username, password, confirmation
6. consume token and create owner transactionally
7. remove token file after success

**Tests:** invalid, reused, expired-by-restart policy, concurrent setup requests.

**Acceptance:** no plaintext token is persisted.

---

## ✅ WW-025 — Implement sessions and authentication hooks

**Prerequisites:** WW-023 and WW-024.  
**Goal:** Protect all private routes.

Implement:

- asynchronous Argon2id hashing through `Bun.password.hash()` with `algorithm: 'argon2id'`, `memoryCost: 65536`, and `timeCost: 3`
- passwords from 12 to 128 Unicode characters; do not silently truncate
- opaque session tokens generated from 32 random bytes and encoded as base64url
- SHA-256 token storage
- cookie settings
- session expiry
- logout
- `hooks.server.ts` owner lookup
- same-origin checks for mutation requests
- login throttling: five failures per 15 minutes per normalized username plus source address, stored in a bounded in-memory map
- 30-day absolute sessions with `last_seen_at` updated at most once per 15 minutes

**Tests:**

- correct/incorrect password
- cookie flags
- expired session
- logout invalidation
- cross-origin mutation rejected
- login throttling does not disclose username existence

---

## 🟡 WW-026 — Build setup, login, and logout UI

**Prerequisites:** WW-003, WW-024, WW-025.  
**Goal:** Complete the first secure user journey.

Follow design docs. Server actions remain authoritative.

**E2E tests:**

- uninitialized app redirects to setup
- invalid token error
- owner creation
- setup route disabled afterward
- login/logout
- protected page redirect

### Phase 2 gate ✅

- ✅ production root cannot be used by tests (`isTestRoot()` check)
- ✅ setup token is host-verifiable and one-use
- ✅ all private routes are protected
- ✅ SQLite migrations are repeatable
- ✅ path guard security tests pass

---

# Phase 3 — Privileged host adapters

## ✅ WW-030 — Implement guarded process runner

**Prerequisites:** Phase 2 gate.  
**Goal:** Make subprocess execution safe and testable.

**Create:** `adapters/runtime/process-runner.ts`.

Requirements:

- executable plus argument array only
- no shell option exposed
- timeout and abort support
- maximum stdout/stderr capture
- stream mode for logs
- child termination on abort
- structured result with exit code
- redaction callback
- safe executable allowlist

**Tests:**

- arguments containing spaces/metacharacters remain one argument
- timeout kills child
- abort kills child
- output cap
- rejected executable
- secret redaction

---

## ✅ WW-031 — Implement Docker CLI runtime adapter

**Prerequisites:** WW-030.  
**Goal:** Implement `ContainerRuntime` without leaking command details.

Use fixed Docker command builders. Verify ownership labels before `execute`, `stop`, or `down` when a container already exists.

**Tests:**

- exact argv snapshots
- nonzero exit conversion to safe error
- invalid container name never reaches runner
- logs abort closes child
- stats parser handles missing/stopped container

**Docker integration:** disposable test container with test-run label.

---

## ✅ WW-032 — Implement manifest repository and scanner

**Prerequisites:** WW-021 and WW-011.  
**Goal:** Read and write the filesystem source of truth.

Implement:

- create manifest atomically
- read by shard ID through scan/index in memory
- list valid manifests
- report invalid manifests separately
- detect duplicate IDs/slugs
- no automatic rewrite

For v0.1, an O(number of shards) scan is acceptable.

**Tests:** invalid JSON, unsupported schema, duplicate ID, symlinked manifest, changed immutable fields.

---

## ❌ WW-033 — Resolve UID/GID and capability profile

**Prerequisites:** WW-030 and Docker test environment.  
**Goal:** Produce tested permission profiles instead of insecure guesses.

This is an engineering compatibility task, not a product feature.

**Deliverables:**

- `docs/security/container-permissions.md`
- `docs/decisions/ADR-006-container-permission-profile.md`
- test fixtures proving the profile
- constants consumed by Compose renderer

**Test at minimum:**

1. Worldweaver container creates root, manifests, `.env`, data, backups.
2. Minecraft image initializes and writes `/data`.
3. Worldweaver can later edit allowed files and archive data.
4. No directory uses `0777`.
5. Remove capabilities one by one to identify the minimum compatible set where practical.
6. Confirm `no-new-privileges` compatibility.

**Stop condition:** if a secure non-`0777` profile cannot be established, do not proceed to release implementation.

---

## ✅ WW-034 — Implement deployment validation pipeline

**Prerequisites:** WW-014, WW-031, WW-033.  
**Goal:** Ensure generated Compose is both policy-valid and Docker-valid.

Pipeline:

1. validate manifest
2. validate deployment spec
3. render Compose
4. write temporary Compose
5. run `docker compose config --quiet`
6. parse rendered config only if needed to confirm fixed invariants
7. publish Compose atomically

**Tests:** malformed image, missing limit, duplicate port, invalid mount, Docker config failure.

---

## ✅ WW-035 — Implement health diagnostics

**Prerequisites:** WW-020, WW-022, WW-031.  
**Goal:** Expose safe operational readiness.

`/health` reports separately:

- process alive
- DB open and queryable
- root writable
- Docker socket usable
- Compose plugin usable
- migration state

Public response is minimal. Authenticated settings UI may show detailed safe diagnostics.

**Acceptance:** mutation use cases fail closed when Docker/root health is unavailable.

### Phase 3 gate 🟡

- ✅ no shell execution exists (argument-array only)
- ✅ Docker argv is covered by tests
- ✅ ownership labels are checked (`worldweaver.*` labels on containers)
- ❌ secure filesystem profile is documented and tested (WW-033 not done)
- ✅ Compose validation has one central path

---

# Phase 4 — Operations, ports, and reconciliation

## ✅ WW-040 — Implement operation store state transitions

**Prerequisites:** WW-023 and WW-011.  
**Goal:** Enforce legal transitions.

Implement functions:

- enqueue
- claimNext
- updateStage
- succeed
- fail
- interruptRunningOnStartup
- get/list

Illegal transitions raise `SHARD_STATE_CONFLICT` or an internal invariant error.

**Tests:** state-transition table, concurrent claim transaction, immutable history.

---

## ✅ WW-041 — Implement single destructive-operation worker

**Prerequisites:** WW-040.  
**Goal:** Execute one queued destructive operation at a time.

Requirements:

- one in-process loop
- starts after startup reconciliation
- claims transactionally
- dispatches by explicit operation kind map
- records correlation ID
- catches and serializes expected errors
- unexpected errors become `INTERNAL_ERROR` with private stack log
- graceful application shutdown stops claiming new work

**Do not:** auto-retry or auto-resume.

---

## ✅ WW-042 — Implement port selection

**Prerequisites:** WW-032 and WW-031.  
**Goal:** Allocate ports without a new reservation subsystem.

Algorithm:

1. validate configured range
2. collect ports from valid manifests
3. collect published ports from Docker
4. scan lowest to highest
5. choose first free protocol-specific port
6. include chosen port in manifest before final workspace publication

The global worker prevents allocation races.

**Tests:** TCP/UDP separation, exhausted range, collision, invalid manual port, panel port reserved.

---

## 🟡 WW-043 — Implement audit events

**Prerequisites:** WW-023.  
**Goal:** Record security-sensitive and destructive actions.

Required actions:

```text
owner.created
session.login.success
session.login.failed
session.logout
shard.create.requested
shard.start
shard.stop
shard.command
shard.settings.changed
backup.created
backup.restore.requested
shard.deleted_to_trash
trash.purged
operation.failed
security.request.rejected
```

Never record passwords, setup tokens, session tokens, RCON passwords, or full environment files.

---

## ❌ WW-044 — Implement startup reconciliation

**Prerequisites:** WW-032, WW-031, WW-040.  
**Goal:** Produce a deterministic view after restart or external Docker changes.

Implement correlation by `worldweaver.shard-id`.

Classify:

- manifest + matching container
- manifest + no container
- labeled container + no manifest
- duplicate label
- label mismatch
- invalid manifest
- interrupted operation
- abandoned tmp directory

Rules:

- never delete automatically
- never recreate automatically
- block mutation on inconsistent shard
- present owner-safe recovery instructions

**Tests:** full classification matrix with fake runtime and filesystem fixtures.

---

## 🟡 WW-045 — Implement shard query use cases and dashboard data

**Prerequisites:** WW-044.  
**Goal:** Provide stable view models to UI.

View model includes:

- identity
- driver/display labels
- connection address/ports
- derived runtime state
- current operation overlay
- current stats when requested
- reconciliation warnings
- allowed actions

Routes must not derive state independently.

### Phase 4 gate 🟡

- ✅ one worker claims safely
- ✅ illegal operation transitions fail
- ✅ port allocation is deterministic
- ❌ startup reconciliation never mutates Docker/filesystem (WW-044 not done)
- ❌ UI can render fake shard states without Docker

---

# Phase 5 — Minecraft Paper vertical slice

## 🟡 WW-050 — Pin and document Minecraft image contract

**Prerequisites:** Phase 4 gate and WW-033.  
**Goal:** Freeze the upstream image behavior Worldweaver relies on.

Use the approved `itzg/minecraft-server` release reference pinned by digest for release builds.

Document and test required behavior:

- `/data` persistence
- `EULA=TRUE`
- `TYPE=PAPER`
- exact `VERSION`
- memory configuration
- RCON enabled and accessible only inside container
- bundled `rcon-cli`
- readiness command/log behavior
- graceful stop

**Deliverables:** ADR and Docker compatibility test.

**Do not:** use `latest` in release manifests.

---

## ✅ WW-051 — Implement Paper driver

**Prerequisites:** WW-050 and WW-013.  
**Goal:** Convert validated Paper input into manifest and deployment spec.

Create input:

- display name
- slug
- Minecraft version
- memory MB
- CPU limit
- automatic/manual port
- online mode
- whitelist enabled

Generate 32 random bytes, encode them as base64url, and write the result as the RCON password in `.env`, never in the manifest. The central environment writer must allow only keys matching `^[A-Z][A-Z0-9_]*$` and reject NUL/newline characters in values.

**Tests:** input validation, deterministic manifest with fake clock/ID, deployment spec snapshot.

---

## ✅ WW-052 — Implement create-shard operation handler

**Prerequisites:** WW-021, WW-034, WW-041, WW-042, WW-051.  
**Goal:** Implement the creation sequence exactly.

Stages:

```text
validate
reserve-operation
select-port
create-temp-workspace
write-artifacts
validate-compose
publish-workspace
pull-image
start-container
wait-readiness
complete
```

On failure:

- update operation with exact stage
- preserve final workspace if already published
- preserve logs
- clean only validated temporary artifacts that are safe to remove

**Tests:** inject failure at every stage and assert resulting filesystem/operation state.

---

## 🟡 WW-053 — Build Paper creation UI

**Prerequisites:** WW-003 and WW-052.  
**Goal:** Implement the design-approved flow.

Requirements:

- show only supported inputs
- server-side validation errors mapped to fields
- EULA acknowledgement
- operation progress page
- no raw image/env/Compose options
- no blocking request while Docker pulls/starts

**E2E:** submit -> operation -> success/failure presentation.

---

## 🟡 WW-054 — Implement lifecycle use cases

**Prerequisites:** WW-031, WW-032, WW-051.  
**Goal:** Start, stop, and restart a Paper shard.

Rules:

- validate manifest and ownership labels
- block when conflicting operation exists
- start uses existing generated Compose
- stop sends RCON `stop`, waits, then Compose stop if required
- restart is explicit stop then start with audit events
- do not recreate Compose during a simple start unless validation detects a stale generated artifact

**Tests:** fake runtime sequence tests and real Docker lifecycle test.

---

## 🟡 WW-055 — Implement readiness evaluation

**Prerequisites:** WW-050 and WW-031.  
**Goal:** Determine when Paper is usable.

Use the pinned image's tested internal health/readiness mechanism. Encapsulate it in the Paper driver profile.

Requirements:

- bounded timeout
- polling interval
- abort support
- differentiate container exited vs timeout
- retain recent safe logs on failure

**Tests:** ready, timeout, exit, abort.

---

## 🟡 WW-056 — Build shard list and overview UI

**Prerequisites:** WW-045 and design docs.  
**Goal:** Render actual shard view models.

Display:

- display name
- driver label
- runtime state
- operation state
- address/port
- CPU/RAM when available
- warnings
- allowed actions

Do not expose raw Docker IDs by default.

---

## ❌ WW-057 — Paper persistence test

**Prerequisites:** WW-052 and WW-054.  
**Goal:** Prove shard data survives container recreation.

Automated Docker test:

1. create shard
2. wait ready
3. create a recognizable file/data change under `/data`
4. stop and remove container only
5. start from same Compose/workspace
6. verify data remains
7. clean test resources by test-run label

**Acceptance:** required release gate.

### Phase 5 gate — Paper vertical slice 🟡

From a clean disposable host/root:

1. ⬜ start Worldweaver (no Dockerfile/compose.yaml yet)
2. ✅ create owner (via `bun run dev`)
3. ✅ create Paper shard
4. ✅ observe operation progress (via `/pull` SSE)
5. ✅ connect/readiness succeeds (via Docker)
6. ⬜ stop and start shard (untested as full E2E)
7. ❌ recreate container without losing data (no persistence test yet)
8. ❌ restart Worldweaver and reconcile shard correctly (WW-044 not done)

No later game type begins before this gate passes.

---

# Phase 6 — Live management and safe deletion

## ✅ WW-060 — Implement live log SSE

**Prerequisites:** WW-031 and WW-025.  
**Goal:** Stream bounded logs safely.

Requirements:

- auth before stream starts
- resolve container from valid manifest
- initial tail limit
- UTF-8 safe framing
- keepalive comments
- child abort on disconnect
- per-owner connection cap
- no secret lines where upstream logs can be redacted reliably

**Tests:** auth, disconnect cleanup, unavailable container, reconnect.

---

## ✅ WW-061 — Implement Minecraft command use case

**Prerequisites:** WW-050 and WW-031.  
**Goal:** Send game commands without exposing a raw container shell.

Use bundled `rcon-cli` inside the known container.

Validation:

- command is a single bounded string
- reject NUL/control characters
- maximum length
- no Docker argv manipulation because command remains one argv element
- shard must be running

Audit command text according to approved privacy design; redact commands containing configured sensitive patterns if necessary.

**Tests:** argument injection strings, stopped shard, RCON failure.

---

## ✅ WW-062 — Implement current metrics

**Prerequisites:** WW-031.  
**Goal:** Display current CPU, memory, and container uptime.

Use one-shot Docker stats. No historical storage.

Requirements:

- timeout
- parser tests
- null result for stopped/missing container
- poll no faster than design-approved interval

---

## ❌ WW-063 — Implement typed Minecraft settings editor

**Prerequisites:** WW-021, WW-061, design docs.  
**Goal:** Edit only approved `server.properties` fields.

Fields:

- MOTD
- game mode
- difficulty
- max players
- whitelist enabled
- online mode
- view distance
- simulation distance

Algorithm:

1. parse preserving comments/order/unknown keys where practical
2. validate typed changes
3. write temporary file
4. fsync/close
5. atomic replace
6. audit changed field names, not secret values
7. indicate restart requirement

**Tests:** unknown property preservation, CRLF/LF, duplicate keys policy, invalid values, atomic failure.

---

## ❌ WW-064 — Implement deletion to trash

**Prerequisites:** WW-021, WW-031, WW-041.  
**Goal:** Make accidental deletion recoverable.

Flow:

1. confirmation requires exact slug
2. enqueue delete
3. graceful stop
4. Compose down
5. verify no matching running container
6. atomically move complete workspace to `/trash/<timestamp>-<id>-<slug>`
7. audit

Do not purge automatically.

**Tests:** wrong confirmation, stop failure, destination collision, move failure, interrupted delete.

---

## ❌ WW-065 — Implement trash listing and explicit purge

**Prerequisites:** WW-064.  
**Goal:** Allow owner-controlled permanent removal.

Purge requires exact slug plus explicit irreversible confirmation.

Before removal:

- validate path under trash
- ensure no active container has matching shard ID
- refuse symlinked trash entries

**Tests:** path attack, mismatched ID, active container.

### Phase 6 gate

- logs disconnect cleanly
- RCON cannot become shell execution
- metrics do not persist history
- settings preserve unknown data
- deletion never directly removes a live shard workspace

---

# Phase 7 — Backup and restore

## ❌ WW-070 — Implement backup archive adapter

**Prerequisites:** WW-021 and WW-030.  
**Goal:** Create verifiable local backups.

Backup output:

```text
backups/<backup-id>.tar.zst
backups/<backup-id>.json
```

Manifest includes:

- backup schema version
- backup ID
- shard ID
- created time
- shard manifest snapshot/hash
- archive byte size
- SHA-256
- consistency method

Create in a temporary path and publish atomically.

**Tests:** archive contents exclude backups and panel files, checksum, disk-full simulation where possible.

---

## ❌ WW-071 — Implement backup operation

**Prerequisites:** WW-070, WW-041, Paper driver.  
**Goal:** Coordinate game consistency and archive creation.

For Paper:

1. use driver backup preparation
2. send save commands
3. confirm or wait bounded interval
4. archive `data/`
5. always re-enable saving in a `finally` path if disabled
6. record audit and operation result

If online consistency cannot be proven, stop first.

**Failure tests:** command failure, archive failure, re-enable failure, Worldweaver shutdown.

---

## ❌ WW-072 — Implement backup list and create UI

**Prerequisites:** WW-071 and design docs.  
**Goal:** Show backup metadata and create operation progress.

Never derive trust from filename alone; parse and validate backup manifest.

---

## ❌ WW-073 — Implement restore preflight

**Prerequisites:** WW-070.  
**Goal:** Reject unsafe or corrupt backups before touching shard data.

Validate:

- manifest schema
- shard identity
- checksum
- archive preflight paths
- no links/devices
- file count
- total uncompressed size
- individual file size
- available disk-space estimate

**Tests:** malicious archives, checksum mismatch, wrong shard, size limits.

---

## ❌ WW-074 — Implement restore operation

**Prerequisites:** WW-071 and WW-073.  
**Goal:** Restore with a safety backup and atomic swap.

Exact directories:

```text
tmp/<operation-id>/restored-data
tmp/<operation-id>/previous-data
```

Do not extract into live `data/`.

On readiness failure after restore, retain:

- restored data
- previous data or safety backup
- operation logs

Do not automatically choose which version to keep.

**Tests:** failure injection at every stage and restart interruption classification.

### Phase 7 gate

- backup and restore pass real Docker E2E
- corrupted backup cannot modify data
- interrupted restore leaves enough evidence for recovery
- safety backup is created before live data replacement

---

# Phase 8 — Vanilla, Modrinth, and update flow

## ❌ WW-080 — Implement Vanilla driver

**Prerequisites:** Paper gate.  
**Goal:** Add a second Minecraft variant with minimal duplicated logic.

Share plain Minecraft helpers. Do not create a generic plugin framework.

After implementation, review the `ServerDriver` contract:

- remove Paper-only methods
- add only methods proven by both drivers
- document differences

**Tests:** driver snapshot and Docker create/start/stop.

---

## ❌ WW-081 — Implement Modrinth catalog client

**Prerequisites:** WW-030.  
**Goal:** Search and select exact server-compatible versions.

Use native `fetch` in `adapters/catalogs/modrinth.ts`.

Implement only endpoints needed by the approved design flow.

Requirements:

- timeout and abort
- response-size cap
- typed parsing
- stable user agent
- no SDK
- store exact project and version IDs
- distinguish network, rate-limit, invalid-response, and no-compatible-version errors

**Tests:** fixture responses and malformed payloads.

---

## ❌ WW-082 — Freeze Modrinth image integration contract

**Prerequisites:** WW-050 and WW-081.  
**Goal:** Verify the pinned Minecraft image's current Modrinth environment contract.

Deliverables:

- ADR naming exact environment variables
- fixture Compose
- Docker compatibility test with a small approved server-compatible pack
- version-ID persistence proof
- update behavior proof

Do not copy variable names from memory. Use the pinned upstream documentation and test them.

---

## ❌ WW-083 — Implement Modrinth driver and creation UI

**Prerequisites:** WW-082.  
**Goal:** Create a modpack shard from exact selected IDs.

Flow:

1. search project
2. fetch compatible versions
3. owner selects exact version
4. create manifest with IDs and game version/loader metadata
5. deployment uses the verified upstream contract
6. first start readiness is monitored with a longer bounded timeout

**Tests:** catalog fixture E2E and Docker compatibility E2E.

---

## ❌ WW-084 — Implement Worldweaver-managed update operation

**Prerequisites:** WW-071 and WW-083.  
**Goal:** Update only when the owner selects a target version.

Flow:

1. validate target version compatibility
2. create mandatory pre-update backup
3. stop shard
4. write a candidate manifest and environment in temp files
5. validate candidate Compose
6. atomically publish configuration
7. start and verify readiness
8. on failure, present rollback action; do not silently overwrite history

Store previous manifest with the operation details or backup metadata.

**Tests:** backup failure blocks update, invalid target, startup failure, successful update.

### Phase 8 gate

- Vanilla reuses architecture without special route logic
- Modrinth exact IDs are persisted
- upstream integration contract is tested, not assumed
- update cannot proceed without a valid backup

---

# Phase 9 — Core Keeper as the second game family

## ❌ WW-090 — Core Keeper compatibility and security spike

**Prerequisites:** Paper, backup, and reconciliation gates.  
**Goal:** Select and verify the exact Core Keeper image and behavior.

Deliverables:

- pinned image reference policy
- data path
- ports and protocols
- environment contract
- readiness rule
- graceful stop behavior
- backup consistency behavior
- UID/GID/capability compatibility
- ADR and Docker fixture

Do not write production driver code until the compatibility fixture passes.

---

## ❌ WW-091 — Implement Core Keeper driver

**Prerequisites:** WW-090.  
**Goal:** Produce manifest and deployment spec using the same central runtime and renderer.

No Core Keeper-specific logic may be added to shared routes or Docker adapter.

**Tests:** validation, snapshots, Docker lifecycle.

---

## ❌ WW-092 — Implement Core Keeper create and management UI

**Prerequisites:** WW-091 and design docs.  
**Goal:** Reuse generic shard screens with driver-specific create/settings sections only.

**Acceptance:** list, overview, lifecycle, logs, metrics, backup, restore, and delete use existing use cases.

---

## ❌ WW-093 — Architecture reuse review

**Prerequisites:** WW-092.  
**Goal:** Review actual duplication after the second game family.

Produce `docs/architecture/reuse-review-v0.1.md` answering:

- which contracts were reused unchanged
- where conditionals leaked by driver ID
- which duplicated code is real and should be extracted
- which apparent duplication should remain explicit
- whether a generic definition schema is justified now

Default answer for a plugin system remains no.

### Phase 9 gate

- Core Keeper uses central renderer and runtime
- no driver-specific Docker commands exist outside the driver/profile
- no `if (driver === 'corekeeper')` spread through shared routes/use cases
- reuse review is complete

---

# Phase 10 — Release hardening and deployment

## ❌ WW-100 — Implement production Dockerfile

**Prerequisites:** application feature gates.  
**Goal:** Build a pinned, minimal Worldweaver image.

Requirements:

- multi-stage Bun build
- frozen lockfile
- pinned Bun base image
- production dependencies only
- Docker CLI and Compose plugin present
- CA certificates, `tar`, `zstd`
- read-only application filesystem
- writable `/tmp` only through tmpfs
- healthcheck-compatible runtime
- no source maps publicly exposed
- one process; no supervisor

**Tests:** image build and container startup.

---

## ❌ WW-101 — Finalize official one-service Compose deployment

**Prerequisites:** WW-100 and WW-033.  
**Goal:** Ensure installation is one Compose startup.

Must include:

- version-pinned image
- localhost bind default
- same absolute `/srv/worldweaver` mount
- Docker socket
- required tested capabilities/UID settings from ADR-006
- read-only root
- tmpfs
- `no-new-privileges`
- healthcheck

Run `docker compose config --quiet` in CI.

---

## ❌ WW-102 — Security regression suite

**Prerequisites:** all security-sensitive features.  
**Goal:** Make release fail on known attack classes.

Required tests:

- path traversal and symlink escape
- command argument injection
- arbitrary Compose field impossible
- arbitrary image impossible
- cross-origin mutation
- session fixation/reuse
- setup token reuse
- malformed manifest
- malicious archive
- wrong Docker ownership label
- secret redaction
- purge outside trash impossible

---

## ❌ WW-103 — Migration, update, and rollback drill

**Prerequisites:** WW-100 and at least one follow-up test migration.  
**Goal:** Prove release operations.

Drill:

1. install previous test image
2. create owner and shard
3. start and modify shard data
4. upgrade image
5. verify migration backup
6. verify data and session policy
7. deliberately fail a migration in a test image
8. confirm safe failure/restore
9. roll back image and DB as documented

Document exact commands.

---

## ❌ WW-104 — Disaster recovery drill

**Prerequisites:** backup, manifests, reconciliation.  
**Goal:** Prove the filesystem recovery promise.

Scenarios:

- delete/replace `worldweaver.db` after safe copy
- restart Worldweaver
- scan manifests
- recreate owner through approved recovery procedure
- identify stopped/running shards
- recreate missing container from existing generated artifacts through explicit owner action
- confirm world data unchanged

Do not make automatic recovery destructive.

---

## ❌ WW-105 — Clean-host acceptance test

**Prerequisites:** all previous release tasks.  
**Goal:** Validate the actual user promise.

On a clean supported Ubuntu Docker host:

```bash
sudo mkdir -p /srv/worldweaver
docker compose up -d
```

Then perform:

1. setup token retrieval
2. owner setup
3. Paper creation
4. logs and command
5. stop/start
6. backup
7. settings change
8. restore
9. Worldweaver update
10. safe shard delete to trash
11. Core Keeper creation
12. restart host and reconcile

Record failures and exact environment.

---

## ❌ WW-106 — Release documentation and v0.1 sign-off

**Prerequisites:** WW-105.  
**Goal:** Publish only documented, supportable behavior.

Required docs:

- install
- update
- rollback
- backup limitations
- local-only security model
- Docker socket risk
- supported images/versions
- ports and router/firewall note
- recovery
- diagnostics
- data layout
- deferred/non-supported features

### Final release gate

Release candidate is approved only when:

- all phase gates pass
- no critical/high security defect remains open
- no test writes to production root
- clean-host test passes
- migration and rollback drill passes
- disaster recovery drill passes
- design acceptance is recorded
- implementation plan and execution plan remain consistent

---

## 17. Pull-request review checklist

Reviewers answer every item.

### Architecture

- [ ] Does the change stay inside the assigned task?
- [ ] Are routes free of direct SQL, Docker, and mutable filesystem logic?
- [ ] Does core remain framework-independent?
- [ ] Does game-specific behavior stay in the driver?
- [ ] Does deployment pass through central policy and renderer?
- [ ] Was a new abstraction proven necessary?

### Security

- [ ] Is all browser input validated server-side?
- [ ] Are paths derived and confined?
- [ ] Are subprocesses argument-array only?
- [ ] Are Docker resources verified by labels/manifest?
- [ ] Are secrets absent from logs, manifests, and browser responses?
- [ ] Does failure preserve evidence and avoid data deletion?

### Data integrity

- [ ] Are writes atomic where required?
- [ ] Are migrations backed up and tested?
- [ ] Are checksums verified before restore?
- [ ] Is runtime state derived rather than persisted?
- [ ] Are interrupted states handled?

### Testing

- [ ] Does each failure branch have a test?
- [ ] Are privileged boundaries replaced by fakes in unit tests?
- [ ] Are Docker tests isolated by root and labels?
- [ ] Were all required commands run and reported?

### UX

- [ ] Does the UI follow the design docs?
- [ ] Are loading, empty, failed, interrupted, and inconsistent states represented?
- [ ] Are errors actionable and free of stack traces?
- [ ] Are destructive actions confirmed as specified?

---

## 18. Agent handoff template

```markdown
# Handoff: <TASK-ID> <Task title>

## Summary
<What was implemented>

## Files changed
- `path`

## Behavior
<Observable behavior and important state transitions>

## Tests added
- `<test name>` — <what it proves>

## Commands run
```bash
bun run check
bun test
bun run build
```

## Acceptance criteria
- [x] ...
- [ ] ... — BLOCKED: reason

## Security review
- Input validation:
- Path handling:
- Subprocess handling:
- Secret handling:
- Failure/data-loss behavior:

## Known limitations
<Only limitations already allowed by the plan>

## Follow-up dependencies
<Tasks now unblocked or blocked>
```

---

## 19. Feature and complexity gates

Do not add the following until the named trigger occurs:

| Feature/complexity | Trigger |
|---|---|
| Roles | A second real user needs restricted access |
| Separate agent | Second Docker host or stronger privilege separation is required |
| PostgreSQL | Multiple Worldweaver processes or measured SQLite contention |
| Redis/broker | Multiple workers/processes must coordinate |
| Per-shard concurrent queues | Global queue becomes a measured usability problem |
| Generic definition schema | At least three implementations show meaningful repeated data/lifecycle structure |
| WebSockets | A real bidirectional feature cannot use SSE plus POST |
| Full file manager | Typed settings/import flows demonstrably block routine use |
| Raw Compose | Product explicitly accepts full host-control and support burden |
| Plugin loader | An out-of-tree integration must install without rebuilding, after a security/signing model exists |
| Off-host backup interface | A real S3/restic destination is selected and being implemented |
| Historical metrics | A concrete operational question requires stored history |

The correct response to a speculative request is to record it in a future-design note, not implement it in v0.1.

---

## 20. Definition of engineering completion

Worldweaver v0.1 is technically complete when all of the following are true:

- a clean host installs Worldweaver with one Compose startup
- first-run owner setup cannot be claimed without the setup token
- Paper, Vanilla, Modrinth, and Core Keeper shards use built-in drivers
- every shard lives under `/srv/worldweaver/shards/<family>/<slug>`
- every shard has a valid `shard.json`, generated `compose.yaml`, `.env`, `data/`, and `backups/`
- every deployment passes the central Compose policy and Docker validation
- image references are release-controlled and pinned for releases
- resource limits are mandatory
- no browser input controls image, command, mount, device, capability, or host namespace
- logs use authenticated SSE and clean up child processes
- commands use game-specific mechanisms rather than raw TTY/shell access
- runtime state is derived from manifest, Docker, readiness, and active operation
- destructive work is serialized through one worker
- startup marks stale operations interrupted and reconciles without deleting
- backups are checksummed
- restore preflight rejects corrupt or malicious archives
- restore creates a safety backup
- deletion moves the complete workspace to trash
- database migrations create verified backups
- recovery from shard manifests is demonstrated
- path, process, archive, auth, Compose policy, Docker-label, backup, restore, and reconciliation tests pass
- clean-host, update/rollback, and disaster-recovery drills pass
- no explicitly deferred feature has leaked into v0.1

---

## 21. Immediate starting sequence

Assign the first work in this order:

```text
WW-000 Freeze source documents
WW-001 Scaffold Bun/SvelteKit/Tailwind/shadcn
WW-002 Quality scripts and CI
WW-004 Initial ADRs
WW-010 Module boundaries
WW-011 Domain types/errors
WW-012 Validation policies
WW-013 Driver registry
WW-014 Central Compose renderer
WW-015 Composition root
```

Do not assign Docker lifecycle tasks until the Phase 1 and Phase 2 gates are complete.
