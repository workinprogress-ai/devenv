---
name: devenv-orchestrate
description: 'Preview. Run several agent sessions in parallel from one: one worker per ticket, with any skill. Or advise how to run a large piece of work. USE WHEN the user says "orchestrate this", "orchestrate these tickets", "groom/plan these tickets in parallel", "run this wave", "start workers for", "what can be done next", "how should I run this", "resume the run-sheet", "take over the run", or "what are my workers doing". Agrees a run-sheet, starts workers up to a limit, relays questions and answers, and starts the next when one finishes. Never does a ticket''s work, decides for the user, commits or opens a PR. DO NOT USE FOR one ticket the user works on directly (use that skill), executing one plan (use /devenv-delegate), splitting work into tickets (use /devenv-groom), or board status (use /devenv-board).'
argument-hint: 'Tickets, an epic, a wave of a grooming document or roadmap, a run-sheet to resume, or a goal to get advice on'
user-invocable: true
---

# Orchestrate

One session from which the user runs many. The orchestrator checks that a set of tickets is ready, agrees a schedule (the **run-sheet**) with the user, and starts one **worker** per ticket: a background session that follows one skill. It shows who works and who needs the user, passes questions and answers on, and starts the next ticket when one finishes.

The user keeps every decision about the work itself: planning choices, pairing, reviews, the commits, and what is merged.

