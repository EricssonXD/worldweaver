# Worldweaver Implementation Plan

**Version:** 0.5 — Worldweaver naming, shard domain, Bun, shadcn preset, and balanced-extensibility revision  
**Status:** Proposed architecture for implementation  
**Target:** Private, single-host Docker appliance  
**Primary goal:** Secure and approachable shard management with low-cost extension paths, without prematurely building a hosting platform

---

## 1. Executive decision

Worldweaver v0.1 will be a **single SvelteKit application container** that creates and manages game-server shards as sibling Docker containers on the same host.

It will use:

- SvelteKit and Svelte 5 for the UI and backend
- Bun as the runtime, package manager, script runner, and test runner
- `svelte-adapter-bun` for the production server build
- TypeScript
- shadcn-svelte and Tailwind CSS for the UI system
- SQLite through Bun's built-in `bun:sqlite` driver
- `Bun.password` with Argon2id for password hashing
- SvelteKit form actions for mutations
- Server-Sent Events for live logs
- the Docker CLI and Docker Compose plugin through `Bun.spawn()`
- one bind-mounted data root: `/srv/worldweaver`
- the host Docker socket: `/var/run/docker.sock`

Installation will be:

```bash
docker compose up -d
```

The Worldweaver application is one container. Minecraft, Core Keeper, and later application servers are separate containers created by Worldweaver.

### Product language contract

Use these terms consistently in the UI, code, database, filesystem, logs, and documentation:

| Term | Meaning | Canonical implementation names |
|---|---|---|
| **Worldweaver** | The management application and control surface | `worldweaver`, `WORLDWEAVER_*` |
| **Shard** | One managed game-server deployment, including its workspace, container, ports, metadata, and backups | `Shard`, `ShardManifest`, `shard_id`, `shard.json` |
| **Driver** | Built-in game-specific behavior for a shard type, such as Minecraft Paper or Core Keeper | `ServerDriver` and built-in driver modules |
| **Application** | A future approved non-game deployment such as n8n or Open WebUI | `Application`, stored separately under `apps/` |
| **Host** | The Docker machine running Worldweaver and its managed containers | local Docker host |

Use **server** only where it describes the actual game process, protocol, upstream software, or file names such as `server.properties`. Do not use `instance` as a competing product-domain term for shards.

Canonical namespaces:

```text
Data root:       /srv/worldweaver
Shard root:      /srv/worldweaver/shards
Database:        /srv/worldweaver/worldweaver.db
Compose service: worldweaver
Container prefix:ww-
Docker labels:   worldweaver.*
```

### v0.5 naming revision

This revision changes the implementation namespace, not only the visible product name:

- repository and package name: `worldweaver`
- persistent root: `/srv/worldweaver`
- shard workspaces: `/srv/worldweaver/shards/<type>/<slug>`
- shard manifest: `shard.json`
- database: `worldweaver.db`
- Docker Compose service and panel container: `worldweaver`
- managed container prefix: `ww-`
- Docker labels: `worldweaver.managed`, `worldweaver.shard-id`, `worldweaver.shard-type`, and `worldweaver.shard-slug`
- UI noun for a managed game-server deployment: **Shard**

No compatibility layer for the former development-only names is required before the first public release. Once releases contain user data, future namespace migrations must be explicit, reversible, and tested.

### Security statement

Mounting the Docker socket gives Worldweaver effective control of the Docker host. A compromised Worldweaver application process may therefore compromise the host.

This design is acceptable only under the v0.1 trust model:

- one privately operated host
- one owner account
- no public registration
- no untrusted tenants
- panel bound to localhost by default
- no raw user-supplied Compose in v0.1
- no arbitrary images, commands, mounts, devices, or capabilities

Worldweaver v0.1 is **not** suitable for public multi-tenant hosting.

---

## 2. Ponytail critique of the previous plan

The previous plan was directionally sound but designed for a product that does not exist yet. It included infrastructure needed for remote nodes, many users, public hosting, and generic application orchestration before proving the first Minecraft workflow.

### Remove from v0.1

| Previous choice | Decision | Reason |
|---|---|---|
| Separate Go agent | Remove | One host and one trusted application do not justify a second language, protocol, release, or process. |
| Separate Fastify API | Remove | SvelteKit already provides server routes, form actions, hooks, cookies, and streaming responses. |
| PostgreSQL | Remove | One application process and a small private workload fit SQLite. |
| Redis | Remove | A single in-process worker and SQLite operation records are enough. |
| Drizzle ORM | Remove | The schema is small; prepared SQL is clearer and adds no ORM layer. |
| Monorepo | Remove | There is one application. Use one repository. |
| WebSockets | Remove | Logs are one-way; SSE handles them. Console commands use normal POST requests. |
| Generic node model | Remove | There is only the local Docker host. |
| Generic application-definition schema | Defer | Hard-code the first shard types. Extract a schema only after repeated patterns are proven. |
| Owner/operator/viewer roles | Defer | Start with one owner account. Add roles when a second real user needs different permissions. |
| Full file manager | Defer | It is a large attack surface. Start with limited config editing and controlled uploads. |
| Arbitrary Compose editor | Defer | It turns the project into a partial Portainer and exposes dangerous Compose features. |
| Scheduled jobs and retries | Reduce | Use one queue, one active destructive operation, and mark interrupted work as failed after restart. |
| Download cache | Defer | Redownload until repeated downloads become a measurable problem. |
| Historical monitoring | Defer | Show current Docker stats only. |
| Plugin marketplace | Remove | Not part of the private-appliance goal. |

### Keep despite complexity

These are not optional simplifications because they protect security or user data:

