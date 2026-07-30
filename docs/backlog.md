# Backlog — Worldweaver

Hand-written, hand-curated. Remove entries when complete or no longer relevant.


## Bugs

### 🐛 Console shows error when no container exists

The `/shards/[id]/logs` SSE endpoint and PTY terminal attempt Docker operations on non-existent containers.

```
Error response from daemon: No such container: ww-873fe5ce-f579-4f31-8acf-6947cde09565
[PROCESS EXITED: 1]
```

The console should be inactive (not attempting connection) when there's no Docker container running for the shard.

**Status:** ❌ Open

### 🐛 Console always says "Reconnecting" when container is stopped

The console/terminal UI should show a clean "stopped" state instead of perpetual reconnection attempts.

**Status:** ❌ Open

