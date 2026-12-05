# Copilot CLI payload fixtures

Hook payloads in the shape the standalone Copilot CLI documents for its native `preToolUse`
event, one JSON file each.

**Provenance: mixed.** The `captured-*.json` files are real `preToolUse` payloads from GitHub Copilot CLI
1.0.120 (a main-session call, a subagent's call, and the `task` call that starts a subagent), with
identifiers, timestamp and paths scrubbed. They show `toolArgs` arriving as an object and a subagent
carrying its own `sessionId` plus `parentAgentId`. Every other file is synthetic, written from GitHub's
hooks documentation (read 2026-12-02); the guard reads both `toolArgs` forms. Keep `stamp.json` current
when a file is replaced.