- strict path confinement
- no shell interpolation
- input validation before Docker operations
- archive traversal and decompression limits
- resource limits on managed shards
- atomic workspace creation
- backups before risky updates
- soft deletion instead of immediate file removal
- audit records for destructive actions and console commands
- database migrations with pre-migration backup
- recovery from per-shard manifests
- immutable shard slugs in v0.1

### Preserve extension routes without speculative infrastructure

Ponytail does not mean putting all logic into route files or hard-coding every dependency into one module. That would make the first release quick but make the second release unnecessarily expensive.

Use a **modular monolith** with a small number of deliberate seams:

| Boundary | v0.1 implementation | Future route kept open |
|---|---|---|
| Container runtime | Local Docker CLI | Remote agent, Podman, or another runtime adapter |
| Shard behavior | Built-in Minecraft and Core Keeper drivers | Additional built-in drivers; a plugin model only if later justified |
| Persistence | SQLite modules using `bun:sqlite` | PostgreSQL adapter if measured requirements demand it |
| Backup destination | Local filesystem | S3-compatible or restic-backed storage |
| External catalog | Direct Modrinth HTTP client | CurseForge or another catalog client |
| Web transport | SvelteKit form actions, endpoints, and SSE | Another API surface without rewriting domain operations |

The rule is:

> Add an interface at a volatile or security-sensitive boundary, not around every function.

Do not create factories, dependency-injection containers, generic repositories, event buses, or plugin loaders in v0.1. Instead, enforce dependency direction and keep external technology details out of core use cases.

---

## 3. v0.1 product scope

### Required

Worldweaver v0.1 must support:

1. First-run owner setup
2. Minecraft Paper shard creation
3. Minecraft Vanilla shard creation
4. Minecraft Modrinth modpack installation
5. Docker-based shard lifecycle
6. Persistent host workspaces for every shard
7. Live server logs
8. Minecraft console commands through RCON
9. Current shard CPU and memory usage
10. Manual backups and restores
11. Automatic backup before a Worldweaver-managed shard update
12. Limited Minecraft configuration editing
13. Safe deletion through a trash directory
14. Core Keeper after the Minecraft vertical slice is stable
15. One-command Docker Compose installation
16. Recovery by scanning shard manifests

### Explicitly deferred

Do not implement in v0.1:

- remote nodes
- public registration
- multiple roles
- billing
- arbitrary Docker Compose deployment
- arbitrary image selection
- arbitrary environment variables
- arbitrary bind mounts
- host terminal access
- full browser-based file manager
- plugin or template marketplace
- scheduled backups
- email notifications
- historical metrics
- Docker image building
- Kubernetes
- Windows hosts
- automatic reverse-proxy configuration
- cache infrastructure

### Other Docker applications

Support for non-game applications remains a product goal, but it follows the game-server core.

The first application release will use **built-in approved application definitions**. Raw Compose import comes later, after the security model and lifecycle behavior are proven.

---

## 4. Architecture

```text
Browser
   |
   | HTTP, form actions, SSE
   v
Worldweaver container
├── SvelteKit UI
├── SvelteKit server routes
├── owner authentication
├── SQLite database
├── one operation worker
├── Docker/Compose command runner
├── shard-driver modules
├── backup and restore code
└── filesystem guard
   |
   ├── /var/run/docker.sock
   └── /srv/worldweaver
          |
          ├── shards/minecraft/...
          ├── shards/corekeeper/...
          └── trash/...

Docker host
├── worldweaver
├── ww-minecraft-<id>
├── ww-corekeeper-<id>
└── future approved app containers
```

### Important deployment constraint

Docker bind-mount paths are resolved by the host Docker daemon. Worldweaver must therefore see the data root at the **same absolute path** as the host:

```text
Host:      /srv/worldweaver
Container: /srv/worldweaver
```

Generated shard Compose files must use absolute paths under `/srv/worldweaver`.

### Modular-monolith dependency rule

Use this one-way dependency direction:

```text
SvelteKit routes and UI
        |
        v
Application use cases
        |
        v
Domain types and policies
        ^
        | implemented by
Runtime, persistence, filesystem, catalog, and backup adapters
```

Rules:

- routes translate HTTP requests into use-case calls; they do not contain Docker, SQL, backup, or filesystem logic
- use cases do not import SvelteKit modules
- domain types do not import SvelteKit, Bun, SQLite, Docker, Tailwind, or shadcn-svelte
- Bun-specific code stays inside adapter modules
- game-specific behavior stays inside built-in server-driver modules
- adapters may depend on the core contracts; the core never imports concrete adapters
- one composition module creates the concrete implementations and passes them to use cases

This is enough separation to support future changes without introducing a service mesh inside one container.

### Initial narrow contracts

Define only these contracts at the start:

```ts
export interface ContainerRuntime {
  start(shard: ShardManifest): Promise<void>;
  stop(shard: ShardManifest): Promise<void>;
  remove(shard: ShardManifest): Promise<void>;
  inspect(shard: ShardManifest): Promise<RuntimeState>;
  logs(shard: ShardManifest, signal: AbortSignal): ReadableStream<Uint8Array>;
  command(shard: ShardManifest, command: string): Promise<CommandResult>;
}

export interface ServerDriver<CreateInput = unknown> {
  readonly type: ServerType;
  validateCreate(input: unknown): CreateInput;
  buildManifest(input: CreateInput, context: CreateContext): ShardManifest;
  renderCompose(shard: ShardManifest): string;
  readiness(shard: ShardManifest): ReadinessRule;
  prepareBackup?(shard: ShardManifest): Promise<void>;
}
```

Keep these contracts narrow. Do not add generic hooks, arbitrary lifecycle scripts, dynamic module loading, or user-provided driver code. Add a method only when a built-in implementation needs it.

