# Claude payload fixtures

Hook payloads in the shape the Claude Code CLI sends a PreToolUse hook, one JSON file each.

**Provenance: mixed.** The `captured-*.json` files are real PreToolUse payloads from Claude Code
CLI 2.1.334 (a main-agent call, a subagent call, and the non-terminal `Agent` tool call), with identifiers
and paths scrubbed. Every other file is synthetic, written from the measured table in
`docs/Command-Guard.md`. The capture confirmed the table's key sets, that `session_id` is the same for the
main agent and its subagents, and that a subagent's payload differs only by `agent_id` and `agent_type`.
Keep `stamp.json` current when a file is replaced.
