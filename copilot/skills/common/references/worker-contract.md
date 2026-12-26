# Worker Contract

Shared contract between `/devenv-orchestrate` and every session it starts. A **worker** is a session that the `agent-start` tool started for one ticket; the **orchestrator** is the session that asked for it. Workers are Claude Code sessions; the contract is written so that another CLI can follow it too. Each skill that can run as a worker points here and adds only its own differences.

The schedule of a run is its [run-sheet](./run-sheet-format.md), and the order of its tickets follows the [wave format](./wave-format.md).

A session is a worker only when its first message is a launch brief. Without one, nothing in this document applies and the skill behaves as it always has.

## Launch brief

The first message of a worker. `agent-start` writes it; nobody writes it by hand. It starts with the line `DEVENV WORKER BRIEF v1` and carries these fields, one per line, as `name: value`:

| Field | Content |
| --- | --- |
| `run` | Name of the run. The run folder is `.runtime/agents/<run>/` in the workspace |
| `worker` | The worker's name within the run: its skill, the last part of its ticket's repo name, and the ticket, such as `plan-billing-110` |
| `orchestrator` | Name of the orchestrating session. Later messages that start with `[orchestrator]` come from it |
| `ticket` | `owner/repo#N`, or a local ticket file for ad-hoc work |
| `run-sheet` | Where the run's tickets and their dependencies are listed: a URL or a file. Not in every brief |
| `repo` | Folder of the repo the worker works in |
| `skill` | The skill to run, and the path of its `SKILL.md`. The worker reads this contract first, then that file, and follows both |
| `kind` | `attended` or `unattended`, and `documents` or `code` |
| `commission` | What the result is and where it goes. For a code plan also where this ticket differs from the [planning standard](./run-sheet-format.md) |
| `report` | The command that reports: `agent-report` |
| `notes` | Name pattern for temporary markdown: `tmp-<ticket number>-N.md` |
| `agenda` | Delegate runs only: the plan file and the approved agenda line (see [recorded approval](./session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run)) |

The same `run` and `worker` values are in the worker's environment as `DEVENV_AGENT_RUN` and `DEVENV_AGENT_WORKER`. The tools read them from there, so a worker does not pass its own identity as an argument. The one exception is a session that the user has reopened in a place that does not keep this environment, such as the VS Code panel: `agent-report` then says that the session has no `DEVENV_AGENT_RUN`, and the worker passes `--run` and `--ticket` with the values of its brief.

The brief contains no secrets.

## Who is speaking

A worker cannot tell from the channel who wrote a message, so every message says it:

