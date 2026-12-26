---
name: devenv-commit
description: 'Create commits, only through the repo-commit tool. USE WHEN the user says "commit this", "let''s commit", "commit and push", "craft a commit message", "wip this", or is ready to land the current work. Looks over the changes (obvious hazards, the DEVENV marker gate), divides them into commits, shows the titles once for approval, then makes all commits and pushes if asked. Takes the WIP lane on the user''s choice. Deep pre-commit code review lives in /devenv-review ("review uncommitted"). DO NOT USE FOR running quality gates without committing (say "run pre-commit checks": the checks lane runs, and commits nothing), opening a PR (use /devenv-open-pr), or code review (use /devenv-review).'
argument-hint: 'Optional: "and push", "without asking", "WIP", "split this", or "--all" for the scope of the checks lane'
user-invocable: true
---

# Commit

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well, with its part on [commit workers](../common/references/worker-contract.md#commit-and-open-pr-workers): there the approval comes through a report. Only when the brief says `attended`, prepare the layout, write its table as text, report `handback`, and end the turn; the user approves it in the session.

`repo-commit` is its only way to commit. It commits when the user asks for it, or when a run the user agreed to includes it. The user approves the titles once; after that nothing is asked until every commit is made.

## The flow

1. **Look over the changes** and settle what is wrong with them ([The look](#the-look)).
2. **Divide them** into commits ([The division](#the-division)) and write the titles ([The message](#the-message)).
3. **Show the layout** and wait for the approval ([The approval](#the-approval)).
4. **Make all the commits**, push if asked, and show the hashes and titles ([Making the commits](#making-the-commits)).

**What is committed.** What the user has staged is the commit; name other changed files in one line and leave them alone. When nothing is staged, it is all changes that belong to the work.

## The look

Run `skill-orient` for the counts and the active plan, then read the diff of what will be committed. This is a glance to judge the commit, not a review; a deep one is [`/devenv-review`](../devenv-review/SKILL.md) ("review uncommitted").

Stop and ask, in one message, only when the content is wrong:

- **Markers.** Run `devenv-marker-check` on the files. A plan-bounded `FIXME:DEVENV[...]` that this work adds, or a `TODO:DEVENV[...]` without a discharge condition, blocks the commit: resolve it, or convert it to the TODO form with a condition. Name a TODO that has one in a line and go on.
- **Leftovers:** conflict markers, debug output, commented-out code, generated files that do not belong in the repo.
- **Files that do not belong to the work,** or a deletion nobody mentioned.
- **Unapproved compatibility code** (`shim`, `compat`, `adapter`, `bridge`) that exists only for tests or to get past something; see the [workaround decision policy](../common/references/workaround-decision-policy.md).
- **The last commit is a `WIP:` snapshot.** Ask whether to commit on top of it, make another WIP commit, or stop so the user can run `git-unwip`.

If the work is plainly unfinished or a throwaway experiment, say so and suggest waiting or the [WIP lane](#wip-lane). The user decides.

## The division

Divide the changes by the shared [commit rules](../common/references/commit-rules.md#the-division): read that page before you divide or write a title. When the active plan has a `## Commits` table, start from the commits it names for this work. It is the planned layout, so you still show yours once.

When the division is clear, show one layout. When it is not, also when the user wanted to skip the look, show the possible layouts, each with its titles and files, say which one you recommend and why, and let the user choose or describe another. A change that goes into an earlier commit gets a row of its own: "goes into `3af21c0 feat: …`".

## The message

Title, bullets and the check before showing them are in the [commit rules](../common/references/commit-rules.md#the-message).

## The approval

Show the layout once, before the first commit, also when it is a single commit:

| # | Title | Files |
| --- | --- | --- |
| 1 | `feat(sync): retry failed batches` | 4 |
| 2 | `docs: describe the retry settings` | 1 |

Below it, one line says whether it pushes afterwards and where to, and one names what stays out. When it pushes, also name the earlier commits that go along because they are not pushed yet (`repo-commit --push --dry-run`); the approval covers them too. Mark a commit that has bullets, a breaking change, or that goes into an earlier one. Show the files and bullets when the user asks.

- **The user approves, or says what to change, by line number:** a title, the order, commits to join or to split ("2: fix instead of feat", "join 3 and 4"). After a change, show the new table and wait again.
- **An approval with a clear change** ("yes, but call 2 a fix") approves the changed list.
- **"Commit without asking"** and words like it skip the look. An unclear division is still asked about, and so is wrong content.

## Making the commits

First compare the content with that from when the layout was made, new files included. In the repo's root, `{ git diff HEAD; git ls-files -o --exclude-standard -z | xargs -0r sha256sum; } | sha256sum` prints the same value while nothing has changed. Then, for each commit in order:

1. **Stage it.** The approved layout is the permission.
2. **Commit it,** or fold it into the earlier commit it belongs to.

How both are done, and what counts as a result, is in the [commit rules](../common/references/commit-rules.md#staging-and-committing). Use `--edit` only when the user wants to write a message themselves. **Push only after all the commits are made:** `repo-commit --push`. When there is nothing to commit and the user wants the push, show the titles that would go, and push after the approval.

Then show the hashes and titles and whether they are pushed. Offer [`/devenv-open-pr`](../devenv-open-pr/SKILL.md) when the work on the branch is complete.

### When it cannot go on

Stop when the list cannot be carried out as approved: a hook fails, the files have changed since, the tool refuses, or a division does not work, such as hunks that cannot be separated. Push nothing. Say what is committed and what is left, with the tool's message, and show a new list for the rest if the layout has to change.

When a hook failed and the fix is mechanical, with one right shape in one file, show its diff and offer to apply it; the user's yes covers the fix and the rest of the approved list. Anything else goes to the user or to `/devenv-pair`.

## WIP lane

`repo-commit --wip ["<words>"]` saves a snapshot: it stages everything (`--staged-only`: only what is staged), skips the hooks, prefixes `WIP:` and pushes. Use it only when the user chooses it ("wip this", or your suggestion accepted); the choice is the approval. A WIP commit never reaches master, and `git-unwip` takes it back.

## Checks lane

"Run pre-commit checks" or "is this ready to commit" runs the project's checks and commits nothing.

- **Scope:** files changed since the merge base with the default branch; `--all` checks the whole project. Group by project root, and take the commands from the README, the package scripts, or the devenv conventions (`pnpm test`, `dotnet test`). If none is found, ask.
- **Run all of them and report together:** format, lint, types, tests, with file and line. Offer automatic fixes, one yes per tool, and run again only the tool that fixed something.
- When the user wants checks and a commit, the checks come first. A failure stops the commit until it is fixed or the user waives it.

> **Micro-fix lane:** an explicit user ask to fix one reported failure ("just fix that lint error for me") may run in-session under the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) (micro ceiling, supervised handback).

In the commit flow, do not run the test suite; the hook does. A targeted check that answers a real question, such as whether a removed function still has callers, is fine.

## Sibling skills

- `/devenv-open-pr` — once the work is committed and the branch is complete.
- `/devenv-review` — deep review of the diff before it is committed ("review uncommitted").
- `/devenv-pair` / `/devenv-delegate` — do the work, and hand off here to commit it.

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
