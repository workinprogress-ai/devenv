---
name: devenv-open-pr
description: Open a GitHub PR from the current branch — builds a structured title and body from the active plan, git diff, and parent issue, then submits via pr-create. USE WHEN the user says "open a PR", "raise a PR", "create a PR", "open a pull request", "raise a pull request", "create a pull request", "let's open a PR", "ship this phase", or "wrap this branch into a PR". Always shows the draft for approval before submitting; defaults to ready-for-review, not draft. DO NOT USE FOR responding to existing PR feedback (use /devenv-address-pr-comments), ending a session mid-plan without shipping (close it via your execution skill's wrap-up), getting a code review without a PR (use /devenv-review), or the GitHub extension's reviewer-suggesting flow (use /create-pull-request).
argument-hint: Optional — branch name or plan path; otherwise uses current branch and detected plan
user-invocable: true
---

# Open PR

Take a committable phase of work from a plan-driven workflow and open a GitHub PR with a structured title and body. Always uses `pr-create`; never calls the raw provider CLI (`gh pr create`) directly.

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well. The preparation is the pre-flight checks and the full draft of title and body. Save title and body as one [draft](../common/references/worker-contract.md#documents), report `handback` with the open questions and a [request to approve it](../common/references/worker-contract.md#approvals), and end the turn. Post a plan and run `pr-create` only after the user has approved the draft, in the session or from the orchestrator, and with exactly that title and body.

## When to Use

- A phase of a plan is complete and ready to ship.
- The branch has commits, the work is reviewable, and you want a PR opened with a proper body.
- You want the PR description auto-built from the plan + git history rather than typed by hand.

If a PR already exists and you're responding to feedback, use `/devenv-address-pr-comments`. If you're ending a session without opening a PR yet, close it via your execution skill's own wrap-up (pair updates its section in the session coordination registry). If you want a code review and don't need a PR opened, use `/devenv-review`. If you want the GitHub extension's flow with reviewer suggestions and richer integration, use `/create-pull-request`.

> **Micro-fix lane:** a small fix requested just before shipping ("fix that typo, then open the PR") may run in-session under the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) — micro ceiling, supervised handback; anything bigger routes to `/devenv-pair` first.

## Event signal

When the PR opens successfully, signal `workflow-signal _on_begin_review <issue-number>` — a visible side effect of this already-approved boundary; state the signal in your normal output (one line). See the [event-signal convention](../_conventions.md#skill-event-signals). (The PR-events workflow also fires this; double-signaling is safe.)

## Prerequisites

- Branch exists, has at least one commit, and is pushed (or `pr-create` will fail).
- An plan (`Plan-*.md`) is present, OR the user provides title/context to compensate.

If the branch has no commits ahead of base, stop and tell the user — there's nothing to open.

## Pre-flight: plan files

Before building the PR draft, check for `Plan-*.md` files under `.local-artifacts/` (the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts)) of the target repo (not subdirectories — plans are valid in planning repos):

```
ls .local-artifacts/Plan-*.md 2>/dev/null
```

If any exist:

1. **Warn the user.** These are working files; their content should live in the associated issue, not in the commit history.
2. **Determine whether the plan is already in the issue.** If a parent issue is detectable (from branch name, plan body, etc.), fetch it via `issue-get` and check whether the plan content is there.
3. **Offer to save it.** If the plan is not in the issue, offer to post it as a comment:

   ```
   issue-comment <N> --body-file <plan-file>
   ```

4. **Offer cleanup (optional).** Ask whether to remove the local file(s) now. Deletion is never required and never blocks `pr-create` — if the user keeps them, continue.

The plan can still be *read* by this skill to build the PR draft (step 1 below). Its presence has no effect on PR submission.

## Sources

Assemble the PR draft from, in order:

1. **Active plan** — `Plan-*.md` under the target repo's `.local-artifacts/` (not the devenv workspace root). Use phase name for title, completed `[x]` tasks for the changes list, decision blocks for rationale.
2. **`git log --oneline <merge-base>..HEAD`** and **`git diff --stat`** — actual changes shipped, file scope.
3. **Parent issue** — extract from plan body (`refs #N`, `closes #N`) or branch name (`issue-NNN-...`, `NNN-...`). If found, fetch via `issue-get` for issue title (used in PR title context) and to confirm `Closes #N` is appropriate.
4. **The user** — for anything missing: title clarification, testing notes, anything the artifacts don't show.

## PR title

Format: `<type>(<scope>): <short description>` or `<type>: <short description>`.

- `<type>` must be a conventional-commit type and should match the actual work:
  - `feat` for new user-facing capability or workflow
  - `fix` for bug fixes or regressions
  - `docs` for documentation-only changes
  - `test` for test-only changes
  - `refactor` for structural changes without behavior change
  - `chore` for maintenance, tooling, or repository housekeeping
  - `build` / `ci` / `perf` / `style` / `revert` when those are the dominant change
- Use a scope only when it is obvious from the work and would make the title clearer; otherwise omit it.
- Keep the title under 72 chars. If the phase name is long, summarize the outcome instead of copying it.
- Do **not** put `refs #N` / `closes #N` in the title. Put issue links in the **Related** section of the body instead.
- If the work is mixed and the dominant type is unclear, ask the user before showing the draft rather than guessing.

Show the proposed title; the user can edit before submission.

## PR body structure

```markdown
## Summary
<1-2 sentences — what this PR does and why>

## Changes
- <bullet from completed task>
- <bullet from completed task>
- <bullet from git diff>

## Key decisions
- **<decision>** — <rationale>. Alternatives considered: <X>, rejected because <Y>.
- **<decision>** — ...

## Testing
- <what tests were added / what was manually verified>
- <test command to run, if non-obvious>

## Review hotspots
- [repos/path/file.ext:42](repos/path/file.ext#L42) — <why this needs extra eyes>
- [repos/path/other.ext:10](repos/path/other.ext#L10) — <reason>

## Related
- Closes #N    <!-- full resolution --> | - Refs #N    <!-- partial work, issue stays open -->
- Plan: [Plan-X.md](Plan-X.md)
- Throwaway/temporary code: <what scaffolding exists and its removal plan — omit if none>
```

Issue references belong in the body, not the title, so the PR title stays
conventional-commit compliant on its own — under rebase merges every branch
commit lands individually, and the PR title is the human-facing summary of the
set.

### Branch history gate (pre-flight)

Before showing the draft, review `git log <default-branch>..HEAD` for atomic
mergeability — under rebase, each commit merges on its own ([Commit
Conventions](../../../docs/Commit-Conventions.md)):

- every type is true relative to master, not to sibling commits;
- no introduce-then-reverse breaking pairs — if found, suggest the restructure
  (squash/reframe the pair); the **user runs any history mutation** — surface
  the suggestion, never execute it;
- no `WIP:` commits in the range (the wrapper's guard will reject the PR
  anyway — catch it here with a friendlier message and point at `git-unwip`).

Sections with no content get omitted — don't pad. Choose `Closes #N` only when this PR fully resolves the issue; use `Refs #N` for partial work so the issue stays open (never infer `Closes` for incomplete resolution).

## Mode

**Default: ready-for-review.** The skill assumes a plan-driven workflow where reaching this point means the work is done and reviewable.

User can opt into draft mode explicitly ("open as draft", "draft PR"). If they do, pass the appropriate flag to `pr-create`.

## Flow

0. **Pre-flight** — check for `Plan-*.md` under `.local-artifacts/` per the section above. Read and use any found plan as a source; offer cleanup if files remain, but a kept plan never gates PR creation.
1. Detect branch, plan, parent issue.
2. Build draft title and body.
3. Show the full draft in chat.
4. Ask for edits / confirmation: "Open this PR? (y/n/edit)"
5. On `y`: invoke `pr-create` with the title, parent issue and body draft (draft form if requested; `--no-issue` if no parent issue was found).
   **Partial-branch mode:** when only a prefix of the branch's commits is
   merge-ready (the rest is WIP), offer opening from a merge branch via
   `--at <hash-or-title>` (or `--at pick` to choose interactively) — it creates
   `merge/<short-hash>-<branch>` at the chosen commit and opens the PR from
   there while work continues. The wrapper's WIP guard then applies to the
   merge-branch range only, not the still-WIP feature-branch tip.
6. On `edit`: incorporate the user's changes, re-show, re-confirm.
7. On `n`: stop. Print the draft so the user can use it manually if they want.

After the PR is opened, print the PR URL and number.

## Anti-patterns

- **Calling the raw provider CLI (`gh pr create`) or `pr-create-for-review` directly** — always go through `pr-create`. (`pr-create-for-review` is a different tool that creates "REVIEW:" diff PRs between two commits — not for feature branches.)
- **Auto-submitting without showing the draft** — title and body must be reviewed before submission.
- **Inventing testing notes** — if the user didn't run tests and you don't see them in CI, ask. Don't write "tested locally" speculatively.
- **Padding the body** — omit empty sections rather than writing "N/A".
- **Inferring `closes #N` for partial work** — if the PR doesn't fully resolve the issue, use `refs #N`.
- **Mixing this with the GitHub extension's flow** — if the user wants reviewer suggestions, labels, project assignment, etc., redirect to `/create-pull-request`.
- **Opening a PR with no commits ahead of base** — stop and tell the user; don't open an empty PR.

## Sibling skills

- `/devenv-address-pr-comments` — once the PR has review feedback to address.
- `/devenv-review` — if you want review feedback without opening a PR.
- `/create-pull-request` (GitHub extension) — for the richer reviewer-suggesting / label / project flow.
- `/devenv-refine-plan` — if opening the PR reveals plan tasks to mark or add (surgical mode), or broader drift (assessment mode).

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