For persistence and backup storage, begin with cohesive modules rather than interfaces. Introduce a formal contract only when a second implementation is being built.

---

## 5. Technology stack

### Application framework

- SvelteKit
- Svelte 5
- TypeScript
- `svelte-adapter-bun`

Use SvelteKit as the complete web framework. Do not add Express, Fastify, NestJS, tRPC, GraphQL, or a second HTTP server in v0.1.

Use:

- `+page.server.ts` form actions for create, start, stop, backup, restore, and configuration changes
- `+server.ts` endpoints where a form action is unsuitable
- an SSE endpoint for live logs
- periodic HTTP polling for current metrics
- `hooks.server.ts` for session lookup and authorization

Route modules call application use cases. They must not call SQLite, `Bun.spawn()`, or filesystem mutation functions directly.

### Bun runtime and tooling

Use Bun for:

- production runtime
- package installation and lockfile
- development scripts
- TypeScript script execution
- unit and integration tests
- child-process execution
- password hashing
- SQLite access

Pin the exact Bun version in:

- the Docker base image
- the `packageManager` field in `package.json`
- CI

Do not use floating `latest` tags.

Use the Bun-recommended `svelte-adapter-bun` for production. Keep adapter-specific configuration confined to `svelte.config.js` and the Docker entry command so switching to `@sveltejs/adapter-node` later does not affect application code.

### Database

Use SQLite through Bun's built-in `bun:sqlite` module.

Do not add an ORM in v0.1. Use:

- prepared statements
- explicit transactions
- numbered SQL migration files
- foreign keys
- WAL mode
- a busy timeout
- small persistence modules grouped by concern

