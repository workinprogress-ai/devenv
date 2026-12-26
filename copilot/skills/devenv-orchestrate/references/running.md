# Running

The loop of a run, from the first start to the last report. The tools' complete options are in `<tool> --help`; the rules for workers are in the [worker contract](../../common/references/worker-contract.md).

## Start

For each row that is cleared, in wave order, up to the limit:

```bash
agent-start --run RUN --ticket TICKET --skill devenv-SKILL --repo DIR \
    --orchestrator "NAME OF THIS SESSION" --commission "WHAT, AND WHERE THE RESULT GOES"
```

- Give no `--worker`: the tool names the worker after its skill, repo and ticket, and prints the name.
- Add `--run-sheet` with the URL of the run-sheet's comment, or its file, and `--note WORKER:REPORT[:N]` for each undelivered [note](#pass-on-notes) for this ticket.
- Add `--plan FILE` for `devenv-delegate`, `--level` with the level of the row, and `--cli`, `--kind` and `--changes` only where the run-sheet has a value that is not the default. `--model` and `--effort` are for a row to which the user gave a model or effort of its own.
- **The commission** is what the worker knows about the user's wish. Name the result, the place for it, and what the user said about this ticket. For groom, plan, refine-plan and the roadmap skills it says that the approved result is posted to the ticket. For any other skill it says so only when the run-sheet does; without it, the result stays in its file. For a code plan, name the run's planning standard where the run-sheet differs from the usual one, for the run or for this ticket; plan workers know the usual one. If the run-sheet has a standard **Agenda**, name it too.
- **Refused (exit 3, `refused:`).** Tell the user the reason in one line and leave the row waiting. Typical cases clear themselves: the repo is occupied, the limit is reached.
- **Held back (exit 3, `warning:`).** Show each warning and ask. Only on a yes repeat the call with the printed `--confirm-warnings TOKEN`. A token counts only for the start that printed it. If several starts have the same warning, one question can cover them when it names all of them; each start still gets its own token.
- **Failed (exit 1).** Show the message. An untrusted folder needs the user once: the message names the `agent-trust` command they run in a terminal. If the tool says that the worker stays on record, end it with `agent-stop` before the next try.

