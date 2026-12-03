# Copilot CLI payload fixtures

Hook payloads in the shape the standalone Copilot CLI documents for its native `preToolUse`
event, one JSON file each.

**Provenance: synthetic.** They are written from GitHub's hooks documentation (read on
2026-12-02), not captured from a real run. The documentation is itself unsure whether
`toolArgs` is a JSON string or an object, so there is a fixture for each; the guard reads
both. A real capture from the Copilot CLI under a throwaway `COPILOT_HOME` (the real
`toolArgs` type, a subagent's call, an MCP tool's `toolName`, and whether the flat deny
reaches the model) is a user-owned task and has not been done; replace these files with
the capture and keep `stamp.json` current when it is.
