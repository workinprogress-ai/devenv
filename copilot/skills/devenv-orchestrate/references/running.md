# Running

The loop of a run, from the first start to the last report. The tools' complete options are in `<tool> --help`; the rules for workers are in the [worker contract](../../common/references/worker-contract.md).

## Start

For each row that is cleared, in wave order, up to the limit:

```bash
agent-start --run RUN --ticket TICKET --skill devenv-SKILL --repo DIR \
    --orchestrator "NAME OF THIS SESSION" --commission "WHAT, AND WHERE THE RESULT GOES"
```

- Add `--run-sheet` with the URL of the run-sheet's comment, or its file, and `--note WORKER:REPORT[:N]` for each undelivered [note](#pass-on-notes) for this ticket.
- Add `--plan FILE` for `devenv-delegate`, and `--model`, `--effort`, `--cli`, `--kind` and `--changes` only where the run-sheet has a value that is not the default.
- **The commission** is what the worker knows about the user's wish. Name the result, the place for it, and what the user said about this ticket. For groom and plan it says that the approved result is posted to the ticket. For a code plan, name the run's planning standard where the run-sheet differs from the usual one, for the run or for this ticket; plan workers know the usual one. If the run-sheet has a standard **Agenda**, name it too.
- **Refused (exit 3, `refused:`).** Tell the user the reason in one line and leave the row waiting. Typical cases clear themselves: the repo is occupied, the limit is reached.
- **Held back (exit 3, `warning:`).** Show each warning and ask. Only on a yes repeat the call with the printed `--confirm-warnings TOKEN`. A token counts only for the start that printed it. If several starts have the same warning, one question can cover them when it names all of them; each start still gets its own token.
- **Failed (exit 1).** Show the message. An untrusted folder needs the user once: the message names the `agent-trust` command they run in a terminal. If the tool says that the worker stays on record, end it with `agent-stop` before the next try.

**Before an unattended start,** read the plan once for what would stop the run: open `[QUESTION]`s, `decision:` and `owner: User` tasks, `guard:` marks. Ask the user about them now, and have the answers written into the plan by the user or a plan worker, not by you. Without an approved agenda, a delegate worker cannot start, also when the user chose to decide on it later: offer a plan worker with the commission "Only have the user approve the agenda of PLAN; write no new plan." It also fetches the plan from the ticket when there is no local copy.