**Before an unattended start,** settle the open [prerequisites](#prerequisites), and read the plan once for what else would stop the run: open `[QUESTION]`s, `decision:` and `owner: User` tasks, `guard:` marks. Ask the user about them now, and have the answers written into the plan by the user or a plan worker, not by you. Without an approved agenda, a delegate worker cannot start, also when the user chose to decide on it later: offer a plan worker with the commission "Only have the user approve the agenda of PLAN; write no new plan." It also fetches the plan from the ticket when there is no local copy.

**Before each start,** bring the repo to the [right branch](#branches). Name uncommitted work of the same ticket in the commission, so that the worker does not stop to ask about it. A commit worker always gets the warning about uncommitted files, because they are its work; [below](#commit-and-open-the-pr) it says when you can confirm it. The workers that follow each other on one ticket get it too, as in a [pair phase](#a-pair-phase-inside-a-delegate-run). A warning about another *active session* is expected next to a running worker of this run, and after one that was ended at a planned stop. In every case look at the session file it names, and tell the user whose it is.

## Prerequisites

A plan lists under `## Prerequisites` what it needs from outside: another ticket, a release, access, a secret, a running service. Between planning and execution, show the open ones of all plans together, so that the user can settle them in one go.

1. **Collect them** once the plans of a wave are done, and before you offer their execution: `plan-parse PLAN --structure` for each, entries with `open: true`.
2. **Check** the ones that can be checked read-only, the way the entry says, and tick what is met: `- [x] … — met: <how you checked it, and when>`. The checkbox and its `met:` are all you ever change in a plan. Never run a check that changes something, or that needs access the user has not given you.
3. **Show the rest in one table,** and ask about it as one question:

   | Needed | By | How to check | Who can settle it |
   | --- | --- | --- | --- |
   | acme/lib#12 released | acme/api#15, phase 2 | `release-list acme/lib` | acme/lib#12 is not planned yet |
   | Secret STRIPE_TEST_KEY | acme/web#9, phase 3 | ask | You |

   When two plans need the same, it is one row. Tick on the user's word, with `met: the user said so on <date>`. Ask for the name of a secret at most, never for its value.
4. **When an entry is another ticket,** it is a dependency that the waves do not show yet. Propose the changed waves, with that ticket added if it is not in the run, and wait for the user's yes before you change the run-sheet.
5. **Start** the tickets that have nothing open; they do not wait for the others. For the rest, `agent-start` prints a warning per open entry. Confirm it only when the user wants the start without it, and quote their words in the commission; the worker otherwise stops for the same entry.

A plan without the section needs nothing from outside, as far as its planner could see. What shows up only in the code still comes as a question from the worker.

## Branches

`repo-branch` keeps the clones of a run current. It fetches first, and refuses whenever work could be lost.

| When | Do |
| --- | --- |
| Before a worker that only reads code, such as groom or plan | `repo-branch update REPO` when the repo is on its default branch; otherwise the plan is made for old code. On another branch, or when it is refused, say what the repo is on and ask whether to go on with that |
| Before the first code worker of a ticket | `repo-branch start REPO --name NAME` with the name from the run-sheet, or `repo-branch switch REPO NAME` when the branch exists. For the next ticket in the same repo only after the one before it is [released](#pr-and-release) |
| Before a later worker of the same ticket | Nothing, when the repo is still on the ticket's branch. If it is not, `switch`; when the ticket has no branch any more, the first two rows apply again |
| After the merge | `repo-branch finish REPO --branch BRANCH`. Once all its work has landed, it deletes the local branch, and goes back to the default branch if that branch was checked out |

- **Nothing reports a merge.** Look with `pr-get` before a ticket starts, when the user says that something is merged, when a run is resumed or taken over, and at the end. A repo whose PR is still open stays on its branch.
- **When `repo-branch` refuses,** show its reason, and let the user decide what happens to the files or commits in the way. Do not solve it yourself. Start the tickets whose repos are ready; they do not wait for the others.
- **Work on an open PR,** such as address-pr-comments, happens on the PR's own branch: `headRefName` from `pr-get`, entered with `repo-branch switch`. Put that name on the run-sheet, and never start a new branch for it.
- **Only the branches on the run-sheet.** Any other branch needs the user's word first.
- A repo that the user works in themselves, or that a ticket outside the run holds, is left as it is.

## Wait

Run `agent-wait --run RUN` as a tracked background command, so that you are notified when it exits: in Claude Code with the shell tool's background mode, in Copilot with an async terminal. Then end your turn. Never poll, and never run it in the foreground while the user might want to talk to you.

It prints JSON when something happened. Afterwards:

1. Show or act on every event.
2. Start the next wait, with `--handled WORKER:N` for each report you have dealt with and `--handled WORKER` for a silent worker. **Dealt with means shown to the user, not answered by them**; otherwise the wait returns the same question again at once. Keep the open questions in your own list until they are answered.

After the first start, tell the user once about `agent-control-panel --run RUN`, for a terminal of their own: it shows the run live, with what each worker last reported, opens a worker there or in VS Code, and takes answers and approvals. You never run it yourself, and you go on reporting every waiting worker here as it happens.

Keep exactly one wait per run, from the first start until every worker has ended: also while all of them wait for the user, after a tool failed, and after you gave the user a command to open a worker. The user can open any worker on their own, and only a running wait brings you its reports. A wait that ends with `"pending": 0` means that no worker is left; do what is still owed, such as rows that were refused before. If the user talks to you while a wait runs, just answer; it goes on.

| Event | Do |
| --- | --- |
| `report`, `question` | Show it as a question for the user, with the event's `open` command |
| `report`, `handback` | The worker is ready for the user: show its questions and the event's `open` command. From a delegate run it is a planned stop: show what it says about the phase and its question. Only the user's words release it, as a relayed answer |
| `report`, `user-present`, or `user-active` | The user goes on with that worker in its session. Stop asking for its open questions, mark the row as with the user, say so in one line, also when both come, and send the worker nothing. It does not mean that the questions are answered: the next report says what is still open. Pass it as handled |
| `report`, `note` | [Pass the notes on](#pass-on-notes). The worker goes on by itself |
| `report`, `done` | [Check the result](#check-a-result), then start the next row |
| `no-report` | Ask the worker once: `agent-send --message "Your turn ended without a report. Report where you are with agent-report."` If it stays silent, tell the user |
| `blocked` | A dialog is open that nobody sees. Tell the user and show the event's `open` command, with which they can answer it; or offer to have the worker write the question as text, with `--take-back` if the user had the worker |
| `stalled` | Tell the user how long the log has been quiet. A long test run can look like this. Stop it only on their word; that needs `agent-stop --force`, which cuts off what it is doing |
| `user-left` | If the event says that the last report still stands, the worker owes nothing: only do what was [refused before](#when-the-user-has-the-worker-open). Otherwise the user left without a report. Do not ask them; `agent-send --take-back --message "The user has left this session. Look for answers in your draft, then report where things stand."` Only if the event says that the CLI no longer lists the session, tell the user and ask what happened to it |
| `answered` | The user answered or approved in the control panel, and the worker has it. Close the question in your list, update the run-sheet, and say so in one line. Do not send it again. Use the words where they matter for another ticket. If the report it belongs to comes with it, do not ask its questions |
| `open-quiet` | The user has had the session open for ten minutes and nothing happens in it. Tell them in one line that it is still open and what it waits for. Do not take it back, and send it nothing |

A worker that ran out of quota ends silently or with an error in its log. Tell the user and leave it; restarting costs more quota.

## Show what needs the user

Collect what is open and show it in this order:

1. **Finished work that is not committed.** It keeps its repo occupied. First the titles of commits that wait for approval, then what [holds a commit back](#commit-and-open-the-pr), such as an open blocker of a review: the user has it fixed, or accepts it. Where the run-sheet covers no commits, offer them.
2. **Questions and workers that wait,** first the ones whose answer lets most other tickets start.
3. **Workers the user holds.** One line each; the wait tells you when they report.

For each worker: its name, the command that opens it (`open` in the event and in `agent-list --json`), the `summary` of its report, its questions with `quick` or `discuss`, and next to them the **decisions it made on its own** and what it did not check. Decisions come from the report as written; do not leave one out because it looks harmless. What you found by checking the work yourself, such as "the change matches the plan", you add as your own words. Use structured questions for quick ones, a few at a time.

**Documents.** Show every document that a report names under `where`, each time, as a link that opens from this chat: a file in the form this session uses for files, a comment by its URL. If it is a draft and the report has open questions, add: "You can answer in the file: write below a question, or anywhere else, on a line that starts with `>>`. Save it and tell me when you are done." When the user says here that they are done, ask the worker with `--message` to look into the draft and report. When you offer the command that opens such a worker, say that commenting on the draft next to the chat can only work in a terminal, not in VS Code.

## Relay an answer

```bash
agent-send --run RUN --worker ID --relay "THE USER'S WORDS"
```

- Relay the user's words unchanged. If they are unclear for the worker, ask the user, or add your own `--message` with the context; never rewrite the answer.
- Several answers for one worker go in one call, each naming its question.
- **Not relayed:** a permission and a change of scope. For those, show the command that opens the worker. Do the same for a `discuss` question; if the user answers it here as final, relay it.

## Relay an approval

A question of the kind `approve` or `approve-agenda` asks the user to approve a document: an outline, a plan, an agenda, a grooming document, a roadmap, a blueprint, a list of changes or a PR draft. A commit worker asks this way for the titles of its commits, and a review worker for the findings it posts on a PR.

1. **Show it first**: what is to be approved, the link to the file, the decisions the worker made on its own, and for an agenda or for commits the full table from the report. Then ask, as a structured question.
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
| Names a repo instead of a ticket | It is a [finding without a ticket](#findings-without-a-ticket) |
| Is for a ticket outside the run | Offer a comment on that ticket |
| Changes the scope, design or dependencies of its ticket | Propose a groom worker, and hold the ticket until that is done |
| Is for a ticket with a finished plan, or with code work that has started | Ask the user what should happen |
| Is for a ticket with an active worker | `agent-send --run RUN --worker ID --note WORKER:REPORT[:N]`, with your next message or as soon as it takes one |
| Is for a ticket that has not started | Keep it on the run-sheet; its worker gets it with `agent-start --note` |

- A finding is never the user's word. Show it to them; what follows from it is their decision.
- What the user tells you directly about a ticket is routed the same way, with `--relay` and a `--message` that says it answers no question. For a new worker, quote it in the commission. If it is meant for several tickets, say which ones you read it as, and ask when that is unclear.
- A message to a worker with an open question starts a new turn; the worker then reports the question again.
- **Only one groom worker at a time works on a shared grooming document.** Let the others wait, even if their tickets are in the same wave.

## Findings without a ticket

A worker reports separate work that no ticket covers as a finding for a repo. Enter it in the run-sheet's list of findings at once, so that it is not lost.

1. **Look for it first:** `issue-search` in that repo. If an issue covers it, offer a comment there instead of a new one. The same finding from two workers is one entry that names both.
2. **When to ask:** at once if it blocks a ticket of the run. Collect the others, and show them at the end of a wave, at the end of the run, or when the user asks.
3. **Ask with a numbered table:** title, repo, type, the worker that found it, and what it blocks. The user answers by number, such as "create 1 and 3, drop 2", and can change a title or a type.
4. **After the yes** create the issues with `issue-create`, in the repo where the work is, and with `--parent` under the same epic when it belongs to it. The text says what was seen, how to see it again, what is not verified, and names the ticket where it was found. Never create one without that yes.
5. **Then ask where each goes:** into this run, or into the backlog. If it blocks a ticket of the run, recommend the run, and show the changed order. A yes adds the row and the dependency to the run-sheet, like any [added ticket](./run-sheet.md#change-a-run). If the finding is unclear or large, its first row is a groom worker.

## Offer a worker for what is left over

Something can come up that is work for a skill you can start: a grooming document that no longer matches the plans, or a new ticket. Offer a worker for it; do not tell the user to run the skill.

- **When:** as soon as it comes up. Collect findings about one document for a single groom worker. Offer it at the latest when the last planning worker of the wave is done.
- **The offer** is one question: the skill, the ticket, and the points the worker gets. A yes adds the row to the run-sheet and starts the worker. Never start one unasked: it is another kind of work than the commission.
- **The commission** lists each point with its source: the ticket, the worker, and the link to the plan or report, so that the user does not have to explain it again.
- **Hold back** tickets that depend on such a point: offer them neither for planning nor for execution until the grooming document is updated.
- **A no** is entered on the run-sheet as `declined`.

## Change a worker's model

Only at the user's request:

```bash
agent-model --run RUN --worker ID --worker ID2 --model MODEL [--effort LEVEL]
```

This is for a worker that runs. `agent-config set` changes what a level means, for workers that start later; do that when the user says that the change is meant for all from now on.

Tell them which workers change at once and which only with their next message; the tool says it per worker. Put the new model and effort in the run-sheet. If it refuses a worker because the user has it open, they change the model there themselves. The command that opens a worker can be a new one afterwards, so show the current one from then on.

## Open a worker for the user

**In a terminal** the user runs the `open` command that you have shown with the worker (`agent-open --run RUN --worker ID --terminal`), uses `agent-control-panel --run RUN`, or runs `agent-next --run RUN` for the one that has waited longest. They leave it with Ctrl+Z. Nothing has to be stopped or handed over, and you have nothing to do for it. While they have the worker open, it is listed as `with-user` and `agent-send` refuses it.

**In VS Code** a session can only be opened after its worker process has ended: `agent-open --run RUN --worker ID --vscode` stops it and opens the session in a tab of the window on the worker's repo, or of a new window. That can take a minute or two, so give the call at least three minutes. Tell the user what it prints. When VS Code asks them something, they answer it there; do not run the command again for that. When the session could not be opened in a tab, pass on the printed steps in full. Users who want to pick for themselves press `v` in `agent-control-panel`. From then on send nothing until the wait returns something about that worker, or the user says they are done.

A worker that the user opened from inside the CLI's own list of agents does not show as `with-user`. If they say that they are in it, send nothing.

If it refuses because a question dialog is open, have the worker write the question as text with `agent-send --message`, or let the user answer in a terminal as the tool describes.

### When the user has the worker open

`agent-stop` and `agent-send` refuse a worker that the user has open. Tell the user in one line what you want to do and how they leave the session there; the refusal says it: close the tab in VS Code, or Ctrl+Z in a terminal. Then wait. When the wait returns `user-left` or a report for that worker, try again by yourself; the user does not have to ask a second time.

## Check a result

A report is a claim. Before a row counts as done, look at the result itself:

| Work | Look for |
| --- | --- |
| Groom, roadmap | The artifact on the ticket (`issue-artifact-list`), with nothing pending. New tickets: propose them for the run-sheet |
| Plan | The plan on the ticket, no open questions, `plan-parse --lint` clean. An approved agenda, if delegate comes next, and its open [prerequisites](#prerequisites) |
| Delegate | The plan's tasks ticked, the commits on the ticket's branch or changed files in the repo, and tests named in the report. What the report says is uncommitted, and why. What it says under "not checked" goes to the user, and so do findings that a review left open |
| Pair | As for delegate, for the phases it was started for |
| Commit | The commits in `git log`, with the titles that the user approved, and nothing unpushed when it was to push. Files left over: name them |
| Open-pr | The PR, with `pr-get` |
| Review, audit, hunt, research | The file with the findings, and the comment on the ticket or PR when the commission asked for one. Then [show the findings](#findings-as-a-result) |
| Address-pr-comments | The threads, with `pr-threads-get`, and the changed files. The changes are committed and pushed like any other code work. The PR exists, so no open-pr worker follows; release the ticket after the push |
| Blueprint, specifications, document | The files in the repo, uncommitted. They are committed like any other code work |
| Anything else | What the commission names as the result, at the place it names |

If something is missing, say so to the worker with `--message` and wait for its next report. If it is still missing then, tell the user.

**A hunt or research worker that changed nothing** in the repo, which `git status` shows, still counts as a code worker and would keep the repo and a place in the limit. When the ticket's branch has no commits either, which `repo-branch status` shows, end it with `agent-stop --run RUN --ticket TICKET --release`, also when a later row of the ticket changes code. Then run `repo-branch finish REPO --branch BRANCH`, which deletes the empty branch, so that the later worker starts from current code. If it left changes, ask the user what becomes of them first.

Then end the worker with `agent-stop`, update the run-sheet, and start the next row that is cleared. If `agent-stop` says that the worker is in the middle of a turn, try again after its next report. If it says that the user has the worker open, do not use `--force`; see [above](#when-the-user-has-the-worker-open). If it says that the worker was given to the user, who does not have it open now, ask whether they are done with it; on a yes, use `--force`.

## Findings as a result

A review, an audit, a hunt or a research worker ends with findings, and somebody has to act on them. When its result is checked:

1. Show the report's summary, the number of findings per severity, the worst ones by title, what was not checked, and the link to the file. Do not copy the whole list into the chat.
2. Ask what becomes of them, as one question with your recommendation: tickets for the ones that the user picks, another worker for the same ticket (such as pair or delegate for the fixes of a review, or a plan), or nothing. The commission does not cover this; it is a new row and needs the user's yes.
3. Create tickets as for [findings without a ticket](#findings-without-a-ticket), from step 1 on: look for an existing one, show the numbered table, and create only what the user picks. The findings stay in their file; do not enter each in the run-sheet.

A Blocker in a review of a ticket's own work holds back its [commit](#commit-and-open-the-pr) until the user has decided on it.

## A pair phase inside a delegate run

A delegate worker stops before a phase with the mode `pair` and hands back. Then:

1. End it with `agent-stop`, without `--release`: the ticket keeps the repo.
2. Offer a pair worker for the same ticket, with a commission that names the plan and that one phase.
3. When it is done and checked, end it. If phases are still open, start a new delegate worker with the same plan; it goes on with the first open phase, under the same approval. If none is, go on with the commit. The work of a pair phase is committed like any other, after the user has said in the session that the phase is done.

## Commit at a planned stop

When the user wants to commit before they release a stop, such as a `gate`:

1. If the run commits at the commit points, look first at what is uncommitted: there may be nothing to do. Otherwise end the delegate worker with `agent-stop`, without `--release`, and start the commit worker.
2. Ask the user the question the stop left open, such as "go on with phase 3?". A commit is not an answer to it.
3. Start a new delegate worker only after that answer, and quote it word for word in the commission.

The same holds whenever a worker that waits at a planned stop is replaced. A new worker is never a way past a stop.

## Commit and open the PR

The yes to a run-sheet whose commission includes commits and PRs covers this part, so do not ask for it again. If the commission does not include them, offer both workers as one question.

**A delegate worker usually commits itself.** On its ticket branch it [commits at the commit points](../../common/references/worker-contract.md#delegate-runs-that-commit) of its plan. When the run-sheet includes commits and PRs, say "push afterwards" in its commission, and quote the user when they chose to commit without asking, or not to commit during the run. Before it pushes, it asks once for the titles; [relay the answer](#relay-an-approval). When it reports `done` and everything is committed and pushed, it needs no commit worker: go on with the open-pr worker.

**When the result of a code ticket is checked** and it has changes that are not committed, start a commit worker for the same ticket. Its commission names the plan and the reports of the work, says "push afterwards", and quotes the user when they chose to commit without asking. It asks once for the titles; [relay the answer](#relay-an-approval). When several tickets ask for this, show all of them; in the control panel the user can approve them one after the other.

**The warning about uncommitted files** you confirm yourself for this worker, when it is the only warning, and `git status` shows only files of this ticket's work, as you saw them when you checked the result. In every other case show it and ask.

**When everything is committed, but not pushed,** as after a delegate run whose commission did not say "push afterwards", start a commit worker with "push the commits that are there". It asks once for the titles, like any commit worker.

**When the commits are pushed,** start the open-pr worker the same way. For work on an open PR there is none to open: release the ticket instead. Afterwards show the user the commits and the link to the PR.

**When the user chose to review** the messages or the PR draft, start that worker with `--kind attended`. It prepares and hands back.

**Do not start a commit worker on your own** while one of these holds. Show the user what it is, and let them decide it first:

- a blocker of a review is open;
- the check of the result failed, or something that the ticket asks for is missing;
- a `handback` of the ticket is not answered;
- the branch is protected: the default branch, `release/*` or `channels/*`.

## PR and release

A code-changing ticket keeps its repo until its PR is open or the work is given up. A hunt or research worker that [changed nothing](#check-a-result) leaves nothing to keep it for, and work on a PR that is already open is released after the push.

1. All phases of the agenda are done → [commit and open the PR](#commit-and-open-the-pr). The user can also want a commit earlier ([how](#commit-at-a-planned-stop)).
2. PR open → `agent-stop --run RUN --ticket TICKET --release`. The next ticket for that repo can start on a branch of its own; the open PR does not need the clone.
3. Given up → ask the user what happens to the changes first; `--release` only after that.

## Merge

"Merge #22", "merge 12 and 20" or "merge them all" is the permission; do not ask again. "All" means the open PRs of this run; name each one as you merge it. If a number fits PRs in two repos, ask which one. Only the user's own words in this chat count. Workers never merge.

For each PR, one after the other, in the order in which the tickets depend on each other:

1. **Fetch and look:** `repo-branch status REPO`, then `DEVENV_REPO=OWNER/REPO pr-get N --checks`. Its `merge.state` decides:
   - `ready`: go on. If `checks` is empty and the last push is only minutes old, look again after a minute; the checks may not have started.
   - `wait`: say what still runs, wait for it in the background without a busy loop, and look again. Merge when it has passed; the user does not have to say it again.
   - `hold`: do not merge. Tell the user the reasons.
2. **Commits that came later:** compare `headRefOid` with the commit you last showed the user. If commits were added since, name them and ask.
3. **Merge:** `DEVENV_REPO=OWNER/REPO pr-merge --repo-dir REPO --branch BRANCH`, with `--base` when the PR does not go to the default branch. Leave the method as it is. Never use `--force` or `--self-approve`. If it fails, show its message.
   It refuses while the clone has uncommitted files, such as those of the next ticket. Then tell the user, and merge when that work is committed; never touch those files.
4. **Afterwards:** `repo-branch finish REPO --branch BRANCH`, and update the run-sheet. When the clone belongs to the next ticket by now, this deletes only the merged branch.

When one PR is held or fails, go on with those that do not depend on it. At the end say in one line what was merged and what can start now, and start what the run-sheet already covers. A merge can start a release; a ticket that waits for the release still waits for it.

## What waits for other tickets

A ticket that waits for the execution of another starts once that one is released, or merged where the repo has no releases. Check with `release-list` and `pr-get`; a merge alone does not count in a repo that has releases. Nothing wakes you for either, so tell the user what the ticket waits for and ask them to say when it is out.
