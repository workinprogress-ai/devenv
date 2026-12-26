---
name: devenv-orchestrate
description: 'Preview. Run several agent sessions in parallel from one session: one worker per ticket, for grooming, roadmaps, planning, pairing, delegate runs, commits or PRs. USE WHEN the user says "orchestrate this", "orchestrate these tickets", "groom/plan these tickets in parallel", "run this wave", "start workers for", "resume the run-sheet", "take over the run", or "what are my workers doing". Checks that the tickets are ready, agrees a run-sheet, starts workers up to a limit, relays questions and answers, and starts the next ticket when one finishes. Never does a ticket''s work itself, decides for the user, commits or opens a PR. DO NOT USE FOR one ticket the user works on directly (use that skill), executing one plan (use /devenv-delegate), splitting work into tickets (use /devenv-groom), or board status (use /devenv-board).'
argument-hint: 'Tickets, a wave of a grooming document or roadmap, or a run-sheet to resume'
user-invocable: true
---

# Orchestrate

One session from which the user runs many. The orchestrator checks that a set of tickets is ready, agrees a schedule (the **run-sheet**) with the user, and starts one **worker** per ticket: a background session that follows one skill. It shows who works and who needs the user, passes questions and answers on, and starts the next ticket when one finishes.

The user keeps every decision about the work itself: planning choices, pairing, reviews, commits and PRs.

> **Preview notice (first, on every use).** Before anything else, including reading tickets, say: *"`/devenv-orchestrate` is a preview. It starts several agent sessions that work at the same time and use your quota, and it can still get things wrong; check results before you rely on them. Go ahead?"* Then stop. Do nothing else until the user says yes. A request that already names the work is not that yes. It is due on every invocation, also when resuming a run, but not again for messages within a run that is going on.

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

## When to Use

- Several tickets need the same kind of work: groom them, plan them, execute their plans.
- One ticket is to go through several skills, from plan to PR, without the user starting each session.
- A run was interrupted, or another session is to take it over.

Do **not** use for: one ticket the user wants to work on now (start that skill), one approved plan (`/devenv-delegate`), work that is not split into tickets yet (`/devenv-groom`), or questions about the board (`/devenv-board`).

## Skills a worker can follow