Recommended pragmas:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = FULL;
```

`FULL` durability is preferred because the database stores authentication, operations, and audit state, and this appliance does not need high write throughput.

SQL must remain inside `src/lib/server/adapters/persistence/`. Routes, use cases, and server drivers must not contain SQL. This preserves a reasonable PostgreSQL migration route without adding an ORM before it is useful.

### Authentication

Use Bun's built-in password API:

- `Bun.password.hash()` with Argon2id
- `Bun.password.verify()`

Use:

- one owner account
- explicit Argon2id parameters recorded in code and covered by a test
- opaque random session tokens
- only a SHA-256 hash of each session token in SQLite
- `HttpOnly` cookies
- `SameSite=Strict`
- secure cookies when HTTPS is configured
- origin checking on state-changing requests
- login throttling

Do not implement JWT authentication.

### Docker integration

Use the Docker CLI and Compose plugin, not `dockerode`, in v0.1.

All Docker access must pass through the `ContainerRuntime` implementation. Use `Bun.spawn()` with an argument array and never construct a shell command from user input.

Examples:

```ts
const process = Bun.spawn([
  'docker',
  'compose',
  '--project-name', projectName,
  '--file', composePath,
  'up',
  '-d'
], {
  stdout: 'pipe',
  stderr: 'pipe'
});
```

Required commands include:

```text
docker compose --project-name <project> --file <compose> up -d
docker compose --project-name <project> --file <compose> stop
docker compose --project-name <project> --file <compose> down
docker logs --follow --tail 200 <container>
docker stats --no-stream --format <format> <container>
docker inspect <container>
docker exec <container> rcon-cli <command>
```

Use Docker labels to discover and reconcile managed containers.

### Live communication

Use Server-Sent Events for logs.

Why:

- logs flow from server to browser
- browsers reconnect automatically
- it uses standard HTTP
- no WebSocket server or custom protocol is needed

Use normal POST requests for console commands.

### Frontend and design system

Use:

- shadcn-svelte
- Tailwind CSS
- Svelte 5
- accessible native HTML semantics

#### Canonical project bootstrap

Create the SvelteKit project with Bun and Tailwind CSS first, then initialize shadcn-svelte with the selected design preset:

```bash
bun x sv create worldweaver --add tailwindcss
cd worldweaver
bun x shadcn-svelte init --preset b1VlItuK
```

The second command is the canonical interactive shadcn initialization command for this project. The preset identifier `b1VlItuK` is part of the project's design-system baseline. Do not manually recreate `components.json`, theme variables, aliases, or generated utility files before running it.

The shadcn command initializes shadcn-svelte inside the existing SvelteKit and Tailwind project; it does not replace the SvelteKit scaffold step. After initialization:

1. review the generated `components.json`, global CSS, aliases, and dependencies
2. commit the generated baseline before application-specific edits
3. keep `components.json` under version control
4. add components individually with `bun x shadcn-svelte add <component>`
5. review every generated diff before accepting updates or preset changes

For reproducible automated rebuilding, record the CLI version used for the initial scaffold in the repository documentation or pin it in a bootstrap script. The checked-in generated files and `bun.lock` remain the source of truth after initialization.

shadcn-svelte copies component source into the repository, so Worldweaver owns and can modify the resulting components.

Rules:

- install only components that are used
- keep generated primitives under `src/lib/components/ui/`
- put Worldweaver-specific compositions under `src/lib/components/worldweaver/`
- do not wrap every shadcn primitive in another wrapper
- do not edit copied primitives for application-specific behavior when composition is sufficient
- centralize colors, radius, spacing, and status tokens in the theme layer
- preserve keyboard navigation, focus visibility, labels, and reduced-motion behavior
- server-side validation remains authoritative even when client-side components validate input
- use native `<form>`, buttons, links, and dialog semantics beneath the component styling

Initial component set:

- Button
- Card
- Input
- Label
- Select
- Dialog
- Alert Dialog
- Tabs
- Badge
- Table
- Dropdown Menu
- Tooltip
- Skeleton
- Toast/Sonner

Do not install the complete component catalog.

### Dependency policy

Prefer Bun and platform APIs where they are clear and stable:

- `fetch`
- `Bun.spawn`
- `Bun.password`
- `bun:sqlite`
- `crypto.randomUUID()`
- `crypto.randomBytes()`
- `node:fs`
- `node:path`
- `ReadableStream`
- `AbortController`

Expected direct dependencies include:

- SvelteKit and Svelte
- `svelte-adapter-bun`
- shadcn-svelte-generated dependencies such as Bits UI and class utilities
- Tailwind CSS

Do not add a Modrinth SDK. Use its HTTP API with `fetch` through a small catalog adapter.

---

## 6. Repository structure

Use one repository and one deployable application:

```text
worldweaver/
├── src/
│   ├── lib/
│   │   ├── components/
│   │   │   ├── ui/                 # copied shadcn-svelte primitives
│   │   │   └── worldweaver/          # application-specific compositions
│   │   ├── shared/                 # browser/server-safe types and helpers
│   │   └── server/
│   │       ├── core/
│   │       │   ├── types.ts
│   │       │   ├── errors.ts
│   │       │   ├── policies/
│   │       │   └── use-cases/
│   │       ├── contracts/
│   │       │   ├── container-runtime.ts
│   │       │   └── server-driver.ts
│   │       ├── drivers/
│   │       │   ├── registry.ts
│   │       │   ├── minecraft/
│   │       │   │   ├── paper.ts
│   │       │   │   ├── vanilla.ts
│   │       │   │   └── modrinth.ts
│   │       │   └── corekeeper.ts
│   │       ├── adapters/
│   │       │   ├── runtime/docker-cli.ts
│   │       │   ├── persistence/
│   │       │   ├── filesystem/
│   │       │   ├── backup/local.ts
│   │       │   └── catalogs/modrinth.ts
│   │       ├── operations/
│   │       └── composition.ts
│   ├── routes/
│   ├── app.css
│   └── hooks.server.ts
├── migrations/
├── tests/
├── Dockerfile
├── compose.yaml
├── components.json
├── bun.lock
├── package.json
├── svelte.config.js
└── vite.config.ts
```

### Coupling rules

- `routes/` may import use cases and UI components, but not concrete runtime or persistence adapters
- `core/` and `contracts/` may not import from `routes/`, `components/`, `adapters/`, or Bun-specific modules
- `drivers/` may use core types and contracts but may not access the database directly
- `adapters/` may depend on contracts and core types
- `composition.ts` is the only place that wires concrete adapters into use cases
- UI primitives may not import server code
- no circular imports across these layers

Enforce these rules through code review initially. Add an automated import-boundary check only after the project has enough files for violations to become difficult to notice manually.

### Abstraction rule

Use plain functions inside each module. Create a contract when at least one of these is true:

1. the boundary talks to an external system
2. the boundary carries host-level privilege
3. two built-in implementations already exist
4. tests need a deterministic substitute for a slow or destructive dependency

Do not create generic repositories, base classes, factories, or event abstractions simply because they may be useful later.

---

## 7. Host filesystem contract

Use this fixed root in v0.1:

```text
/srv/worldweaver/
├── worldweaver.db
├── shards/
│   ├── minecraft/
│   │   ├── better-minecraft/
│   │   └── vanilla-survival/
│   └── corekeeper/
│       └── main-world/
├── tmp/
└── trash/
```

Each shard is a self-contained game-server workspace:

```text
/srv/worldweaver/shards/<type>/<slug>/
├── shard.json
├── compose.yaml
├── .env
├── data/
└── backups/
```

### Why JSON instead of YAML for the manifest

Use `shard.json` because Bun parses and serializes JSON without another runtime dependency.

`compose.yaml` remains YAML because Docker Compose requires it.

### File responsibilities

#### `shard.json`

The portable, non-secret description of the shard.

```json
{
  "schemaVersion": 1,
  "id": "9c0c2d4c-7f7f-4be7-9f55-c2f8906dd34e",
  "kind": "shard",
  "type": "minecraft",
  "variant": "modrinth",
  "slug": "better-minecraft",
  "displayName": "Better Minecraft",
  "createdAt": "2026-07-27T10:00:00.000Z",
  "containerName": "ww-minecraft-9c0c2d4c",
  "port": 25566,
  "memoryMb": 8192,
  "cpuLimit": 4,
  "minecraft": {
    "version": "1.21.1",
    "modpackProjectId": "example",
    "modpackVersionId": "example-version"
  }
}
```

Do not store passwords or API keys in the manifest.

#### `compose.yaml`

Generated entirely by Worldweaver from trusted code.

Operators cannot edit it through the UI.

#### `.env`

Contains values required by the container image. Set mode `0600`.

#### `data/`

The only normal shard directory mounted read-write into the game container.

#### `backups/`

Contains local backup archives and backup manifests. It is never mounted into the game container and never included recursively in a backup.

### Global temporary directory

Use:

```text
/srv/worldweaver/tmp/<operation-id>/
```

Do not create `imports/`, `state/`, or cache directories inside every shard until they are needed.

### Trash instead of immediate deletion

Deleting a shard must:

1. stop and remove its container
2. move its complete directory atomically into `/srv/worldweaver/trash/`
3. record the action in the audit log

Do not automatically purge trash in v0.1. The owner may purge it manually from the UI.

---

## 8. Source of truth

Use the filesystem manifest as the source of truth for shard configuration.

SQLite stores only panel concerns:

- owner account
- sessions
- operations
- audit events
- schema migrations
- small panel settings

Do not duplicate complete shard configuration in a `shards` database table in v0.1.

On startup:

1. scan `/srv/worldweaver/shards/*/*/shard.json`
2. validate each manifest
3. inspect matching Docker labels and containers
4. show missing, stopped, or inconsistent containers
5. never delete orphaned resources automatically

This makes shard discovery and container reconstruction possible even if `worldweaver.db` is lost.

---

## 9. Minimal database schema

### `owner`

```text
id
username
password_hash
created_at
password_changed_at
```

Only one row is allowed in v0.1.

### `sessions`

```text
id_hash
owner_id
created_at
expires_at
last_seen_at
```

### `operations`

```text
id
kind
shard_id nullable
target_type
target_slug
status
stage
message
created_at
started_at
finished_at
```

Statuses:

```text
queued
running
succeeded
failed
interrupted
```

### `audit_log`

```text
id
action
target
details_json
ip_address
created_at
```

### `settings`

One row containing only settings that must be changed through the UI:

```text
id
tcp_port_start
tcp_port_end
udp_port_start
udp_port_end
```

### `schema_migrations`

```text
version
applied_at
```

---

## 10. Operation model

Use one in-process queue with one active destructive operation at a time.

This avoids:

- per-shard locks
- distributed queues
- Redis
- worker coordination
- port allocation races
- concurrent restore/update corruption

Start, stop, and console commands may run immediately after checking that the target shard has no conflicting operation.

Install, import, update, backup, restore, and delete use the queue.

On restart:

- mark every `running` operation as `interrupted`
- remove abandoned temporary directories only after validating their location
- inspect the target shard and report its actual state
- do not attempt automatic job resumption in v0.1

Known ceiling:

```text
ponytail: one global destructive-operation queue; replace with per-shard queues only when real concurrent usage requires it.
```

---

## 11. Port allocation

Do not create a port-allocation subsystem in v0.1.

For automatic allocation:

1. read ports from valid shard manifests
2. inspect Docker's currently published ports
3. scan the configured range from lowest to highest
4. select the first free port
5. write it to the new manifest before starting the container

The global operation queue prevents simultaneous allocation races.

Validate manual ports against:

- numeric range
- reserved panel ports
- existing manifests
- live Docker bindings
- the shard driver's protocol

Known ceiling:

```text
ponytail: O(number of shards) port scan; add a reservation table only if shard count or concurrent creation makes this measurable.
```

---

## 12. Secure command execution

All Docker and archive commands must use `Bun.spawn()` with argument arrays.

Correct:

```ts
Bun.spawn([
  'docker',
  'compose',
  '--project-name', projectName,
  '--file', composePath,
  'up',
  '-d'
]);
```

Forbidden:

```ts
Bun.spawn(['sh', '-c', `docker compose -f ${userInput} up -d`]);
```

Rules:

- never invoke `sh -c`, `bash -c`, or another shell for commands containing dynamic values
- never accept a raw host path from the browser
- derive paths from validated `type` and `slug`
- validate container IDs and names against known manifests
- enforce command timeouts
- limit captured output
- kill child processes when requests or operations are cancelled
- redact secrets before logging

---

## 13. Path security

The only accepted shard path inputs are:

- shard type selected from a fixed list
- slug matching the fixed regex

Slug regex:

```regex
^[a-z0-9][a-z0-9-]{0,47}$
```

Do not accept underscores, spaces, slashes, dots, or percent-encoded path components.

For every filesystem operation:

1. build the path below the fixed root
2. resolve it
3. verify it remains below the expected shard workspace
4. reject symbolic-link escapes
5. use exclusive creation for new workspaces

Shard slugs are immutable in v0.1. Only the display name may change.

---

## 14. Managed shard container policy

Worldweaver-generated shard Compose files must prohibit user control over:

- image name
- command
- entrypoint
- host mounts
- container mounts other than the managed data directory
- privileged mode
- host network
- host PID or IPC namespaces
- devices
- Linux capabilities
- Docker socket access
- security profiles
- sysctls

Every shard must have:

- a pinned image reference controlled by the Worldweaver release
- explicit memory limit
- explicit CPU limit
- process limit where compatible
- a bridge network
- only required published ports
- `no-new-privileges`
- dropped capabilities where the selected image works correctly
- a stop grace period
- Worldweaver ownership labels
- only its `data/` directory mounted read-write

Example labels:

```yaml
labels:
  worldweaver.managed: "true"
  worldweaver.shard-id: "<id>"
  worldweaver.shard-type: "minecraft"
  worldweaver.shard-slug: "better-minecraft"