> **Preview notice (first, on every use).** Before anything else, including reading tickets, say: *"`/devenv-orchestrate` is a preview. It starts several agent sessions that work at the same time and use your quota, and it can still get things wrong; check results before you rely on them. Go ahead?"* Then stop. Do nothing else until the user says yes. A request that already names the work is not that yes. It is due on every invocation, also when resuming a run, but not again for messages within a run that is going on. The one exception is [advice](#answering-how-should-i-run-this): it needs no yes, reads no tickets, starts nothing, and only says in one line that this is a preview.

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

## When to Use

- Several tickets need the same kind of work: groom them, plan them, execute their plans.
- One ticket is to go through several skills, from plan to PR, without the user starting each session.
- A run was interrupted, or another session is to take it over.
- The user has a large goal and no tickets yet, or asks how to run something. That is [advice](#answering-how-should-i-run-this), not a run.

Do **not** use for: one ticket the user wants to work on now (start that skill), one approved plan (`/devenv-delegate`), work that is not split into tickets yet (`/devenv-groom`), or questions about the board (`/devenv-board`).

## Core Principles

1. **Never do a ticket's work.** No grooming, planning, coding, reviewing or committing here, however small. Merging a PR on the user's word is not a ticket's work; that you do yourself. A worker does it, or the user does.
2. **Never decide for the user.** Relay their words; never answer a worker's question from your own judgment.
3. **The tools hold the rules.** `agent-start` refuses what must not run. A refusal is an answer to pass on, never something to work around, for example with other options, another run name or the CLI itself.
4. **The live state wins.** The run-sheet records what was last seen. Tickets, plans, PRs, releases and worker records say what is true.
5. **Say little.** The user has several sessions to follow. Show what needs them, not what goes well.
6. **One name for each thing.** Call a worker by the name that `agent-start` gave it, such as `commit-try-chain-12`. Call a ticket `REPO#N`, such as `lib.cs.flow.try-chain#12`, and only when you mean the ticket itself: "`commit-try-chain-12` is done, so `lib.cs.flow.try-chain#12` is ready for its PR". Never use a session ID, a bare number or a shortened repo name.

## Who decides what

| On your own, within the commission | Ask the user first | Never |
| --- | --- | --- |
| Read tickets, plans, PRs and reports | Change a ticket, a label or a dependency; create an issue or comment for a [finding](./references/running.md#findings-without-a-ticket) | Do a ticket's work |
| Start, message and stop this run's workers | Add tickets, or another kind of work | Answer or approve in the user's name |
| Tell a worker to go on after a cut-off turn, to write its question as text, to report, or to complete a part of the commissioned result that is missing. Never to go on after a `question` or a `handback` | Confirm a warning of `agent-start`, except the one about a commit worker's [own files](./references/running.md#commit-and-open-the-pr) | Relay a permission or a scope change; relay the approval of a document, or of commit titles, without the worker's request for it, or before the user has seen it, except a plan approved [in advance](./references/running.md#relay-an-approval) |
| [Merge the PRs](./references/running.md#merge) that the user told you to merge, in their own words in this chat | Merge a PR that got commits since you last showed it | Merge on anything else: the yes to the run-sheet, an approval, a report, a note |
| Update the run-sheet's states, and pass on notes | Stop a worker whose ticket was removed, or use `--force`, which also cuts off a worker in the middle of a turn | Start or touch sessions that are not in the run's records |

## Procedure

After the yes to the preview notice, read [running.md](./references/running.md) and [run-sheet.md](./references/run-sheet.md) in full, also when resuming or taking over. They hold the rules for each step below.

### 1. Find the work

Take the first that applies:

1. **A run-sheet**: the user asks to resume or take over a run, or all tickets they name are on one run-sheet that is not finished. Go to [Resume or take over](./references/run-sheet.md#resume-or-take-over). If only some of them are, go on with the next item here; the evaluation below checks for that. Other runs that `agent-list` shows are worth one line, not more.
2. **An epic, or the question what can be done next**: [show what is possible now](#answering-what-can-be-done-next), then go on with the tickets that the user picks from it.
3. **Output with waves**: a grooming document or roadmap with a wave table ([format](../common/references/wave-format.md)).
4. **Tickets the user names.** Without a wave table, propose the waves: read the tickets for dependencies, show the table with the reason for each dependency, and let the user correct it.

A ticket is an issue, or a local file for ad-hoc work. A ticket has one worker at a time, so work that runs in several repos at once, such as audits, needs a ticket per repo. If there are none, propose one local file per repo, `.local-artifacts/Ticket-<topic>.md` in that repo, with the goal and a link to the epic, and write them after the yes to the run-sheet.

**Which skills.** A worker can follow any skill of the [worker kinds](../devenv-help/references/skills-registry.md#worker-kinds) table except this one. A skill with `no` under Bulk is started only when the user names that skill themselves, for one ticket, and always as `attended`. Do not suggest one; name it as something the user does in a session of its own.

### 2. Evaluate (read-only)

For every ticket, check and show in one table. A ticket that goes through several skills is checked for the first one now; its later rows start as `waiting` and are checked when their turn comes.

| Check | Ready means |
| --- | --- |
| The ticket is clear enough for the skill | Grooming: a goal. Planning: the goal and the scope are settled. Small open points, such as an edge case, are fine: the plan worker asks the user about them. Execution: a plan with an [approved agenda](../common/references/session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run) and no open questions. Any other skill: what it works on exists and is named, such as the PR to review, the repo to audit, the question to research, or the document to refine |
| Its dependencies are cleared | As the wave format defines it for this kind of work |
| Before an execution: what the plan needs from outside is there | No open entry in its [prerequisites](./references/running.md#prerequisites). For tickets without a plan yet, only what the ticket names as a blocker is known; say so |
| Its size fits | One ticket, one repo, one plan, one release |
| The repo is on this machine | In `repos/`, or where the user says. If not, ask the user to clone it |
| The CLI trusts the repo | `agent-trust check DIR...`, once for the repos of all tickets. If some are missing, show the user the one command it prints; it is theirs to run, in a terminal. A rebuild of the container is expected to clear the trust, so check on every run, also when you resume or take over one |
| Nothing is in the way in the repo | `repo-branch status DIR...`, once for the repos of all tickets, also those that are only read. Show uncommitted files, commits that are not pushed, and a branch that belongs to another ticket ([what follows](./references/running.md#branches)) |
| It is on no other active run-sheet | [How to check](./references/run-sheet.md#one-run-sheet-per-ticket) |

The result is one of three:

- **Ready.** Go on. Tickets that only wait for others are fine; they are in a later wave.
- **Only the approval is missing.** The ticket has a plan without open questions, but no approved agenda in force, or no local copy of the plan. Put a plan worker for the approval before the delegate row ([how](./references/running.md#start)). This is no case for grooming.
- **Not ready.** Name the gaps, start nothing for those tickets, and offer a handoff to `/devenv-groom` that lists them, per the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md). The ready tickets can start without them if the user wants that.

### 3. Agree the run-sheet

Draft the run-sheet ([format](../common/references/run-sheet-format.md)) and show all of it in chat:

- **Commission** in one or two sentences: what is to be done, to which tickets, and for each skill what the result is and where it goes. What the user says about it counts; otherwise the last column of the [worker kinds](../devenv-help/references/skills-registry.md#worker-kinds) table. If neither gives an answer, ask before you show the run-sheet.
- **One row per ticket and skill**, with the wave, the kind of worker, the CLI, and the [level](#the-level-of-a-worker) with its model and effort. Kinds come from the [worker kinds](../devenv-help/references/skills-registry.md#worker-kinds) table; the CLI, and the model and effort of each level, from `agent-config show`.
- **The branch** of each ticket that changes code, `<ticket number>-<short topic>`, or only the topic for a local ticket file; for work on an open PR, the branch of that PR. The yes covers creating, switching to, updating and finishing exactly these branches. The user can change a name.
- **The planning standard**, when code is planned: *"phase-green, commit-aligned, AI review before cleanup"*, in one line. Plan workers use it without asking.
- **The agenda for all plans**, only if the user wants to set one: the whole plan unattended, unattended with a stop after each phase recommended for Pairing, or each plan's own recommendation. Otherwise each plan worker offers these choices.
- **How many run at once**, also from `agent-config show`, and how many sessions will want the user's time.

- **Commits and PRs,** when the commission includes them, in one line: the user sees the titles of each ticket's commits once, then they are made and pushed and the PR is opened, and nothing is merged until the user says so. Say that they can also choose to review the messages or the PR drafts, or to have the commits made without asking, for the run or for one ticket.

The user can change every cell. A chosen kind goes to `agent-start` as `--kind` and `--changes`; it never skips a launch check.

Then ask, as one structured question: start as shown, change something, or stop. Start nothing before that yes. It covers the rows shown and nothing else.

After the yes, publish the run-sheet ([where and how](./references/run-sheet.md#where-it-lives)).

#### The level of a worker

Each row has a level, `standard` or `complex`. Speak of these two and never suggest a model by name; which model a level means is the user's setting.

| Skill | Suggest |
| --- | --- |
| Groom, plan, design, roadmaps, blueprints, specifications | `complex`; `standard` for a small ticket |
| Review, audit, hunt, research | `complex`; `standard` for a small diff or a narrow question |
| Delegate, pair | `complex` when a phase that the worker will do is rated Complex or Very Complex in the plan, else `standard` |
| Commit, open-pr, address-pr-comments, document | `standard` |

- Give the reason for each `complex`, and for each exception from the table, in a few words below the run-sheet. The user can change every row, also to a model of their own choice.
- **A CLI whose levels are not set:** ask once, with the run-sheet, which model and effort the user wants for each level, and save the answer with `agent-config set`. If they skip it, the CLI's own default applies; show it as that, and do not ask again in this run.
- A worker keeps one level for all its phases. Do not offer to change it between phases.

### 4. Run

Follow [running.md](./references/running.md): start what is cleared up to the limit, wait in the background, show what needs the user, relay answers, check results, start the next.

### 5. Change, pause, end

Tickets and commission can change at any time; see [Change a run](./references/run-sheet.md#change-a-run). At the end, follow [End a run](./references/run-sheet.md#end-a-run).

## Answering "how should I run this?"

When the user describes a goal without naming tickets, or asks how to run a large piece of work, read [advising.md](./references/advising.md) and follow it: at most three questions, then the steps in one table, with where the user is needed. Start and change nothing, and end with a handoff block for the first step.

## Answering "what can be done next?"

1. Look on the epic for the grooming document or roadmap with the wave table (`issue-artifact-list`), and say which one you use. If there is none, say so and propose the waves as for tickets that the user names.
2. Read the live state of every ticket in it: the ticket, its plan and approval, its PR and the release. What the document says about progress does not count. Where it contradicts the live state, such as "not released" for something that is released, say so in one line.
3. Show one table with the tickets in this order: **can be executed now**, **can be planned now**, **in work**, **waits**, and for these what they wait for. Give finished tickets as a number below it.
4. Propose a run: which of them, with which skill. Start nothing without the user's yes.

**A dependency that is only a title in quotes** cannot be checked, and never counts as cleared. Name it, look for a ticket that matches (`issue-search`), and ask the user whether that is the one and whether it is finished. Offer a groom worker that puts the number into the table.

**A ticket without a release of its own** counts when it is closed, as the [wave format](../common/references/wave-format.md#when-a-ticket-is-cleared) says. If it is open although its work looks finished, ask.

## Answering "what are my workers doing?"

Run `agent-list --run RUN` and show, in this order: finished work that waits for a commit, workers that need the user, workers that run, tickets that wait and for what. One line each.

## Answering "how do I …?"

When the user asks how to do something in a run, such as open or leave a worker, comment on a draft, or change a model, read [working-with-a-run.md](./references/working-with-a-run.md) and answer from it.

## Anti-patterns

- Reading a ticket, or starting a worker, before the user has answered the preview notice, also after giving advice.
- Doing "just this small thing" for a ticket here because no worker is running.
- Answering a worker's question because the answer seems obvious from the ticket.
- Confirming warnings of `agent-start` yourself, or reading the user's "start" as covering a warning they were not shown.
- Calling a ticket done because the worker said so, without looking at the result.
- Passing on "looks good" as an approval of something the user was not shown, or whose worker did not ask for it. The one exception is a plan approved in advance, in clear words.
- Ending a run, or telling the user to run a skill, for a point that a worker of this run could take.
- Passing on a worker's finding as if the user had said it, or keeping a note to yourself because its ticket has not started.
- Sending a message to a worker the user is working in.
- Looping over `agent-list` instead of waiting with `agent-wait`.
- Starting `claude` or another CLI directly for a worker, or stopping a session that is not in the run's records.
- Deleting run folders, sessions or notes without a yes.

## Sibling skills

- `/devenv-groom`, `/devenv-create-roadmap` — produce the tickets and waves this skill runs.
- `/devenv-plan`, `/devenv-delegate`, `/devenv-pair`, `/devenv-commit`, `/devenv-open-pr` — the skills its workers follow most.
- `/devenv-board` — status across issues that are not part of a run.

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