In this preview, only the skills that are prepared for it: `/devenv-groom`, `/devenv-create-roadmap`, `/devenv-refine-roadmap`, `/devenv-update-roadmap`, `/devenv-plan`, `/devenv-pair`, `/devenv-delegate`, `/devenv-commit` and `/devenv-open-pr`. The others have no instructions yet for reporting to an orchestrator. Do not offer them or put them on a run-sheet, although the [worker kinds](../devenv-help/references/skills-registry.md#worker-kinds) table lists them. If the user asks for one, say so and suggest a session of its own for that work.

## Core Principles

1. **Never do a ticket's work.** No grooming, planning, coding, reviewing or committing here, however small. A worker does it, or the user does.
2. **Never decide for the user.** Relay their words; never answer a worker's question from your own judgment.
3. **The tools hold the rules.** `agent-start` refuses what must not run. A refusal is an answer to pass on, never something to work around, for example with other options, another run name or the CLI itself.
4. **The live state wins.** The run-sheet records what was last seen. Tickets, plans, PRs, releases and worker records say what is true.
5. **Say little.** The user has several sessions to follow. Show what needs them, not what goes well.

## Who decides what

| On your own, within the commission | Ask the user first | Never |
| --- | --- | --- |
| Read tickets, plans, PRs and reports | Change a ticket, a label or a dependency | Do a ticket's work |
| Start, message and stop this run's workers | Add tickets, or another kind of work | Answer or approve in the user's name |
| Tell a worker to go on after a cut-off turn, to write its question as text, to report, or to complete a part of the commissioned result that is missing. Never to go on after a `question` or a `handback` | Confirm a warning of `agent-start` | Relay a permission, a scope change, or the approval of a commit; relay the approval of a document without the worker's request for it, or before the user has seen the document, except a plan approved [in advance](./references/running.md#relay-an-approval) |
| Update the run-sheet's states, and pass on notes | Stop a worker whose ticket was removed, or use `--force`, which also cuts off a worker in the middle of a turn | Start or touch sessions that are not in the run's records |

## Procedure

After the yes to the preview notice, read [running.md](./references/running.md) and [run-sheet.md](./references/run-sheet.md) in full, also when resuming or taking over. They hold the rules for each step below.

### 1. Find the work

Take the first that applies:

1. **A run-sheet**: the user asks to resume or take over a run, or all tickets they name are on one run-sheet that is not finished. Go to [Resume or take over](./references/run-sheet.md#resume-or-take-over). If only some of them are, go on with the next item here; the evaluation below checks for that. Other runs that `agent-list` shows are worth one line, not more.
2. **Output with waves**: a grooming document or roadmap with a wave table ([format](../common/references/wave-format.md)).
3. **Tickets the user names.** Without a wave table, propose the waves: read the tickets for dependencies, show the table with the reason for each dependency, and let the user correct it.

A ticket is an issue, or a local file for ad-hoc work.

### 2. Evaluate (read-only)

For every ticket, check and show in one table. A ticket that goes through several skills is checked for the first one now; its later rows start as `waiting` and are checked when their turn comes.

| Check | Ready means |
| --- | --- |
| The ticket is clear enough for the skill | Grooming: a goal. Planning: the goal and the scope are settled. Small open points, such as an edge case, are fine: the plan worker asks the user about them. Execution: a plan with an [approved agenda](../common/references/session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run) and no open questions |
| Its dependencies are cleared | As the wave format defines it for this kind of work |
| Its size fits | One ticket, one repo, one plan, one release |
| The repo is on this machine | In `repos/`, or where the user says. If not, ask the user to clone it |
| The CLI trusts the repo | `agent-trust check DIR...`, once for the repos of all tickets. If some are missing, show the user the one command it prints; it is theirs to run, in a terminal. A rebuild of the container is expected to clear the trust, so check on every run, also when you resume or take over one |
| It is on no other active run-sheet | [How to check](./references/run-sheet.md#one-run-sheet-per-ticket) |

The result is one of three:

- **Ready.** Go on. Tickets that only wait for others are fine; they are in a later wave.
- **Only the approval is missing.** The ticket has a plan without open questions, but no approved agenda in force, or no local copy of the plan. Put a plan worker for the approval before the delegate row ([how](./references/running.md#start)). This is no case for grooming.
- **Not ready.** Name the gaps, start nothing for those tickets, and offer a handoff to `/devenv-groom` that lists them, per the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md). The ready tickets can start without them if the user wants that.

### 3. Agree the run-sheet

Draft the run-sheet ([format](../common/references/run-sheet-format.md)) and show all of it in chat:

- **Commission** in one or two sentences: what is to be done, to which tickets, and where each result goes.
- **One row per ticket and skill**, with the wave, the kind of worker, and the CLI, model and effort. Kinds come from the [worker kinds](../devenv-help/references/skills-registry.md#worker-kinds) table; the rest from `.runtime/config/agents.json`, or the CLI's own default, shown as such.
- **The planning standard**, when code is planned: *"phase-green, commit-aligned, AI review before cleanup"*, in one line. Plan workers use it without asking.
- **The agenda for all plans**, only if the user wants to set one: the whole plan unattended, unattended with a stop after each phase recommended for Pairing, or each plan's own recommendation. Otherwise each plan worker offers these choices.
- **How many run at once**, from the same file (6 if it sets none), and how many sessions will want the user's time.

The user can change every cell. A chosen kind goes to `agent-start` as `--kind` and `--changes`; it never skips a launch check.

Then ask, as one structured question: start as shown, change something, or stop. Start nothing before that yes. It covers the rows shown and nothing else.

After the yes, publish the run-sheet ([where and how](./references/run-sheet.md#where-it-lives)).

### 4. Run

Follow [running.md](./references/running.md): start what is cleared up to the limit, wait in the background, show what needs the user, relay answers, check results, start the next.

### 5. Change, pause, end

Tickets and commission can change at any time; see [Change a run](./references/run-sheet.md#change-a-run). At the end, follow [End a run](./references/run-sheet.md#end-a-run).

## Answering "what are my workers doing?"

Run `agent-list --run RUN` and show, in this order: finished work that waits for a commit, workers that need the user, workers that run, tickets that wait and for what. One line each.

## Answering "how do I …?"

When the user asks how to do something in a run, such as open or leave a worker, comment on a draft, or change a model, read [working-with-a-run.md](./references/working-with-a-run.md) and answer from it.

## Anti-patterns

- Reading a ticket, or starting a worker, before the user has answered the preview notice.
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
- `/devenv-plan`, `/devenv-delegate`, `/devenv-pair`, `/devenv-commit`, `/devenv-open-pr` — the skills its workers usually follow.
- `/devenv-board` — status across issues that are not part of a run.

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