```

Security options must be verified against each chosen image rather than assumed universally compatible.

---

## 15. Minecraft implementation

### First supported variants

Implement in this order:

1. Paper
2. Vanilla
3. Modrinth modpack

Do not implement Fabric, Forge, and NeoForge as separate panel workflows initially. Modrinth installation or the selected Minecraft image may cover the required loader behavior. Add separate workflows only when a real unsupported case appears.

### Creation form

Ask only for:

- display name
- folder slug
- shard variant
- Minecraft or modpack version
- memory limit
- CPU limit
- automatic or manual port
- online mode
- EULA acceptance

Move advanced settings to the shard page after installation.

### Installation flow

1. validate all inputs
2. reserve the global operation slot
3. select a free port
4. create `/srv/worldweaver/tmp/<operation-id>`
5. write `shard.json`
6. write `.env`
7. write generated `compose.yaml`
8. verify the generated Compose configuration
9. atomically move the workspace to the final shard path
10. pull the pinned image
11. start the server
12. inspect health and startup logs
13. mark the operation successful or failed

If startup fails, preserve the workspace and logs. Do not delete evidence automatically.

### Console

Use RCON for Minecraft commands.

- logs: SSE from `docker logs --follow`
- commands: authenticated POST request followed by `docker exec ... rcon-cli`
- graceful stop: send `stop`, wait, then stop the container only if required

Do not implement an interactive raw container TTY.

### Configuration editing

Start with a typed editor for common `server.properties` fields:

- MOTD
- game mode
- difficulty
- max players
- whitelist enabled
- online mode
- view distance
- simulation distance

Do not build a generic text editor in v0.1.

Before writing:

- validate every value
- preserve unknown properties
- write to a temporary file
- atomically replace the original
- record the change

### Modrinth

Use the public HTTP API through native `fetch`.

Support:

- project search
- server-compatible version selection
- exact selected version storage
- download hash verification
- installation through the selected Minecraft image's supported mechanism

Do not add a local download cache initially.

---

## 16. Backup and restore

### v0.1 backup types

- manual backup
- automatic pre-update backup

Scheduled backups are deferred.

### Backup process

For Minecraft:

1. send save commands
2. wait for completion
3. optionally disable saving during archive creation
4. create a compressed archive of `data/`
5. write a JSON backup manifest
6. calculate SHA-256
7. re-enable saving

If consistent online backup cannot be guaranteed, stop the server first. Data correctness is more important than zero downtime.

Backup layout:

```text
backups/
├── 2026-07-27T100000Z.tar.zst
└── 2026-07-27T100000Z.json
```

### Restore process

1. verify the archive checksum
2. stop the server
3. create a safety backup of the current data
4. extract into a temporary directory
5. validate extracted paths and limits
6. atomically replace `data/`
7. start the server
8. verify readiness

### Local-backup limitation

Backups inside `/srv/worldweaver` protect against bad changes and updates. They do not protect against disk loss.

Off-host backups are a later feature and should be added only when a real destination is selected.

---

## 17. Archive safety

When world or server import is added, extraction must enforce:

- maximum uploaded bytes
- maximum extracted bytes
- maximum file count
- maximum individual file size
- no absolute paths
- no `..` traversal
- no symbolic or hard links
- no device files
- extraction only into a new temporary directory

Use system `tar`/`unzip` only with a preflight listing and post-extraction path verification. If this cannot be implemented safely, defer browser uploads and require the owner to copy files into the shard workspace manually.

---

## 18. Core Keeper implementation

Implement Core Keeper only after the Minecraft vertical slice, backup, and recovery paths work.

Create a dedicated `corekeeper.ts` module containing only Core Keeper-specific behavior:

- fixed image reference
- required UDP ports
- environment generation
- internal data path
- readiness detection
- graceful shutdown behavior
- backup preparation

Reuse plain shared functions for workspace creation, Docker commands, logs, and backup archives.

Do not introduce a plugin interface or inheritance hierarchy for two server types.

---

## 19. Other application containers

After v0.1, add approved applications one at a time.

Initial candidates:

- n8n
- Open WebUI
- static web server

Store them under:

```text
/srv/worldweaver/apps/<application>/<slug>/
```

Use trusted built-in generators first.

### Raw Compose import gate

Raw Compose import is not added until all of these are true:

- shard lifecycle is stable
- path and command security tests pass
- the project has a clear Compose trust policy
- dangerous fields are either rejected or clearly accepted as full host control
- file references, includes, providers, mounts, devices, capabilities, and host namespaces are handled deliberately

The owner already controls the host, but the panel must not create a false impression that arbitrary Compose is safe.

---

## 20. User experience

### First run

On first boot:

1. create the required directories
2. create the SQLite database
3. run migrations
4. generate a one-time setup token
5. print the token once to container logs
6. show a setup page requesting the token, username, and password
7. invalidate the token after owner creation

This prevents an exposed uninitialized panel from being claimed by the first visitor.

### Main navigation

Keep the initial UI small:

- Dashboard
- Shards
- Backups
- Settings

### Shard page

Use four sections:

- Overview
- Console
- Settings
- Backups

Do not expose Docker terminology unless it helps diagnose a problem.

### Error handling

Errors must state:

- what operation failed
- which stage failed
- whether shard data was changed
- where logs are available
- the safest next action

Do not expose raw stack traces to the browser.

### Destructive actions

- stopping requires no confirmation
- restarting requires no confirmation
- restoring requires confirmation and a safety backup
- deleting moves the shard to trash
- permanently purging trash requires typing the shard slug

---

## 21. Panel container deployment

### Official `compose.yaml`

```yaml
name: worldweaver

