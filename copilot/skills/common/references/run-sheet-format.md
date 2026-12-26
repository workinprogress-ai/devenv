# Run-Sheet Format

A run-sheet is the schedule of one orchestrated run: what is to be done, to which tickets, by which kind of worker. `/devenv-orchestrate` writes it and is its only writer. It is published as an artifact comment (`artifact_type: run-sheet`) on the run's root ticket, whatever that ticket's type; only an ad-hoc run without a root ticket keeps it as a local file in `.local-artifacts/`.

A run-sheet holds the schedule and the last known state. Worker records, reports and approvals stay on the machine that runs the workers, in `.runtime/agents/<run>/`.

```markdown
# Run-sheet: <short title>

**Run:** <run name>
**Orchestrator:** <session name> (<CLI>, session <first 8 characters of its session ID>)
**Commission:** <what is to be done, to which tickets, and where each result goes>
**Dependencies:** <link to the grooming document or roadmap that holds the wave table>
**Planning standard:** phase-green, commit-aligned, AI review before cleanup
**Agenda:** the whole plan unattended
**Commits and PRs:** you see the titles of each ticket's commits once; then they are made and pushed, and the PR is opened. Nothing is merged until you say so.

| Wave | Ticket | Skill | Kind | Branch | CLI | Level | Model | Effort | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | acme/api#12 | plan | attended, documents | | claude | complex | opus | high | done |
| 1 | acme/web#7 | plan | attended, documents | | claude | standard | sonnet | | needs user |
| 2 | acme/api#15 | delegate | unattended, code | 15-item-export | claude | standard | sonnet | | waiting |

## Notes

| From | For | Note | Delivered |
| --- | --- | --- | --- |
| plan-api-12:3, user | acme/api#15 | "use the v2 name" → the endpoint is /v2/items | no |
| plan-web-7:2:1, finding | acme/api#12 | the table has no index → plan one | yes |

## Findings

| # | Finding | Repo | Found by | Blocks | Became |
| --- | --- | --- | --- | --- | --- |
| 1 | Export drops the last row | acme/web | delegate-api-15:2, plan-web-7:3 | acme/api#15 | created acme/web#31, in this run |
| 2 | Old settings page still linked | acme/web | plan-web-7:3 | | open |
```

Rules:

- **Run** names the run folder. **Orchestrator** names the one session that drives this run-sheet. The session ID tells sessions with the same name apart; in Claude Code it is in `CLAUDE_CODE_SESSION_ID`. Another session asks the user before it takes over, and then replaces the line.
- **Notes** lists what came up in one place and concerns another ticket, and only exists when there is something. **From** is the worker, by its name, and its report (`WORKER:REPORT` or `WORKER:REPORT:N`), or `orchestrator` for what the user said there, and then `user` or `finding`. **Delivered** is `no` until the note has reached its place; then `yes`, or `declined` when the user decided against it. A point that the user [declined a worker for](../../devenv-orchestrate/references/running.md#offer-a-worker-for-what-is-left-over) stands here too.
- **Findings** lists what workers found that no ticket covered, and only exists when there is something. The same finding from two workers is one row that names both. **Became** is `open` until the user has decided; then `created OWNER/REPO#N` with "in this run" or "backlog", `commented on OWNER/REPO#N`, or `dropped`.
- **Commission** is the user's. The orchestrator changes it, or the rows, only when the user asks.
- **Planning standard** is there when the run plans code. It holds the answers that plan workers use without asking. The user can change it for the run, or for one ticket: then add the exception to the line, such as `; acme/web#7: no review phase`. A plan worker still asks when a plan needs something else, and the user still approves every outline.
- **Agenda** is there when the user set one choice for all plans of the run, or for one ticket as an exception. It is one of the choices that a [plan worker offers](../../devenv-plan/SKILL.md#11-offer-to-approve-the-agenda-now-when-phases-are-for-delegation). The plan worker then proposes that agenda directly. It is no approval: the agenda of each plan is still approved on its own.
- **Commits and PRs** is there when the commission includes them. The yes to the run-sheet covers committing, pushing and opening the PR, except for the look at the titles. The user can choose for the run, or for one ticket as an exception in this line: "commit without asking", which leaves out that look; or to review the messages, the PR draft, or both, which makes those rows attended.
- **Wave** and **Ticket** follow the [wave format](./wave-format.md). The run-sheet does not copy the dependencies or their reasons; it links to them.
- **Skill** is the skill the worker runs, without the `devenv-` prefix. A ticket that goes through several skills has one row per skill, in order.
- **Kind** comes from the worker-kind table of the [skills registry](../../devenv-help/references/skills-registry.md#worker-kinds). The user may override it per row; the orchestrator passes the choice to `agent-start` with `--kind` and `--changes`. The launch rules then follow the choice, and none of them is skipped.
- **Branch** is there for rows that change code, and is the same in all rows of a ticket: `<ticket number>-<short topic>`, only the topic for a local ticket file, or the PR's own branch for work on an open PR. `/devenv-open-pr` and the progress reports find the ticket by that number. The yes to the run-sheet covers creating, switching to, updating and finishing it.
- **Level** is `standard` or `complex`, or empty when the user chose a model for the row. **CLI**, **Level**, **Model** and **Effort** are shown before anything starts. The model and effort of a level are the ones of the personal settings when the worker starts. An empty Model means the CLI's own default; an empty Effort means none is passed.
- **State** is the last state the orchestrator saw: `waiting` (depends on something not cleared), `cleared`, `running`, `needs user`, `held by user`, `done`, `failed`, `removed`. It is a record, not the truth: on resume the orchestrator compares it with tickets, plans, PRs, releases and worker records, and the live state wins.
- A ticket is on at most one active run-sheet, and a root ticket has at most one.
