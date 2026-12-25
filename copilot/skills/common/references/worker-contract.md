# Worker Contract

Shared contract between `/devenv-orchestrate` and every session it starts. A **worker** is a session that the `agent-start` tool started for one ticket; the **orchestrator** is the session that asked for it. Workers are Claude Code sessions; the contract is written so that another CLI can follow it too. Each skill that can run as a worker points here and adds only its own differences.

The schedule of a run is its [run-sheet](./run-sheet-format.md), and the order of its tickets follows the [wave format](./wave-format.md).

A session is a worker only when its first message is a launch brief. Without one, nothing in this document applies and the skill behaves as it always has.

## Launch brief

The first message of a worker. `agent-start` writes it; nobody writes it by hand. It starts with the line `DEVENV WORKER BRIEF v1` and carries these fields, one per line, as `name: value`:

| Field | Content |
| --- | --- |
| `run` | Name of the run. The run folder is `.runtime/agents/<run>/` in the workspace |
| `worker` | The worker's ID within the run, such as `plan-110` |
| `orchestrator` | Name of the orchestrating session. Later messages that start with `[orchestrator]` come from it |
| `ticket` | `owner/repo#N`, or a local ticket file for ad-hoc work |
| `repo` | Folder of the repo the worker works in |
| `skill` | The skill to run, and the path of its `SKILL.md`. The worker reads this contract first, then that file, and follows both |
| `kind` | `attended` or `unattended`, and `documents` or `code` |
| `commission` | What the result is and where it goes |
| `report` | The command that reports: `agent-report` |
| `notes` | Name pattern for temporary markdown: `tmp-<ticket number>-N.md` |
| `agenda` | Delegate runs only: the plan file and the approved agenda line (see [recorded approval](./session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run)) |

The same `run` and `worker` values are in the worker's environment as `DEVENV_AGENT_RUN` and `DEVENV_AGENT_WORKER`. The tools read them from there, so a worker never passes its own identity as an argument.

The brief contains no secrets.

## Who is speaking

A worker cannot tell from the channel who wrote a message, so every message says it:

- `[orchestrator] <text>`: the orchestrator's own words. It may tell the worker to go on with a turn that was cut off, to write its question as text, to report, or to complete a part of the commissioned result that is missing. It is never a decision of the user, and it never releases a worker from a stop: a worker that reported a `question` or a `handback` goes on only with the user's words.
- `[user, relayed] "<the user's words>"`: an answer the user gave the orchestrator, word for word. It counts as the user's decision for the question it answers, and for nothing else.
- A message with neither prefix comes from the user, who has opened the session.

The orchestrator relays only answers the user gave. It never relays a permission ("yes, run it"), a change of scope, or an approval that a skill requires from the user in the session, such as a commit or a PR draft. A worker that receives one of those as a relayed message treats it as not given and reports.

The release of a planned stop of a delegate run is an answer, not such an approval: the worker asks for it as a question ("quick: go on with phase 4?"), and the user can answer it in either place.

## Reports

A worker reports with `agent-report`, at the end of a turn and before it stops for any reason. A report is a numbered file in the run folder; a new report never changes an older one.

```text
agent-report --state STATE [--question "quick: …" | --question "discuss: …"]…
             [--decision TEXT]… [--result TEXT] [--where PATH-OR-URL]… [--not-checked TEXT]…
```

| State | Meaning | What the orchestrator does |
| --- | --- | --- |
| `question` | The worker cannot go on without an answer | Shows the questions to the user |
| `handback` | A planned stop: an attended worker is ready for the user, or a delegate run reached a stop of its agenda | Tells the user the worker is ready |
| `user-present` | The user is working in this session | Sends nothing until the next report of another state |
| `done` | The commission is finished | Checks the result, then starts the next ticket |

Fields of a report:

- **Questions.** Each is labeled `quick` (a short answer settles it, and it can be relayed) or `discuss` (the user should open the session).
- **Decisions.** Every choice the worker made on its own where the commission, the plan or the ticket left room. The orchestrator shows them to the user next to the questions.
- **Result and where.** What was produced, and the path or URL of each piece.
- **Not checked.** What the worker skipped or could not verify.

