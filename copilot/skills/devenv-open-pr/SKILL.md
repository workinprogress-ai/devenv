---
name: devenv-open-pr
description: Open a GitHub PR from the current branch — builds a structured title and body from the active plan, git diff, and parent issue, and submits via pr-create. USE WHEN the user says "open a PR", "raise a PR", "create a PR", "open a pull request", "raise a pull request", "create a pull request", "let's open a PR", "ship this phase", or "wrap this branch into a PR". Pushes, opens the PR ready for review and shows the link; shows the text first only when asked. DO NOT USE FOR responding to existing PR feedback (use /devenv-address-pr-comments), ending a session mid-plan without shipping (close it via your execution skill's wrap-up), getting a code review without a PR (use /devenv-review), or the GitHub extension's reviewer-suggesting flow (use /create-pull-request).
argument-hint: Optional — branch name or plan path, "show me the draft first", "as a draft"; otherwise the current branch and its plan
user-invocable: true
---

# Open PR

Open a pull request for the work on a branch, with a title and body built from the plan, the commits and the ticket. A request to open a PR is the permission to open it: check the branch, push what is unpushed, open the PR, and show the link. It uses `pr-create`, never the raw provider CLI, and it never merges.

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well, with its part on [open-PR workers](../common/references/worker-contract.md#commit-and-open-pr-workers): follow the flow below, and report the link. Only when the brief says `attended`, the user wants to see the text first: save title and body as one [draft](../common/references/worker-contract.md#documents), report `handback` with a [request to approve it](../common/references/worker-contract.md#approvals), and run `pr-create` only after the approval, with exactly that title and body.

## When to Use

- A phase of a plan is complete and ready to ship.
- The branch has commits, and you want a PR opened with a proper body.
- You want the PR description auto-built from the plan + git history rather than typed by hand.

If a PR already exists and you're responding to feedback, use `/devenv-address-pr-comments`. If you're ending a session without opening a PR yet, close it via your execution skill's own wrap-up (pair updates its section in the session coordination registry). If you want a code review and don't need a PR opened, use `/devenv-review`. If you want the GitHub extension's flow with reviewer suggestions and richer integration, use `/create-pull-request`.

> **Micro-fix lane:** a small fix requested just before shipping ("fix that typo, then open the PR") may run in-session under the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) — micro ceiling, supervised handback; anything bigger routes to `/devenv-pair` first.

## Event signal

When the PR opens successfully, signal `workflow-signal _on_begin_review <issue-number>` — a visible side effect of this already-approved boundary; state the signal in your normal output (one line). See the [event-signal convention](../_conventions.md#skill-event-signals). (The PR-events workflow also fires this; double-signaling is safe.)

## Flow

1. **Look at the branch:** the plan, the ticket, and `git log <base>..HEAD` with the diff.
2. **Stop only when something is in the way:**
   - there are no commits ahead of the base, so there is nothing to open;
   - a `WIP:` commit is in the range. Name `git-unwip`, or, when the commits before it are ready, offer to open the PR from those (`pr-create --at <hash>`);
   - the commits have to be restructured first: a pair that introduces something and takes it back, or a commit that only repairs its sibling ([Commit Conventions](../../../docs/Commit-Conventions.md)). Say how; a rewrite of pushed commits is the user's;
   - changes that belong to the work are not committed. Offer `/devenv-commit`.
3. **Write the title and the body** ([below](#the-title)).
4. **Show the draft and wait** only when the user asked to see it first. After an edit, show it again.
5. **Push** unpushed commits with `repo-commit --push`. The user has to have seen their titles: when they did not approve them in this session, and the commission does not say that they did or that they want no look, show what `repo-commit --push --dry-run` lists and wait. If it refuses, pass on the reason and stop; a force push is the user's.
6. **Open it** with `pr-create`, the title, `--body-file`, and `--issue <N>` or `--no-issue`. It is ready for review; add `--draft` when the user asked for a draft.
7. **Show the link** with a short summary: the title, the ticket and whether the PR closes it, and the points you decided yourself.

**Small open points are yours to decide.** Name them with the link instead of asking: the type in the title when the work is mixed, and `Refs` instead of `Closes` when it is not clear that the ticket is finished.

**The plan** is a source for the text and nothing else. Delete no plan and post none. When it is not on the ticket (`issue-artifact-list`), say so in one line.

## Sources

1. **The active plan,** `Plan-*.md` under the repo's `.local-artifacts/`: its goal, finished tasks and decisions.
2. **The commits and the diff:** what is really in the branch. Where the plan says something else, the diff is right.
3. **The ticket,** from the plan or the branch name (`<N>-…`, `issue-<N>-…`), read with `issue-get`.
4. **The conversation,** for what the user said about the work.

## The title

`<type>(<scope>): <what changes>`, with a conventional-commit type that fits the main change, under 72 characters. Leave the scope out when it adds nothing. Ticket numbers go into the body, not into the title.

## The body

The PR is where the change is documented. The commit messages are short, so everything a reviewer or a later reader needs stands here: what changed, why, the decisions with the alternatives that were rejected, how it was tested, and where to look closely.

```markdown
## Summary
<1-2 sentences: what this PR does and why>

## Changes
- <one point per change>

## Key decisions
- **<decision>**: <reason>. Alternative: <X>, rejected because <Y>.

## Testing
- <what was run, with its result>
- Not tested: <what, and why>

## Review hotspots
- [path/file.ext:42](path/file.ext#L42): <why it needs a close look>

## Related
- Closes #N    <!-- the ticket is finished with this PR; otherwise: Refs #N -->
- Temporary code: <what, and when it is removed>
```

- Write only tests you have evidence for, from this session, the plan or CI, and say what was not tested.
- Leave out a section that has nothing to say.
- Write `Closes` only when the PR finishes the ticket.
- Never credit an AI or a model.

## Sibling skills

- `/devenv-address-pr-comments` — once the PR has review feedback to address.
- `/devenv-review` — if you want review feedback without opening a PR.
- `/create-pull-request` (GitHub extension) — for the richer reviewer-suggesting / label / project flow.
- `/devenv-refine-plan` — if opening the PR reveals plan tasks to mark or add (surgical mode), or broader drift (assessment mode).

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
