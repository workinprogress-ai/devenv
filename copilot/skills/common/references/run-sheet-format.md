# Run-Sheet Format

A run-sheet is the schedule of one orchestrated run: what is to be done, to which tickets, by which kind of worker. `/devenv-orchestrate` writes it and is its only writer. It is published as an artifact comment (`artifact_type: run-sheet`) on the run's root ticket, whatever that ticket's type; only an ad-hoc run without a root ticket keeps it as a local file in `.local-artifacts/`.

A run-sheet holds the schedule and the last known state. Worker records, reports and approvals stay on the machine that runs the workers, in `.runtime/agents/<run>/`.

```markdown
# Run-sheet: <short title>

**Run:** <run name>
**Orchestrator:** <session name> (<CLI>, session <first 8 characters of its session ID>)
**Commission:** <what is to be done, to which tickets, and where each result goes>
**Dependencies:** <link to the grooming document or roadmap that holds the wave table>

| Wave | Ticket | Skill | Kind | CLI | Model | Effort | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | acme/api#12 | plan | attended, documents | claude | sonnet | | done |
| 1 | acme/web#7 | plan | attended, documents | claude | sonnet | | needs user |
| 2 | acme/api#15 | delegate | unattended, code | claude | sonnet | high | waiting |
```

Rules:

- **Run** names the run folder. **Orchestrator** names the one session that drives this run-sheet. The session ID tells sessions with the same name apart; in Claude Code it is in `CLAUDE_CODE_SESSION_ID`. Another session asks the user before it takes over, and then replaces the line.
- **Commission** is the user's. The orchestrator changes it, or the rows, only when the user asks.
- **Wave** and **Ticket** follow the [wave format](./wave-format.md). The run-sheet does not copy the dependencies or their reasons; it links to them.
- **Skill** is the skill the worker runs, without the `devenv-` prefix. A ticket that goes through several skills has one row per skill, in order.
- **Kind** comes from the worker-kind table of the [skills registry](../../devenv-help/references/skills-registry.md#worker-kinds). The user may override it per row; the orchestrator passes the choice to `agent-start` with `--kind` and `--changes`. The launch rules then follow the choice, and none of them is skipped.
- **CLI**, **Model** and **Effort** are shown before anything starts. An empty cell means the default applies; an empty Effort means none is passed.
- **State** is the last state the orchestrator saw: `waiting` (depends on something not cleared), `cleared`, `running`, `needs user`, `held by user`, `done`, `failed`, `removed`. It is a record, not the truth: on resume the orchestrator compares it with tickets, plans, PRs, releases and worker records, and the live state wins.
- A ticket is on at most one active run-sheet, and a root ticket has at most one.
