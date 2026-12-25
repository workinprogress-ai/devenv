# Running

The loop of a run, from the first start to the last report. The tools' complete options are in `<tool> --help`; the rules for workers are in the [worker contract](../../common/references/worker-contract.md).

## Start

For each row that is cleared, in wave order, up to the limit:

```bash
agent-start --run RUN --ticket TICKET --skill devenv-SKILL --repo DIR \
    --orchestrator "NAME OF THIS SESSION" --commission "WHAT, AND WHERE THE RESULT GOES"
```

- Add `--plan FILE` for `devenv-delegate`, and `--model`, `--effort`, `--cli`, `--kind` and `--changes` only where the run-sheet has a value that is not the default.
- **The commission** is what the worker knows about the user's wish. Name the result, the place for it, and what the user said about this ticket. For groom and plan it says that the approved result is posted to the ticket.
- **Refused (exit 3, `refused:`).** Tell the user the reason in one line and leave the row waiting. Typical cases clear themselves: the repo is occupied, the limit is reached.
- **Held back (exit 3, `warning:`).** Show each warning and ask. Only on a yes repeat the call with the printed `--confirm-warnings TOKEN`. A token counts only for the start that printed it. If several starts have the same warning, one question can cover them when it names all of them; each start still gets its own token.
- **Failed (exit 1).** Show the message. An untrusted folder needs the user once, in a terminal. If the tool says that the worker stays on record, end it with `agent-stop` before the next try.

**Before an unattended start,** read the plan once for what would stop the run: open `[QUESTION]`s, `decision:` and `owner: User` tasks, `guard:` marks. Ask the user about them now, and have the answers written into the plan by the user or a plan worker, not by you. Without an approved agenda, a delegate worker cannot start: offer a plan worker with the commission "Only have the user approve the agenda of PLAN; write no new plan." It also fetches the plan from the ticket when there is no local copy.

