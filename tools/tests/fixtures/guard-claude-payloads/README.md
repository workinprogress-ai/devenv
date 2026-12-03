# Claude payload fixtures

Hook payloads in the shape the Claude Code CLI sends a PreToolUse hook, one JSON file each.

**Provenance: synthetic.** They are written from the measured table in `docs/Command-Guard.md`
(payload keys, the subagent fields), not captured from a real run. A real capture from a
throwaway Claude run in an isolated config directory (the denied subagent, the background
subagent, field parity, and whether `session_id` is stable across a session's calls) is a
user-owned task and has not been done; replace these files with the capture and keep the
`stamp.json` current when it is.