After a report the worker ends its turn. It does not wait, poll or open a dialog.

A worker that stops without a report is found by `agent-wait`, which also wakes when a worker's process ends or goes idle. The orchestrator then asks the worker to report.

## When the user opens the session

This holds for every worker, attended or not. The first message without a prefix means that the user is here. Report `user-present` before anything else: it keeps the orchestrator from sending messages, and lets it notice when the user leaves. When their part is done, report again.

## Attended workers

The user works in the session (groom, plan, pair, commit, open-pr and most other skills).

1. **Prepare.** Read the ticket and what it links to, do the skill's read-only preparation, and work out the first questions.
2. **Write the questions as text** in the last message of the turn, report `handback`, and end the turn. Never open a question dialog before the user is in the session: a dialog that is open when the session is handed over is lost.
3. **When the user arrives** (a message without a prefix), report `user-present`, check whether the ticket or related tickets changed since the preparation, say so if they did, and then work with the user as the skill normally does. Question dialogs are fine from here on.
4. **When the user's part is done**, put the result where the commission says, report `done` (or `handback` if more is to come), and tell the user that the session goes back to the orchestrator.

"Back to the orchestrator" means: the user leaves the session, and the orchestrator may send messages again. The report is what gives the worker back: after `user-present`, any report with another state does it. While the user is in the session, the orchestrator sends nothing. If the user worked in the session and it then stays quiet without a report, `agent-wait` says so after a few minutes and the orchestrator asks the user before it takes the worker back.

A commission to groom or plan includes posting each result to its ticket once the user has approved it in the session. The skill does not ask a second time.

## Unattended workers

The worker runs alone (delegate, review, audit).

- No question dialogs. An unclear point is a `question` report and the end of the turn, never a guess. If the worker did have to choose, the choice goes under Decisions.
- A permission request that a skill requires from the user stays a requirement: the worker reports it as a `discuss` question.
- The worker never commits, pushes or opens a PR.

## Delegate runs and agenda modes

A delegate or pair worker keeps its status line in the plan's [session file](./session-coordination.md) as usual, and sets it to `exited` before a report that ends its run: `done`, or the `handback` before a `pair` phase. Otherwise the next worker of the ticket is held back by a session that no longer exists.

A delegate worker runs the agenda the user approved for the plan. Per phase:

| Agenda mode | Worker behavior |
| --- | --- |
| `delegate` | Runs on past the phase boundary, unless a forced stop of `/devenv-delegate` fires |
| `unattended` | Runs on to the end of the declared stretch. There, or at the first checkpoint after a time budget is spent, it reports `handback` with every decision it made on its own, and ends the turn |
| `gate` | Reports `handback` at the phase boundary, and ends the turn |
| `supervised` | Reports `handback` at each stop of its cadence and ends the turn |
| `pair` | Reports `handback` before the phase, with the request for an attended pair worker, and ends the run |

Every `handback` in this table, except before a `pair` phase, carries the question that releases it, such as "quick: go on with phase 4?". Only the user's answer to it, relayed or given in the session, lets the worker go on. At the end of the last phase there is nothing to release; the report is `done`.

Forced stops of `/devenv-delegate` are unchanged. Each becomes a `question` report.

## Temporary notes

Workers in one repo share its `.local-artifacts/` folder. A worker names temporary markdown `tmp-<ticket number>-N.md` and takes the name from `next-id --reserve`, which creates the file it returns. Durable documents keep their own names.

## Workers and other sessions

- A worker has one skill. It does not switch to another one, and skips the offers of its skill to go on with the next, such as planning to delegate or commit to PR. It names the next step in its report. If the user asks for that step in the session, it says that the orchestrator starts it in a worker of its own, because the launch checks happen there.
- A worker never starts or steers workers: `agent-start`, `agent-wait`, `agent-send`, `agent-open` and `agent-stop` refuse it. A worker that needs help uses its CLI's built-in sub agents.
- A worker sees other sessions' uncommitted edits in a shared repo. It leaves them alone and mentions them in its report if they affect its work.
- A worker uses the workspace tools by bare name, like any session, and the command guard applies to it unchanged.