**Before each start that changes code,** look at the repo with `git status` and `git branch --show-current`, and tell the user which branch the work will land on. If it is the default branch, or the branch of another ticket, ask them to switch first; you never do that yourself. Name uncommitted work of the same ticket in the commission, so that the worker does not stop to ask about it. A commit worker always gets the warning about uncommitted files, because they are its work: ask about it together with the offer of the commit. So do the workers that follow each other on one ticket, as in a [pair phase](#a-pair-phase-inside-a-delegate-run). A warning about another *active session* is expected next to a running worker of this run, and after one that was ended at a planned stop. In every case look at the session file it names, and tell the user whose it is.

## Wait

Run `agent-wait --run RUN` as a tracked background command, so that you are notified when it exits: in Claude Code with the shell tool's background mode, in Copilot with an async terminal. Then end your turn. Never poll, and never run it in the foreground while the user might want to talk to you.

It prints JSON when something happened. Afterwards:

1. Show or act on every event.
2. Start the next wait, with `--handled WORKER:N` for each report you have dealt with and `--handled WORKER` for a silent worker. **Dealt with means shown to the user, not answered by them**; otherwise the wait returns the same question again at once. Keep the open questions in your own list until they are answered.

After the first start, tell the user once about two commands for a terminal of their own. You never run them yourself, and you go on reporting every waiting worker here as it happens:

- `agent-list --run RUN --follow` shows the run live.
- `agent-next --run RUN` opens the workers that need them, one after the other. Several terminals can run it at once.

Keep exactly one wait per run, from the first start until every worker has ended: also while all of them wait for the user, after a tool failed, and after you gave the user a command to open a worker. The user can open any worker on their own, and only a running wait brings you its reports. A wait that ends with `"pending": 0` means that no worker is left; do what is still owed, such as rows that were refused before. If the user talks to you while a wait runs, just answer; it goes on.

| Event | Do |
| --- | --- |
| `report`, `question` | Show it as a question for the user, with the event's `open` command |
| `report`, `handback` | The worker is ready for the user: show its questions and the event's `open` command. From a delegate run it is a planned stop: show what it says about the phase and its question. Only the user's words release it, as a relayed answer |
| `report`, `user-present` | Nothing to show: the user is in that session. Pass it as handled like any report |
| `report`, `note` | [Pass the notes on](#pass-on-notes). The worker goes on by itself |
| `report`, `done` | [Check the result](#check-a-result), then start the next row |
| `no-report` | Ask the worker once: `agent-send --message "Your turn ended without a report. Report where you are with agent-report."` If it stays silent, tell the user |
| `blocked` | A dialog is open that nobody sees. Tell the user and show the event's `open` command, with which they can answer it; or offer to have the worker write the question as text, with `--take-back` if the user had the worker |
| `stalled` | Tell the user how long the log has been quiet. A long test run can look like this. Stop it only on their word; that needs `agent-stop --force`, which cuts off what it is doing |
| `user-left` | The user was in that session and left it without a report. Do not ask them; `agent-send --take-back --message "The user has left this session. Look for answers in your draft, then report where things stand."` Only if the event says that the CLI no longer lists the session, tell the user and ask what happened to it |

A worker that ran out of quota ends silently or with an error in its log. Tell the user and leave it; restarting costs more quota.

## Show what needs the user

Collect what is open and show it in this order:

1. **Finished work that waits for a commit.** It keeps its repo occupied. Offer a commit worker, then an open-pr worker. If the report names open blockers of a review, show those first and offer no commit until the user has decided on each: have it fixed, or accept it.
2. **Questions and workers that wait,** first the ones whose answer lets most other tickets start.
3. **Workers the user holds.** One line each; the wait tells you when they report.

For each worker: the ticket, the command that opens it (`open` in the event and in `agent-list --json`), its questions with `quick` or `discuss`, and next to them the **decisions it made on its own** and what it did not check. Decisions come from the report as written; do not leave one out because it looks harmless. Use structured questions for quick ones, a few at a time.

**Documents.** Show every document that a report names under `where`, each time, as a link that opens from this chat: a file in the form this session uses for files, a comment by its URL. If it is a draft and the report has open questions, add: "You can answer in the file: write below a question, or anywhere else, on a line that starts with `>>`. Save it and tell me when you are done." When the user says here that they are done, ask the worker with `--message` to look into the draft and report. When you offer the command that opens such a worker, say that commenting on the draft next to the chat can only work in a terminal, not in VS Code.

## Relay an answer

```bash
agent-send --run RUN --worker ID --relay "THE USER'S WORDS"
```

- Relay the user's words unchanged. If they are unclear for the worker, ask the user, or add your own `--message` with the context; never rewrite the answer.
- Several answers for one worker go in one call, each naming its question.
- **Not relayed:** a permission, a change of scope, and the approval of a commit. For those, show the command that opens the worker. Do the same for a `discuss` question; if the user answers it here as final, relay it.

## Relay an approval

A question of the kind `approve` or `approve-agenda` asks the user to approve a document: an outline, a plan, an agenda, a grooming document, a roadmap or a PR draft.

1. **Show it first**: what is to be approved, the link to the file, the decisions the worker made on its own, and for an agenda the full table from the report. Then ask, as a structured question.
2. **On a yes:** `agent-send --run RUN --worker ID --relay "THE USER'S WORDS" --approve REPORT`, or `--approve REPORT:N` for one question of several.
3. **"Approve all"** covers the requests you have just shown, and no other: one call per worker.
4. **A yes with changes** ("fine, but split phase 3") is an answer. Relay it without `--approve`. The worker changes the document and asks again; show the new version. Another agenda goes the same way, also when the worker is done and not ended. If it has ended, start a plan worker for the change.
5. **In advance:** when the user has discussed enough and says so before the plan is written ("write the plan, I approve it, no need to ask again"), relay the words without `--approve`, also when a request for the outline is open. The plan worker knows [what that covers](../../devenv-plan/SKILL.md#approval-in-advance) and reports `done` with a summary. Show all of it: the link, the phases, the agenda, the decisions it made after the approval, and what is needed before the start. Say that the user can [take the approval back](./run-sheet.md#change-a-run) until the run starts.
6. **Refused** because the file has changed: have the worker look at the file and ask again, with `--message`.

The worker posts the document and records the agenda, never you.

## Pass on notes

A `note` report holds what came up in one worker and concerns another ticket: the user's words (`user`) or something the worker found (`finding`). Enter each in the run-sheet, take the first line that fits, and tell the user in one line where it went.

| The note | Do |
| --- | --- |
| Is for a ticket outside the run | Offer a comment on that ticket |
| Changes the scope, design or dependencies of its ticket | Propose a groom worker, and hold the ticket until that is done |
| Is for a ticket with a finished plan, or with code work that has started | Ask the user what should happen |
| Is for a ticket with an active worker | `agent-send --run RUN --worker ID --note WORKER:REPORT[:N]`, with your next message or as soon as it takes one |
| Is for a ticket that has not started | Keep it on the run-sheet; its worker gets it with `agent-start --note` |

- A finding is never the user's word. Show it to them; what follows from it is their decision.
- What the user tells you directly about a ticket is routed the same way, with `--relay` and a `--message` that says it answers no question. For a new worker, quote it in the commission. If it is meant for several tickets, say which ones you read it as, and ask when that is unclear.
- A message to a worker with an open question starts a new turn; the worker then reports the question again.
- **Only one groom worker at a time works on a shared grooming document.** Let the others wait, even if their tickets are in the same wave.

## Offer a worker for what is left over

Something can come up that is work for a skill you can start: a grooming document that no longer matches the plans, or a new ticket. Offer a worker for it; do not tell the user to run the skill.

- **When:** as soon as it comes up. Collect findings about one document for a single groom worker. Offer it at the latest when the last planning worker of the wave is done.
- **The offer** is one question: the skill, the ticket, and the points the worker gets. A yes adds the row to the run-sheet and starts the worker. Never start one unasked: it is another kind of work than the commission.
- **The commission** lists each point with its source: the ticket, the worker, and the link to the plan or report, so that the user does not have to explain it again.
- **Hold back** tickets that depend on such a point: offer them neither for planning nor for execution until the grooming document is updated.
- **A no** is entered on the run-sheet as `declined`.
- **A skill you cannot start yet** gets a handoff block to paste, per the [Skill Handoff Protocol](../../common/references/skill-handoff-protocol.md), with the same points.

## Change a worker's model

Only at the user's request:

```bash
agent-model --run RUN --worker ID --worker ID2 --model MODEL [--effort LEVEL]
```

Tell them which workers change at once and which only with their next message; the tool says it per worker. Put the new model and effort in the run-sheet. If it refuses a worker because the user has it open, they change the model there themselves. The command that opens a worker can be a new one afterwards, so show the current one from then on.

## Open a worker for the user

**In a terminal** the user runs the `open` command that you have shown with the worker (`agent-next --run RUN --worker ID`), or `agent-next --run RUN` for all that wait. They leave it with Ctrl+Z. Nothing has to be stopped or handed over, and you have nothing to do for it. While they have the worker open, it is listed as `with-user` and `agent-send` refuses it.

**In VS Code** a session can only be opened after its worker process has ended: `agent-open --run RUN --worker ID --vscode` stops it, opens a window on the worker's repo, and prints the remaining steps. Pass those on in full: the session opens only in the window on that repo. Users who want to pick for themselves run `agent-next --run RUN --vscode` in a terminal, with `--stay` to take one after the other. From then on send nothing until the wait returns something about that worker, or the user says they are done.

A worker that the user opened from inside the CLI's own list of agents does not show as `with-user`. If they say that they are in it, send nothing.

If it refuses because a question dialog is open, have the worker write the question as text with `agent-send --message`, or let the user answer in a terminal as the tool describes.

## Check a result

A report is a claim. Before a row counts as done, look at the result itself:

| Work | Look for |
| --- | --- |
| Groom, roadmap | The artifact on the ticket (`issue-artifact-list`), with nothing pending. New tickets: propose them for the run-sheet |
| Plan | The plan on the ticket, no open questions, `plan-parse --lint` clean. An approved agenda, if delegate comes next |
| Delegate | The plan's tasks ticked, changed files in the repo, tests named in the report. What it says under "not checked" goes to the user, and so do findings that a review left open |
| Pair | As for delegate, for the phases it was started for |
| Commit | The commit in `git log` |
| Open-pr | The PR, with `pr-get` |

If something is missing, say so to the worker with `--message` and wait for its next report. If it is still missing then, tell the user.

Then end the worker with `agent-stop`, update the run-sheet, and start the next row that is cleared. If `agent-stop` says that the worker is in the middle of a turn, try again after its next report. If it says that the user has the worker open, do not use `--force`: ask them to leave that session, and try again when the wait returns. If it says that the worker was given to the user, who does not have it open now, ask whether they are done with it; on a yes, use `--force`.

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

1. All phases of the agenda are done, or the user wants to commit earlier ([how](#commit-at-a-planned-stop)) → offer a commit worker, then an open-pr worker, for the same ticket. Between the two the user has to push the branch; say so, and start the open-pr worker when they have. Both are attended: they prepare. The user approves the commit in the worker's session, and the PR draft there or [from here](#relay-an-approval).
2. PR open → `agent-stop --run RUN --ticket TICKET --release`. The next ticket for that repo can start.
3. Given up → ask the user what happens to the changes first; `--release` only after that.

A ticket that waits for the execution of another starts once that one is released, or merged where the repo has no releases. Check with `release-list` and `pr-get`; a merge alone does not count in a repo that has releases. Nothing wakes you for either, so tell the user what the ticket waits for and ask them to say when it is out.