- `[orchestrator] <text>`: the orchestrator's own words. It may tell the worker to go on with a turn that was cut off, to write its question as text, to report, or to complete a part of the commissioned result that is missing. It may also say that the user changed the session's model; the worker then only acknowledges it. It is never a decision of the user, and it never releases a worker from a stop: a worker that reported a `question` or a `handback` goes on only with the user's words.
- `[user, relayed] "<the user's words>"`: an answer the user gave the orchestrator, word for word. It counts as the user's decision for the question it answers, and for nothing else. A line below it says which question that is when the user answered in the control panel. If an `[orchestrator]` part next to it says that it answers no question, it is what the user said about this ticket, like a [note](#notes-for-other-tickets).
- `[user, relayed approval] …`: names the requests of one of the worker's reports that the user approves, with the words next to it or in the control panel. See [approvals](#approvals).
- `[user, relayed note] …`: what the user said about this ticket in the worker of another one. `[worker finding] …`: what another worker found out about it. See [notes](#notes-for-other-tickets).
- A message with neither prefix comes from the user, who has opened the session.

The orchestrator relays only answers the user gave. It never relays a permission ("yes, run it") or a change of scope. A worker that receives one of those as a relayed message treats it as not given and reports. The approval of a document, or of the titles of commits, is relayed only in the form described under [approvals](#approvals); a plain `[user, relayed] "looks good"` approves nothing. The one exception is a plan approved [in advance](../../devenv-plan/SKILL.md#approval-in-advance).

The release of a planned stop of a delegate run is an answer, not such an approval: the worker asks for it as a question ("quick: go on with phase 4?"), and the user can answer it in either place.

## Reports

A worker reports with `agent-report`, at the end of a turn and before it stops for any reason. A report is a numbered file in the run folder; a new report never changes an older one.

```text
agent-report --state STATE [--summary TEXT] [--question "quick: …" | --question "discuss: …"
             | --question "approve: WHAT | FILE" | --question "approve-agenda: AGENDA LINE | PLAN FILE"]…
             [--decision TEXT]… [--result TEXT] [--where FILE-OR-URL]… [--not-checked TEXT]…
agent-report --state note --note "user: TICKET | WORDS | EFFECT" | --note "finding: TICKET | WHAT | EFFECT"…
```

| State | Meaning | What the orchestrator does |
| --- | --- | --- |
| `question` | The worker cannot go on without an answer | Shows the questions to the user, and the command that opens the worker |
| `handback` | A planned stop: an attended worker is ready for the user, or a delegate run reached a stop of its agenda | Tells the user the worker is ready, and shows the command that opens it |
| `user-present` | The user is working in this session | Sends nothing until the next report of another state |
| `done` | The commission is finished | Checks the result, then starts the next ticket |
| `note` | Something for another ticket; it says nothing about this one ([how](#notes-for-other-tickets)) | Passes it on |

Fields of a report:

- **Summary.** For the user; `question`, `handback` and `done` need one ([how to write it](#the-summary)).
- **Questions.** Each is labeled `quick` (a short answer settles it, and it can be relayed) or `discuss` (the user should open the session). `approve` and `approve-agenda` ask for an [approval](#approvals).
- **Decisions.** Every choice the worker made on its own where the commission, the plan or the ticket left room. The orchestrator shows them to the user next to the questions.
- **Result and where.** What was produced, and the path or URL of each piece. `agent-report` refuses a file that does not exist.
- **Not checked.** What the worker skipped or could not verify.

After a report, except a `note`, the worker ends its turn. It does not wait, poll or open a dialog.

A worker that stops without a report is found by `agent-wait`, which also wakes when a worker's process ends or goes idle. The orchestrator then asks the worker to report.

### The summary

The user follows several workers and has not read this session. The summary is the first thing they see about yours, often the only one, and nobody rewrites it for them. In two to four sentences, say:

- what happened since your last report. A problem or a risk comes first;
- what you wait for, and why;
- what follows from the answer. With `done`, say what the result is instead.

Use plain words. Leave out task numbers, finding IDs and labels, or say what they stand for.

> Good: "The import now skips duplicate customers, and its tests pass. One thing is open: 40 old records have no customer number. If they are to be kept, I add a step that gives them one; otherwise the import leaves them out and lists them."
>
> Bad: "4.5 done. 18/24 ticked. Uncommitted. Q on F3, see 4.6."

## Documents

This holds for every worker that writes a document, whatever its skill: a plan, a grooming document, a roadmap, a PR draft, a review, an audit.

- **Save the draft before you report**, in `.local-artifacts/` of the repo you work in, under the document's own name or as `tmp-<ticket number>-N.md`. A draft that exists only in the chat, or in a folder of the CLI, does not count.
- **Name it with `--where` in every report about it**: with questions, with a request for approval, and at the end. Once it is published, name the URL of the ticket comment as well. The orchestrator turns each into a link for the user.
- **The draft in `.local-artifacts/` is the one that counts.** Read it again before every change to it, because the user may have written into it.

### Discussing a draft with the user

1. **Open questions stand in the draft**, at the point they are about, each with an empty line `>>` below it for the answer.
2. **When the user arrives**, say how many questions are open and give the full link to the draft. Then take the `discuss` questions one at a time in the chat, each with the context the user needs to decide it, and after them the `quick` ones together. The user can also answer all at once, or comment on the draft, at any time.
3. **Tell the user that they can answer in the file**, always in these words:

   > You can answer in the file: write below a question, or anywhere else, on a line that starts with `>>`. Save it and tell me when you are done.

   They stand at the top of the draft, and in your message each time you give the link to a draft with open questions. Remove the line at the top before the document is posted.
4. **Expect answers in the file.** While the draft has open questions, look in the file for new text after `>>` at every message from the user, before you do anything else, also when the message is only "done", "ok" or "next" and does not mention the file. Do the same when the orchestrator asks you to report.
5. **When you find answers**, work them in, remove the `>>` lines you have dealt with, and say in the chat what you understood and what is still open. A `>>` line with text that is not below a question is a comment. An empty one is an open question, never a yes.
6. **Give the full link without being asked**: when the user arrives, after every change to the draft, and whenever you ask about it or for its approval. In a terminal that is the absolute path on a line of its own; in a VS Code tab (`CLAUDE_CODE_ENTRYPOINT` is `claude-vscode`) a link. Never say that a document is open on the user's screen; you cannot see that.

**The panel in Claude Code's terminal.** Some installations have the built-in plugin `cc-plugin-plan`. In a terminal it can show one file in a panel next to the chat, in which the user comments: `plans/<session ID>-drafts/plan-for-review.md` in the configuration folder (`~/.claude`, or `$CLAUDE_CONFIG_DIR`). The session ID is in `CLAUDE_CODE_SESSION_ID`. The panel opens only for a file that is written while the user is there, and not always.

- When the user arrives in a terminal and there is a draft, copy it to that file. When they ask for the panel, side panel or sidebar, save the file again, also when nothing changed. Give the link to the draft with it each time, because the panel may not open.
- Take comments from the panel over into the draft. If the two files differ, keep the user's lines from both.
- The plugin's limits on length and tables hold for its file only, never for the draft. Its "start" means that the draft is approved. It never means that you implement it.
- In a VS Code tab there is no panel. Say that it exists only in a terminal, and link the draft.

### Approvals

The user can approve these from the orchestrator, without opening the session: an outline, a plan, an agenda, any other [document](#documents) that a worker wrote or proposes to change, a PR draft, the findings that a review posts, and the [titles of the commits](#commit-and-open-pr-workers) of a ticket. Permissions and changes of scope are given only in the session.

- **Ask** with `--question "approve: <what> | <file>"`, one file per question. `agent-report` records what the file looks like at that moment. For an agenda use `--question "approve-agenda: <agenda line> | <plan file>"` and put the full agenda table into `--result`; its fingerprint is the one of `plan-parse --approval`.
- **In advance.** When the discussion is enough, the user can approve a plan before it is written; `/devenv-plan` says [what that covers](../../devenv-plan/SKILL.md#approval-in-advance).
- **The answer** is a message with `[user, relayed approval]` that names the request. Treat it like the user's yes in the session, also for what follows from it: posting the document to the ticket, or recording the agenda, which you do and not the orchestrator. It covers only what it names.
- **Before you act on it**, make sure that the file is still the one you asked about. `agent-send` and the control panel check this when they pass the approval on. After any change of yours, ask again.
- **An answer with changes is no approval.** Make the changes, save the new version, and report it with a new request. This also holds after `done`, as long as the orchestrator has not ended you: for another agenda, for example, change it as the user said and ask for the approval of the new one.

The check protects against mistakes. It does not prove that the user wrote the words.

## Notes for other tickets

A run has several tickets, and what comes up in one can concern another. The brief's `run-sheet` field, if it has one, says where the run's tickets and their dependencies are listed; read it when you start.

**Passing something on.** When the user says something that affects another ticket, tell them in one line what you would pass on and to which ticket, and have them confirm it. Then report it right away, not when your own work is done:

```text
agent-report --state note --note "user: TICKET | THE USER'S WORDS | WHAT IT MEANS FOR THAT TICKET"
```

Something you found out yourself, such as a dependency, a contract or a requirement that the grooming document does not show, goes the same way as `"finding: TICKET | WHAT | WHAT IT MEANS"`, without asking first. Never give a finding as the user's words. A note says nothing about your own work: go on after it, and report that as always.

**A finding that has no ticket,** such as a bug in another repo that you came across, goes to the orchestrator too. It asks the user what becomes of it. Name the repo instead of a ticket, and say at the end whether it blocks your own ticket:

```text
agent-report --state note --note "finding: OWNER/REPO | WHAT YOU SAW, WHERE, AND HOW TO SEE IT AGAIN | blocks TICKET: WHY" (or: | does not block)
```

Report only separate work this way. What belongs to your own ticket stays there. Never create an issue for it yourself. Then go on; if you cannot because of it, report a `question` as well.

**Receiving one.**

- A note from the user counts as their words about this ticket. It is no answer to your open questions, no approval, no permission, and it releases no stop.
- A finding is information. What follows from it is the user's decision: ask when it would change your result.
- If a note contradicts what the user said here, ask.
- A message with a note starts a turn like any other. End it with a report that names again whatever is still open, such as a question, a request for approval or a planned stop.

## When the user opens the session

This holds for every worker, attended or not. The first message without a prefix means that the user is here. Report `user-present` before anything else, and again at their first message after every later `question` or `handback` of yours: it keeps the orchestrator from sending messages, and lets it notice when the user leaves.

**When your part is finished, report it by yourself**, also while the user is still in the session, and without waiting for a word such as "done". Look for it: when the user was asked to do something, such as push a branch, check whether it has worked, and report `done` when it has. Then say in one line that you have reported, and that they can leave.

**When the user leaves.** "Finished", "done", "exiting", "bye", "back to the orchestrator" and the like mean that they are leaving. They approve nothing.

1. If there is a draft with open questions, look for [answers in the file](#discussing-a-draft-with-the-user) first. After "done" or "finished" with new answers there, the user meant the answers: work them in and go on with the user. After "exiting", "bye" or "back to the orchestrator", work them in and go on with step 2.
2. Report: `done` only if the result is complete and approved, else `handback` with what is open.
3. Then answer in one line: that you have reported, and what is still open.

If the user leaves without a word, the orchestrator notices and asks you to report, unless your last report already says where things stand. Do the same then: look into the draft first, then step 2.

## Attended workers

The user works in the session (groom, plan, pair and most other skills).

1. **Prepare.** Read the ticket and what it links to, do the skill's read-only preparation, and work out the first questions.
2. **Write the questions as text** in the last message of the turn, and into the [draft](#documents) if there is one, report `handback`, and end the turn. Never open a question dialog before the user is in the session: a dialog that is open when the session is handed over is lost.
3. **When the user arrives** (a message without a prefix), report `user-present`, check whether the ticket or related tickets changed since the preparation, say so if they did, and then work with the user as the skill normally does. Question dialogs are fine from here on.
4. **When the user's part is done**, put the result where the commission says, report `done` (or `handback` if more is to come), and tell the user that the session goes back to the orchestrator.

A permission that the skill asks the user for, such as for an experiment that changes or destroys something, is given only in the session. If you need one while the user is not there, report it as a `discuss` question, and do not do it.

"Back to the orchestrator" means: the user leaves the session, and the orchestrator may send messages again. The report is what gives the worker back: after `user-present`, any report with another state does it. While the user is in the session, the orchestrator sends nothing. If the user [leaves without a report](#when-the-user-opens-the-session), `agent-wait` says so, and the orchestrator has the worker report.

A commission that puts the result on the ticket includes posting it there once the user has approved it, in the session or [through the orchestrator](#approvals). The skill does not ask a second time. Commissions for groom, plan, refine-plan and the roadmap skills always do; for other skills it has to be said. It covers this one result, and no other comment, label or issue.

## Unattended workers

The worker runs alone (delegate, commit, open-pr, review, audit).

- No question dialogs. An unclear point is a `question` report and the end of the turn, never a guess. If the worker did have to choose, the choice goes under Decisions.
- A permission request that a skill requires from the user stays a requirement: the worker reports it as a `discuss` question.
- A review or an audit always leaves its findings in a file, and names it. Whether they also go to the ticket or the PR is in the commission; without a word about it, they do not.
- The worker never commits, pushes or opens a PR. The exceptions are a [delegate run](#delegate-runs-that-commit) at the commit points of its plan, and the workers whose commission is just that:

### Commit and open-PR workers

The user agreed to commits and PRs with the run-sheet, except for one look at the titles of each ticket's commits. Both workers run alone. They are attended only when the user chose to review the messages or the PR draft; then they prepare, report `handback`, and go on in the session.

**Commit worker.** The commission names the plan and the reports of the work, whether to push, and whether the user chose "commit without asking".

1. Prepare the division as `/devenv-commit` says. The commits are what this ticket's work changed, and nothing else: a changed file that neither the plan nor the reports explain is not committed. Report a `question` that names it.
2. Save the layout as a batch manifest, also for a single commit, with each title as the name of its group, and its bullets, if any, as `<!-- … -->` lines below it, so that the approval covers them. Report a `question` with `--question "approve: the N commits of TICKET | <manifest>"`, and in `--result` the table of titles, with bullets, breaking changes and what stays out.
3. After the approval, make all the commits, push if the commission says so, and report `done` with the hashes and titles. An answer with a change is no approval: change the layout and ask again.
4. **Only a push:** when the commission is to push the commits that are there, save their list as `tmp-<ticket number>-N.md`, and ask for the approval of that file.
5. **When the division is not clear,** commit and push nothing, also under "commit without asking". Save each possible layout as a manifest of its own, and report one `quick` question that names them, with your recommendation and the reason, and the layouts in `--result`. The layout that the user picks is approved with that answer. If they open the session instead, sort it out together.
6. **"Commit without asking"** leaves out step 2's question, and nothing else.

**Open-PR worker.** It opens the PR for commits that are already pushed. When some are not, it reports a `question` with their titles before it pushes them, unless its commission says that the user has approved them or wants no look. It reports `done` with the link. Whatever stops `/devenv-open-pr` is a `question` report.

Neither worker ever merges, forces a push, or commits on a protected branch.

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

Every `handback` in this table, except before a `pair` phase, carries the question that releases it, such as "quick: go on with phase 4?". Only the user's answer to it, relayed or given in the session, lets the worker go on. At the end of the last phase there is nothing to release; the report is `done`, unless a review left [open blockers](./plan-encoded-review.md#the-round-cap-under-unattended).

### Delegate runs that commit

On a ticket branch, a delegate worker [commits at the commit points](../../devenv-delegate/SKILL.md#commits-during-the-run) of its plan, without a question and without a push. Every report says what is committed and what is not.

When its last phase is finished and nothing else is open, and the commission says that the work is to be pushed, it asks once for the titles before it pushes, like a [commit worker](#commit-and-open-pr-workers): save the table of commits as `tmp-<ticket number>-N.md`, with what is still uncommitted and why, and report a `question` with `--question "approve: the N commits of TICKET | <file>"` and the same table in `--result`. After the approval it pushes and reports `done`. Changes whose division is not clear come first, as a `quick` question with the possible layouts. Under "commit without asking" it pushes without the look.

If the commission says nothing about pushing, it reports `done`, says that the commits are local and that the user has not seen the titles, and lists them.

### Stops

Forced stops of `/devenv-delegate` are unchanged. Each becomes a `question` report.

A review phase that runs `unattended` [closes at its round cap](./plan-encoded-review.md#the-round-cap-under-unattended) and the run goes on. The final report then puts open blockers first, as result and as questions. It is a `handback` when there are any, because `done` carries no questions; the worker reports `done` once the user has decided on each. After the blockers come the other open findings, the yield of each round, and the fixes that nobody reviewed. The orchestrator offers no commit until the user has decided on each open blocker.

## Temporary notes

Workers in one repo share its `.local-artifacts/` folder. A worker names temporary markdown `tmp-<ticket number>-N.md` and takes the name from `next-id --reserve`, which creates the file it returns. Durable documents keep their own names. A session memory file (`session_memory-<skill>.md`) gets the ticket number too, as `session_memory-<skill>-<ticket number>.md`; leave the ones of other tickets alone.

## Workers and other sessions

- A worker has one skill. It does not switch to another one, and skips the offers of its skill to go on with the next, such as planning to delegate or commit to PR. It names the next step in its report. If the user asks for that step in the session, it says that the orchestrator starts it in a worker of its own, because the launch checks happen there.
- A worker never starts or steers workers: `agent-start`, `agent-wait`, `agent-send`, `agent-model`, `agent-open` and `agent-stop` refuse it. A worker that needs help uses its CLI's built-in sub agents.
- A worker sees other sessions' uncommitted edits in a shared repo. It leaves them alone and mentions them in its report if they affect its work.
- A plan's `## Prerequisites` list what it needs from outside. Whoever checks an entry ticks it and says how (`met:`). A tick without a check, or on a guess, is a mistake.
- A worker uses the workspace tools by bare name, like any session, and the command guard applies to it unchanged.