**Before each start that changes code,** look at the repo with `git status` and `git branch --show-current`, and tell the user which branch the work will land on. If it is the default branch, or the branch of another ticket, ask them to switch first; you never do that yourself. Name uncommitted work of the same ticket in the commission, so that the worker does not stop to ask about it. A commit worker always gets the warning about uncommitted files, because they are its work: ask about it together with the offer of the commit. So do the workers that follow each other on one ticket, as in a [pair phase](#a-pair-phase-inside-a-delegate-run). A warning about another *active session* is expected next to a running worker of this run, and after one that was ended at a planned stop. In every case look at the session file it names, and tell the user whose it is.

## Wait

Run `agent-wait --run RUN` as a tracked background command, so that you are notified when it exits: in Claude Code with the shell tool's background mode, in Copilot with an async terminal. Then end your turn. Never poll, and never run it in the foreground while the user might want to talk to you.

It prints JSON when something happened. Afterwards:

1. Show or act on every event.
2. Start the next wait, with `--handled WORKER:N` for each report you have dealt with and `--handled WORKER` for a silent worker. **Dealt with means shown to the user, not answered by them**; otherwise the wait returns the same question again at once. Keep the open questions in your own list until they are answered.

Keep exactly one wait per run, and only while a worker is working or with the user. When all of them wait for the user, start none; the next one follows your next `agent-send`, `agent-start` or `agent-open`. A wait that ends with `"pending": 0` and no events needs no message, but first do what is still owed: end workers and start rows that were refused before. If the user talks to you while a wait runs, just answer; it goes on.

A worker that the user opens on their own, from the session list, wakes nobody while no wait runs. So ask the user to open workers through you, or to tell you when they are back, and look for new reports with `agent-list` whenever they write to you.

| Event | Do |
| --- | --- |
| `report`, `question` | Show it as a question for the user |
| `report`, `handback` | The worker is ready for the user: show its questions, offer to answer here or to open it. From a delegate run it is a planned stop: show what it says about the phase and its question. Only the user's words release it, as a relayed answer |
| `report`, `user-present` | Nothing to show: the user is in that session. Pass it as handled like any report |
| `report`, `done` | [Check the result](#check-a-result), then start the next row |
| `no-report` | Ask the worker once: `agent-send --message "Your turn ended without a report. Report where you are with agent-report."` If it stays silent, tell the user |
| `blocked` | A dialog is open that nobody sees. Tell the user; offer to open the worker, or to have it write the question as text |
| `stalled` | Tell the user how long the log has been quiet. A long test run can look like this. Stop it only on their word; that needs `agent-stop --force`, which cuts off what it is doing |
| `user-left` | Ask the user whether they are done with that worker. On a yes, `agent-send --take-back --message "The user is done here. Finish and report."` |

A worker that ran out of quota ends silently or with an error in its log. Tell the user and leave it; restarting costs more quota.

## Show what needs the user

Collect what is open and show it in this order:

1. **Finished work that waits for a commit.** It keeps its repo occupied. Offer a commit worker, then an open-pr worker.
2. **Questions and workers that wait,** first the ones whose answer lets most other tickets start.
3. **Workers the user holds.** Ask now and then whether they are finished with them.

For each worker: the ticket, its questions with `quick` or `discuss`, and next to them the **decisions it made on its own** and what it did not check. Decisions come from the report as written; do not leave one out because it looks harmless. Use structured questions for quick ones, a few at a time.

## Relay an answer

```bash
agent-send --run RUN --worker ID --relay "THE USER'S WORDS"
```

- Relay the user's words unchanged. If they are unclear for the worker, ask the user, or add your own `--message` with the context; never rewrite the answer.
- Several answers for one worker go in one call, each naming its question.
- **Not relayed:** a permission, a change of scope, and an approval that belongs into the session, such as an outline, a plan, an agenda, a commit or a PR draft. For those, open the worker. Offer the same for a `discuss` question; if the user answers it here as final, relay it.

## Open a worker for the user

`agent-open --run RUN --worker ID` stops the worker's process and prints how to open its session. Pass that on. From then on send nothing until the worker reports, or the user says they are done.

If it refuses because a question dialog is open, have the worker write the question as text with `agent-send --message`, or let the user answer in a terminal as the tool describes.

## Check a result

A report is a claim. Before a row counts as done, look at the result itself:

| Work | Look for |
| --- | --- |
| Groom, roadmap | The artifact on the ticket (`issue-artifact-list`), with nothing pending. New tickets: propose them for the run-sheet |
| Plan | The plan on the ticket, no open questions, `plan-parse --lint` clean. An approved agenda, if delegate comes next |
| Delegate | The plan's tasks ticked, changed files in the repo, tests named in the report. What it says under "not checked" goes to the user |
| Pair | As for delegate, for the phases it was started for |
| Commit | The commit in `git log` |
| Open-pr | The PR, with `pr-get` |

If something is missing, say so to the worker with `--message` and wait for its next report. If it is still missing then, tell the user.

Then end the worker with `agent-stop`, update the run-sheet, and start the next row that is cleared. If `agent-stop` says that the worker is in the middle of a turn, start a wait and try again after its next report. If it says that the user has the worker open, do not use `--force`: ask them to close that session, start a wait, and try again when it returns or the user says so.

## A pair phase inside a delegate run

A delegate worker stops before a phase with the mode `pair` and hands back. Then:

1. End it with `agent-stop`, without `--release`: the ticket keeps the repo.
2. Offer a pair worker for the same ticket, with a commission that names the plan and that one phase.
3. When it is done and checked, end it. If phases are still open, start a new delegate worker with the same plan; it goes on with the first open phase, under the same approval. If none is, go on with the commit.

## Commit at a planned stop

When the user wants to commit before they release a stop, such as a `gate`:

1. End the delegate worker with `agent-stop`, without `--release`, and start the commit worker.
2. Ask the user the question the stop left open, such as "go on with phase 3?". A commit is not an answer to it.
3. Start a new delegate worker only after that answer, and quote it word for word in the commission.

The same holds whenever a worker that waits at a planned stop is replaced. A new worker is never a way past a stop.

## Commit, PR and release

A code-changing ticket keeps its repo until its PR is open or the work is given up:

1. All phases of the agenda are done, or the user wants to commit earlier ([how](#commit-at-a-planned-stop)) → offer a commit worker, then an open-pr worker, for the same ticket. Between the two the user has to push the branch; say so, and start the open-pr worker when they have. Both are attended: they prepare, and the user approves in their session.
2. PR open → `agent-stop --run RUN --ticket TICKET --release`. The next ticket for that repo can start.
3. Given up → ask the user what happens to the changes first; `--release` only after that.

A ticket that waits for the execution of another starts once that one is released, or merged where the repo has no releases. Check with `release-list` and `pr-get`; a merge alone does not count in a repo that has releases. Nothing wakes you for either, so tell the user what the ticket waits for and ask them to say when it is out.