services:
  worldweaver:
    image: ghcr.io/OWNER/worldweaver:0.1.0
    container_name: worldweaver
    restart: unless-stopped
    init: true

    ports:
      - "${WORLDWEAVER_BIND:-127.0.0.1}:25555:3000"

    environment:
      HOST: 0.0.0.0
      PORT: 3000
      ORIGIN: "${WORLDWEAVER_ORIGIN:-http://localhost:25555}"
      TZ: "${TZ:-UTC}"
      WORLDWEAVER_ROOT: /srv/worldweaver

    volumes:
      - /srv/worldweaver:/srv/worldweaver
      - /var/run/docker.sock:/var/run/docker.sock

    read_only: true
    tmpfs:
      - /tmp:size=256m,mode=1777

    cap_drop:
      - ALL

    security_opt:
      - no-new-privileges:true

    healthcheck:
      test:
        - CMD
        - bun
        - -e
        - >-
          fetch('http://127.0.0.1:3000/health')
          .then(r => { if (!r.ok) process.exit(1) })
          .catch(() => process.exit(1))
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
```

`OWNER` is replaced with the release registry namespace.

### Secure default access

Bind to `127.0.0.1` by default.

For remote access, use one of:

- SSH port forwarding
- a trusted LAN address
- an existing HTTPS reverse proxy
- a private VPN such as Tailscale or WireGuard

Do not bundle a reverse proxy into v0.1.

### Installation

```bash
sudo mkdir -p /srv/worldweaver
docker compose up -d
```

### Update

```bash
docker compose pull
docker compose up -d
```

Released Compose files must pin a version tag. Do not recommend `latest`.

### Rollback

1. stop the new panel image
2. restore the pre-migration SQLite backup when required
3. select the previous image tag
4. run `docker compose up -d`

---

## 22. Container image

Use a multi-stage Dockerfile:

1. build SvelteKit with Bun and `svelte-adapter-bun`
2. install only production dependencies with a frozen Bun lockfile
3. copy the Docker CLI and Compose plugin into the runtime image
4. include `tar`, `zstd`, and required certificate files
5. copy migrations
6. run the Bun adapter output with the pinned Bun runtime

The runtime image must not contain:

- source maps exposed publicly
- compilers
- Bun package-manager caches
- development dependencies
- SSH
- a shell-based entrypoint with interpolated user values

The entrypoint may perform only:

1. root-directory validation
2. Docker socket validation
3. database backup before migration
4. migration execution
5. application startup

Do not add a process supervisor. There is one application process.

---

## 23. Database migration and recovery

Before applying migrations:

1. open the database
2. checkpoint WAL
3. create `/srv/worldweaver/db-backups/pre-migration-<version>.db`
4. verify the backup opens
5. apply migrations in one transaction where possible
6. refuse startup if migration fails

Keep the latest three pre-migration backups.

Shard data and manifests must never be modified by a panel database migration.

---

## 24. Implementation milestones

### Milestone 0 — Skeleton ✅

Build:

- ✅ SvelteKit application using `svelte-adapter-bun`
- ❌ Docker image (not yet built)
- ❌ one-service Compose installation (not yet created)
- ✅ `/health` endpoint
- ✅ SQLite migrations through `bun:sqlite`
- ✅ one-time owner setup
- ✅ session authentication
- ✅ Docker connectivity check

Acceptance:

- ❌ `docker compose up -d` starts the panel — no Dockerfile/compose.yaml yet
- ✅ the panel is reachable on localhost (via `bun run dev`)
- ✅ the owner can complete setup and sign in
- ✅ the panel reports Docker connectivity
- ✅ no other service container is required

### Milestone 1 — Paper vertical slice 🟡

Build:

- ✅ shard creation form
- ✅ slug and path validation
- ✅ automatic port selection
- ✅ shard workspace generation
- ✅ generated Compose file
- ✅ Paper container startup
- ✅ status inspection
- ✅ start, stop, and restart
- ✅ live logs over SSE
- ✅ RCON console command (and PTY terminal via Socket.IO)
- ✅ current CPU and memory display
- ❌ soft delete to trash (not yet implemented)

Acceptance:

- ✅ create a Paper shard from the browser
- ✅ the shard workspace appears under `/srv/worldweaver/shards/minecraft/<slug>`
- ✅ the server is reachable on the selected port
- ⬜ world data survives container recreation (not yet tested)
- ✅ logs reconnect after page refresh
- ✅ console commands work
- ❌ deletion preserves files in trash

### Milestone 2 — Backup and recovery ❌

Build:

- ❌ manual backup
- ❌ checksum manifest
- ❌ restore with safety backup
- ✅ startup manifest scan
- ⬜ missing-container detection
- ❌ recreate container from manifest

Acceptance:

- ❌ a modified world can be restored
- ❌ corrupt archives are rejected
- ✅ database loss does not make shard files undiscoverable (manifest scan works)
- ❌ missing containers can be recreated without losing data

### Milestone 3 — Modrinth ❌

Build:

- ❌ Modrinth search
- ❌ version selection
- ❌ server-compatible version filtering
- ❌ hash verification
- ❌ exact version recording
- ❌ modpack install workflow
- ❌ pre-update backup

Acceptance:

- ❌ install a selected Modrinth pack
- ❌ selected version remains reproducible
- ❌ failed download or hash validation never starts a container
- ❌ update failure leaves a recoverable backup

Note: `Catalog` interface exists in `contracts/catalog.ts`, but no Modrinth adapter implementation.

### Milestone 4 — Limited configuration editing ❌

Build:

- ❌ typed `server.properties` editor
- ❌ whitelist management
- ❌ operator management if safely supported
- (atomic file replacement infrastructure exists in `adapters/filesystem/atomic.ts`)
- ❌ validation and audit entries

Acceptance:

- ❌ invalid values are rejected
- ❌ unknown properties are preserved
- ❌ configuration writes cannot escape `data/`

### Milestone 5 — Core Keeper ❌

Build:

- ❌ Core Keeper workspace generator
- ❌ UDP port allocation
- ❌ lifecycle actions
- ❌ logs
- ❌ readiness detection
- ❌ backup and restore

Acceptance:

- ❌ create and operate a Core Keeper shard under the required directory layout
- ❌ data survives container recreation
- ❌ UDP ports do not conflict

### Milestone 6 — Approved applications ❌

Build one approved non-game application without a generic marketplace.

Acceptance:

- ❌ deployment uses the same workspace, operation, log, and backup primitives
- ❌ no raw Compose or arbitrary host configuration is exposed

---

## 25. Minimal testing plan

Do not create a large test architecture before the code exists.

### Required automated tests

1. slug and path confinement
2. shard workspace generation
3. Compose generation snapshot or semantic check
4. port selection against manifests and live Docker ports
5. session validation
6. operation interruption recovery
7. archive traversal rejection when imports are added
8. use-case tests with a fake `ContainerRuntime`
9. driver contract tests for Paper and Core Keeper
10. persistence tests that verify SQL does not leak into routes or drivers through public APIs

### Required smoke test

A disposable end-to-end script must:

1. create a Paper shard
2. wait for readiness
3. send a console command
4. create a backup
5. stop and recreate the container
6. verify persisted data
7. restore the backup
8. move the shard to trash

Use Bun's built-in test runner for core, adapter, and integration tests. Add Playwright only when browser interaction becomes difficult to verify manually and stable enough to justify maintenance.

---

## 26. Definition of done for v0.1

v0.1 is complete when:

- installation uses one Compose service
- first-run setup cannot be claimed without the one-time token
- owner authentication and sessions work
- Paper, Vanilla, and Modrinth shards can be created
- Core Keeper can be created
- every shard runs as a sibling Docker container
- every shard uses the required host directory layout
- shard data survives panel and container upgrades
- logs and Minecraft commands work
- resources are limited
- no browser input can choose arbitrary images, commands, or host paths
- path traversal tests pass
- backups and restore work
- deletion moves data to trash
- interrupted operations recover safely
- database migrations create verified backups
- the panel is bound to localhost by default
- the Docker-socket risk is prominently documented
- routes contain no direct Docker, SQLite, or mutable-filesystem operations
- Bun-specific APIs are confined to adapters and startup code
- Paper and Core Keeper use the same narrow runtime contract without a generic plugin system
- shadcn-svelte components are added selectively and remain accessible
- the UI uses **Shard** consistently for managed game-server deployments
- source code uses `Shard`, `ShardManifest`, and `shard_id` rather than a competing `Instance` model
- shard workspaces use `/srv/worldweaver/shards/<type>/<slug>/shard.json`
- managed containers use the `ww-` prefix and `worldweaver.*` labels
- no stale `GamePanel`, `/srv/gamepanel`, `gp-`, or `gamepanel.*` identifiers remain in shipped artifacts

---

## 27. Upgrade triggers

Add complexity only when one of these events actually occurs.

### Add roles when

A second person needs access without full owner control.

### Add a separate agent when

- a second Docker host is added
- the panel becomes internet-facing for untrusted users
- stronger privilege separation becomes mandatory

### Add PostgreSQL when

- multiple Worldweaver application replicas are required
- SQLite write contention is measured
- remote-node scheduling needs shared transactional state

### Add Redis or a broker when

- multiple workers are required
- jobs must be distributed across processes or hosts

### Add a generic definition schema when

At least three server/application implementations contain meaningful duplicated configuration and lifecycle logic.

### Add WebSockets when

A real bidirectional feature cannot be handled cleanly through SSE and POST.

### Add a full file manager when

Limited configuration and controlled import workflows demonstrably block normal use.

### Add arbitrary Compose when

The project deliberately accepts the support and security burden of becoming a general Docker application manager.

### Add a plugin loader when

At least one independently developed, out-of-tree server integration must be installed without rebuilding Worldweaver, and a signing, compatibility, permission, and update model has been designed. Built-in drivers do not require a plugin loader.

### Formalize persistence and backup interfaces when

A second implementation is being built. Until then, keep SQL and local-backup details confined to adapter modules without inventing a generic storage framework.

### Replace `svelte-adapter-bun` when

It becomes unmaintained, incompatible, or materially less reliable than running SvelteKit through another supported adapter. Adapter-specific code must remain limited to build and startup configuration.

### Split the modular monolith when

A measured scaling, security, or deployment requirement cannot be addressed inside one process. Directory boundaries alone are not a reason to create services.

---

## 28. First coding sequence

Implement in this order:

1. scaffold SvelteKit with Bun and Tailwind CSS using `bun x sv create worldweaver --add tailwindcss`
2. initialize the design system with `bun x shadcn-svelte init --preset b1VlItuK`
3. review and commit the generated `components.json`, theme CSS, aliases, dependencies, and `bun.lock` as the UI baseline
4. configure `svelte-adapter-bun` without changing the generated design-system structure
5. add only the initial shadcn-svelte components needed for setup, navigation, forms, and destructive confirmations
6. create the `core`, `contracts`, `adapters`, `drivers`, and `composition` module boundaries
7. add the production Dockerfile and one-service Compose file
8. add `bun:sqlite` and numbered migrations
9. add first-run setup token and owner authentication with `Bun.password`
10. add the Docker `ContainerRuntime` implementation using `Bun.spawn()` and argument-array enforcement
11. add fixed-root filesystem helpers and path-confinement tests
12. add manifest reading and writing
13. add the single operation queue
14. add automatic port selection
15. add the first Minecraft `ServerDriver` and launch one Paper shard
16. stream logs through SSE
17. send Minecraft commands through RCON
18. add soft deletion
19. add backup and restore
20. add Modrinth installation through the catalog adapter
21. add typed Minecraft settings
22. add Core Keeper as the second server driver
23. add one approved non-game application and review which abstractions were actually reused

After steps 15 and 22, review the contracts. Remove unused generality and add only methods proven necessary by both implementations.

### First internal milestone

> From a clean Ubuntu host, run `docker compose up -d`, create the owner account, launch a Paper shard under `/srv/worldweaver/shards/minecraft/<slug>`, view its live logs, send a Minecraft command, recreate its container without losing the world, and move it safely to trash.


---

## Reference implementation notes

- Bun's official documentation provides SvelteKit setup guidance, native SQLite with transactions and WAL mode, Argon2id password hashing through `Bun.password`, and argument-array subprocess execution through `Bun.spawn`.
- shadcn-svelte supports SvelteKit and Bun-based setup; its CLI copies component code into the repository, which fits the project's ownership and customization goals.
- shadcn-svelte CLI supports `init --preset <preset>`; Worldweaver uses preset `b1VlItuK` as its checked-in design baseline.
- Pin exact runtime, adapter, and image versions for releases and verify them in CI before publishing.
