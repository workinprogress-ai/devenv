---
name: devenv-review
description: 'Adversarial review of changed code — hunt for ways to break it. USE WHEN the user says "review this PR", "review my changes", "code review", "look over this branch", "review the diff", or hands off a PR / branch / local diff for assessment. Auto-detects input: a PR number → pr-get + pr-diff; two refs → local diff; nothing → current branch vs default branch. --plan <path>: plan-encoded review. Produces a short summary, then findings grouped by severity (Blocker / Concern / Nit / Praise) in the same hotspot bullet format as /devenv-delegate. Saves the review to a gitignored tmpN file for the user to select findings, then posts kept findings as inline PR review threads via pr-review-comment. Focuses only on what changed; flags missing tests and TODO/FIXME left in the diff. DO NOT USE for writing or refactoring code (use /devenv-pair or /devenv-delegate), for responding to review comments on your own PR (use /devenv-address-pr-comments), or for general codebase Q&A.'
argument-hint: PR number, two refs (--base BASE --head HEAD), --plan <path>, or nothing (defaults to current branch vs. default branch)
user-invocable: true
---

# Review

Review code changes and produce structured, actionable feedback for work. Inverse of `/devenv-delegate`: this skill provides review assistance.

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well, as a worker that [runs alone](../common/references/worker-contract.md#unattended-workers). The commission says what to review: a PR, two refs, or the uncommitted changes of a ticket. If it does not say it, or it does not exist, report a `question` instead of proposing a mode.
>
> - Read a large diff in parts, with sub agents if that helps, and do not ask whether to go on. Name whatever you could not read closely under `--not-checked`.
> - The result is always the file of step 6, named `tmp-<ticket number>-N.md` as the [contract](../common/references/worker-contract.md#temporary-notes) says. Findings go to a PR only when the commission says so, and only after the user has seen them: ask with `--question "approve: the findings to post on PR #N | <file>"`, and say in the summary that they can delete and reword findings in the file and then say that they are done. After such a change, read the file and ask again; the approval counts only for the version you asked about.
> - The approval covers the whole batch, however many findings the file holds. Post them as step 7 describes, but without its questions: no summary comment unless the commission asks for one, a thread that failed goes into the report, and the file stays.
> - With `--plan`, do not change the plan. Say in the report which findings you would fold in, by number.
> - In the report, the summary says whether the change can go ahead and what is in the way, `--result` gives the number of findings per severity and each Blocker and Concern in one line, and `--where` names the file. You approve nothing, so do not signal the end of a review.

## When to Use

- Reviewing a PR before approving / requesting changes.
- Reviewing local work-in-progress before opening a PR.
- Reviewing a branch that is about to become a PR (no published PR required).
- Reviewing a branch's diff against the default branch as a self-check.
- **Reviewing uncommitted work before landing it** — "review for commit" / "review uncommitted": diff staged + working-tree changes against HEAD. The natural pre-commit review; pairs naturally with `/devenv-commit` afterward (see the two-session pattern in the workflow docs).

If the user wants the AI to *write* or refactor code, use `/devenv-pair`, or `/devenv-delegate` for a commissioned autonomous run, instead. Exception: a **micro fix** of this review's own findings (one concern, one sitting, directly tied to the findings) may run in-session under the [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) once the review is complete — anything beyond micro routes as above. If the user wants to *respond to* review comments on their own PR, use `/devenv-address-pr-comments`.

## Inputs

The user provides one of:

- **A PR number** — e.g. `123`. Fetch via `pr-get` (title, body, base/head refs, author, labels, draft state). Fetch the diff via `pr-diff`.
- **Two refs** — e.g. `--base master --head my-feature`. Use `pr-diff` with `--base` and `--head`. This is the preferred mode for pre-PR branch reviews.
- **Nothing** — ambiguous: resolve by what the working tree shows. **Uncommitted changes present** (staged or unstaged) → propose **uncommitted-diff mode** (diff of HEAD vs working tree + index, via `git diff HEAD`): "You have uncommitted changes — review those (for commit), or the branch vs default?" via structured interview; proceed on answer. **Clean tree** → default to current-branch-vs-default mode (announce it). `/devenv-commit branch` or a branch name given → branch mode, no ask.
- **A tour ledger** — a `tour-ledger-<topic>.md` the user names, or one detected by source match. Detect-and-ask, verification and citation follow the [tour ledger handoff](../common/references/tour-ledger-handoff.md): a plan-backed ledger's findings enter the plan-encoded fold-in, a PR-backed ledger's findings the posting path below, each through this skill's own gates.
- **`--plan <path>`** — plan-encoded review: the plan being executed encodes a dedicated Review phase. The diff source is still auto-detected (PR / refs / default); the plan file supplies the fold-in target. The path may be omitted — see the detection ladder in step 8.

**Auto-detection rule:** `^[0-9]+$` → PR number. Two refs given → ref-diff mode. Plan-encoded mode on top of the auto-detected diff source (announce both). No args → uncommitted changes → propose uncommitted-diff mode (interview when unclear); clean tree → current-branch-vs-default mode (announce). Branch review mode does not call GitHub PR APIs.

For branch-vs-default mode: detect the default branch via `git symbolic-ref refs/remotes/origin/HEAD` (or fall back to `master` then `main`), and use the current branch as head. For uncommitted-diff mode: `git diff HEAD` (covers staged + unstaged); untracked files are listed for awareness but hold no reviewable content until added.

## Workflow

### Stance: adversarial by default

A review that finds nothing is a hypothesis, not a result. Attack the diff the way a hostile reviewer would: *how do I make this fail?* Feed it empty input, concurrent access, huge input, unicode, missing files, expired tokens, network loss. Trace each changed function's callers — who else breaks when this signature or behavior shifts? Check the negative space: the test that asserts the error path, the cleanup that runs on failure, the lock that's released in a `finally`. Report what you tried to break and couldn't — the user can always choose to accept the risk on anything you flag, but they can only decide on risks that were surfaced. Severity stays honest: don't inflate a nit to look thorough, don't soften a real find to be polite.

### Event signal

When a review completes with changes merged or approved-for-merge, signal `workflow-signal _on_end_review <issue-number>` — a visible side effect of this already-approved boundary; state the signal in your normal output (one line). See the [event-signal convention](../_conventions.md#skill-event-signals).

### 1. Load context

- For PR mode: capture title, body, author, labels, draft status, base/head refs.
- For all modes: get the changed file list (`pr-diff` in its names-only form, or `git diff --name-only`).
- Get the unified diff. If the diff exceeds ~1500 changed lines, warn the user and ask whether to proceed or narrow scope (e.g. specific files).
- If PR is in draft state, note it in the summary but proceed (drafts are valid review targets when explicitly requested).

### 2. Read the changes

- **Focus only on what changed.** Do not review unchanged code surrounding the diff unless context is needed to judge a change.
- Read each changed file's diff and any relevant unchanged context.
- **Org-knowledge pass:** classify the diff's component per the knowledge repo's `orchestration.md` (resolve both roots from `devenv.config` `[copilot]`; canonical links `~/.copilot/knowledge` and `~/.copilot/engineering`), load the routed entries it names for that component, and judge the diff against their conventions and the engineering repo's ratified patterns (e.g. `Standards/Design-Principles/`): a violation is a Concern (Blocker when the principle's adherence level makes it mandatory and the violation is structural); cite the knowledge file + section or pattern name. Missing roots or docs → note the gap in the report — never skip the pass silently.
- Identify: new behavior, removed behavior, behavior changes, refactors, dead code removal, dependency changes, test changes.
- **Lean pass.** For each helper, wrapper or abstraction the diff adds, ask which of these applies: *delete* (nothing needs it); *reuse* (an existing helper does it — name its path); *stdlib-native* (the standard library or platform does it); *yagni* (one implementation behind an interface, or a pass-through wrapper); *merge* (two things that always change together); *split* (by job, never by line count). A hit is a Concern that states the saving, and the total feeds the `Lean:` closing line.

### 3. Build the review

Output structure (markdown, in this order). Findings are numbered per the shared [findings format](../common/references/findings-format.md#numbering) — F1, F2, F3, … continuing across sections (Blockers, Concerns, Nits, Praise, Missing tests, TODO/FIXME).

````markdown
## Code review — <PR title or "branch <head> vs. <base>">

**Source**: PR #123 (or `branch feature-x vs. master`)
**Files changed**: 12 (+340 / -85)
**Author**: @username (PR mode)
**Status note**: draft (only if applicable)

### Summary
<1–2 sentences: what this change does, plus your overall take ("looks good", "a few concerns", "needs significant rework", etc.)>

### Findings

#### 🛑 Blocker
- **F1** [repos/path/file.ts:42](repos/path/file.ts#L42) — <reason: correctness bug, security issue, breaking API change, missing critical test> **If we skip it:** <the concrete consequence>
  <!-- @post: file=path/file.ts line=42 side=RIGHT -->

#### ⚠️ Concern
- **F2** [repos/path/file.ts:88](repos/path/file.ts#L88) — <reason: design issue, maintainability, performance, edge case not handled> **If we skip it:** <the concrete consequence>
  <!-- @post: file=path/file.ts line=88 side=RIGHT -->

#### 💭 Nit
- **F3** (Skip this section unless a nit materially affects readability or correctness.)

#### ✅ Praise
- **F4** [repos/path/file.ts:120](repos/path/file.ts#L120) — <what's done well: clear abstraction, good test coverage, helpful comment, simplification>
  <!-- @post: file=path/file.ts line=120 side=RIGHT -->

### Missing tests
- **F5** <List new behavior in the diff that lacks corresponding test coverage. Empty list = explicit "tests cover the new behavior".>

### TODO/FIXME left in the diff
- [repos/path/file.ts:55](repos/path/file.ts#L55) — `// TODO: handle empty input`
  <!-- @post: file=path/file.ts line=55 side=RIGHT -->

### Ephemeral-artifact references in added comments
- [repos/path/file.ts:60](repos/path/file.ts#L60) — comment cites finding IDs / plan task numbers / audit filenames: that vocabulary belongs in the plan, audit, or commit messages — not durable code. Default Concern: strip the tag, keep the invariant prose.
  <!-- @post: file=path/file.ts line=60 side=RIGHT -->

### Questions for the author
- <Open questions where the diff isn't self-explanatory: "Is the retry count of 3 intentional or arbitrary?" "Why does this prefer X over Y?">

### Closing
**Lean:** -N lines possible (or "nothing to cut")
**Not checked:** <what this review did not verify, and any risk the author must know; "nothing material" when true>
````

**Finding wording.** Every finding rests on a concrete case: no case, no finding, and no style taste or vague worry. Every Blocker and Concern ends with **If we skip it:** and the consequence, so accepting or deferring it is a quick call. The `### Closing` lines are summary-only: they carry no `@post` marker.

### 4. Severity rules

Severity definitions (Blocker, Concern, Nit, Praise) are in the shared [findings format](../common/references/findings-format.md#severity).

### 5. Hotspot format and `@post` markers

Every finding is a single bullet followed by its `@post` marker, in the shape defined by the shared [findings format](../common/references/findings-format.md#finding-bullet-and-post-marker): the link-prefix rule for a report saved to `.local-artifacts/tmpN.md`, the marker's `file=` and `side=` rules, which sections are postable (Blocker, Concern, Nit, Praise, TODO/FIXME, ephemeral-artifact findings) and which are summary-only (Summary, Missing tests, Questions for the author), and how the user controls posting by editing the file.

### 6. Write the review to a file

Write the full review to `.local-artifacts/tmpN.md` in the target repo (next free number — see the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts); this is the session's working copy). Also print the full review to chat. Do **not** post to GitHub yet — the user edits the file first (see step 7).

**Walkthroughs.** When the user asks to be walked through a finding ("walk me through F5"), run a limited single-stop walkthrough per the [guided walkthrough protocol](../common/references/guided-walkthrough-protocol.md); a flag from the user becomes a finding or fold-in candidate in this skill's own terms. A walkthrough that needs a ledger is a chat tour, so offer to move it.

### 7. Offer to post (PR mode only) — user edits the file, then per-line posting

After writing the file, tell the user:

> "Review saved to [.local-artifacts/tmpN.md](<workspace-relative-path>). **Edit it to control what gets posted** — delete any finding you don't want posted, add or reword others. Each finding with an `@post` marker becomes one inline PR thread pinned to that file and line. Then tell me to post."

When the user says post:

1. Re-read the saved file (the edited version is the source of truth — never post from memory or from what was printed to chat).
2. Parse remaining `@post:` markers; strip the marker comments from all bodies.
3. For each marker: `pr-review-comment` with the file, line and extracted body — one standalone inline thread per finding, each with its own thread URL in the output. Re-confirm with the user before the batch if the count exceeds ~8, or use `--dry-run` on any finding whose path/line looks stale relative to the current diff.
4. **Summary comment is the user's discretion:** if the file still contains a top-level Summary section, offer to post it via `pr-comment` (extracted, minus findings — the inline threads carry those); if the user deleted it, skip. Same confirm-first rule.
5. Report back the list of posted thread URLs (and summary-comment URL if posted). Failures are surfaced individually — one failed thread does not abort the batch; ask whether to retry.
6. Offer to retire the file (y/n) per the standard local-markdown retirement rule — the PR now carries the findings.

**Inline posting requires PR mode.** Review threads attach to a PR diff; branch-diff mode (two refs / no-args) can only offer the top-level summary comment via `pr-comment`. The `@post` markers are still written in branch mode — they activate if the branch later becomes a PR and the review is re-run.

Tooling: inline threads are created via `pr-review-comment` (standalone — no pending review object needed), read via `pr-threads-get`, replied to via `pr-thread-reply`.

### 8. Plan-encoded review (`--plan <path>`, path optional)

When plan-encoded mode is active, the review runs inside a plan's dedicated Review phase: findings feed a fold-in cycle instead of (or alongside) PR posting. If a `/devenv-delegate` or `/devenv-pair` session encounters the Review-phase task itself, it does **not** switch skills — it follows the shared [plan-encoded review protocol](../common/references/plan-encoded-review.md) (subagent computation + stewardship fold-in). This section governs direct invocation.

**Plan resolution ladder (when `--plan` is omitted):**

1. `--plan <path>` given → use it.
2. A plan already loaded in the current session context → propose it by name ("plan-encoded review against `Plan-issue-45-001.md`?") and proceed on confirm.
3. Exactly one `Plan-*.md` in the target repo has an **open Review phase** (unticked round task) → propose it by name; the unticked round task also supplies the round number. Proceed on confirm.
4. Zero or multiple candidates → ask.

Announce which plan was resolved before reviewing.

**Concurrent-writer guard:** if an active execution session (pair or delegation) holds this plan as its ledger, do not fold in silently — either fold in while that session is paused/between phases, or re-read the plan immediately before writing and reconcile so the fold-in does not clobber ticks or task-state changes the executor made in the meantime. Surface the concurrent session to the user before the plan edit.

**Round scope:** in a terminal-only plan, each round reviews the **cumulative** diff (branch vs base) — including fixes from earlier rounds — so later rounds also verify earlier fixes held and catch regressions they introduced. In an **incremental** plan (interim Review phases per `/devenv-plan` §4c), an interim phase's rounds review the **delta since the previous review's marker commit** (recorded in the plan; `git diff <marker-SHA>`), while the terminal round stays cumulative — cross-delta interaction defects surface only there, and carried-forward findings are re-checked at the terminal round, counting toward the yield bar wherever they surface. **Marker-commit gate:** if the previous review's marker commit is missing from the plan, stop and ask the user to commit and record it — never guess a baseline. `--plan` combines with any diff source (PR, refs, or default).

**Rejected-findings exclusion:** findings the user explicitly rejected at fold-in are recorded (with reason) in the round record and excluded from subsequent rounds' yield computation — a still-unfixed rejected finding may appear in a later round's diff, but it does not count toward the Blocker/Concern thresholds. Without this exclusion, a rejected Blocker would keep the yield bar high forever and the cycle could never converge.

**Output:** produce the standard review structure, then:

1. **Summary + local artifact.** Write the full findings report to the `.local-artifacts/tmpN.md` working file (mandatory — the user's reviewable record) and present every finding's **number**, severity, and file:line in chat as a one-liner, pointing to the file for full detail; the fold-in interview proposes approvals **by finding number** (F1…Fn, per the shared protocol's numbering rule). The file is the durable round record; the user may edit findings there directly.
2. **Fold-in interview.** Then run the set-approval interview via `vscode_askQuestions`: propose the approved findings as plan-task encodings (blockers, concerns, missing tests; nits only when the user opts in — praise never folds in). The user approves, edits, or rejects the proposed set. If the user stops the interview, they may edit the working file directly and tell you to restart the fold-in from the edited file — never fold from memory when they have stopped to edit.
3. **Edit the plan.** Apply only the approved encodings to the plan file as new tasks in the plan's Review phase, using the plan's normal numeric task numbering (e.g. `4.2`, `4.3` — the Review phase is an ordinary phase; its number is whatever position it holds; new tasks take the next free number **below the phase's reserved `.100+` gate range** — the gate/closeout tasks, which never move or renumber; when the phase had already closed, uncheck its gate tasks so they re-execute over the new work — gate reopen is how a closed phase re-closes). Carry the round number in the task title (`Review round 2: fix X`) or a round-summary task, never in the task ID — plan tooling (`plan-parse`, `markdown-plan-complete-task`) only accepts dotted numeric IDs. Each task gets `Files:` where applicable, `depends on` where needed, and an `Additional context:` bullet citing the finding (file:line, severity). Mark each folded finding's origin in the round record (folded / rejected with reason).
4. **Issue-backed sync.** If the plan was published as an issue artifact comment, offer to re-upsert: run `plan-parse <path> --lint --require-header` first (errors block), then `issue-artifact-upsert` for issue `<N>` on explicit confirmation.
5. **Convergence decision.** Compute the round's yield and present it (rejected findings per the exclusion rule above do not count). The cycle repeats only with the user's permission in both directions — it is never self-terminated:
   - **Below the bar** — any non-rejected Blocker, or ≥ 5 non-rejected Concerns: offer the next round (recommended; next round re-runs on the updated cumulative diff).
   - **Converged** — 0 Blockers and ≤ 4 Concerns: recommend closing the Review phase in the plan (tick the round's tasks, record the yield summary and decision, and cite the round's findings working file `.local-artifacts/tmpN.md` in the summary so the findings stay findable), and offer another round anyway if the user wants deeper assurance — their explicit choice.
   - **Anti-spiral guards** (an `unattended` delegate phase [closes at the cap](../common/references/plan-encoded-review.md#the-round-cap-under-unattended) instead)**:** at 4 rounds total, stop and hand back with the yield history rather than offering round 5 — warning the user that unresolved issues may remain and the diff needs their manual attention; a round that keeps yielding same-severity findings after fixes landed is churn — surface it as a handback signal instead of proposing a further round.
   - The user always confirms the continue/stop decision; the yield bar informs the recommendation, it does not automate it.
6. **PR alongside (optional).** If a PR exists, offer once per round to also post the kept findings as inline PR threads from the round's working file. The fold-in and PR posting are independent channels — either, both, or neither.

**Shared rules.** Fold-in eligibility, rejection recording, task encoding, convergence bar, and the separate-from-in-line-review rule are defined once in the shared [plan-encoded review protocol](../common/references/plan-encoded-review.md) — direct invocation and executor runs (delegate/pair) follow the same rules, so behavior does not drift between the two doors.

**Eligibility mirror:** findings fold into the plan only with user approval; the plan edit is a governed write to the plan file itself, sanctioned in this skill only under plan-encoded mode (and for executors, only inside the shared protocol). Any other plan editing (unticked tasks, scope changes) still routes to `/devenv-refine-plan`.

## Next-step offer

Per the shared [next-step offer](../common/references/execution-gates.md#next-step-offer-wrap-up-convention) convention (one offer, mode-conditional): in plan-encoded mode the offer is the next round or the convergence close (user's choice); in PR mode it is `/devenv-address-pr-comments` (if a PR exists); otherwise back to `/devenv-pair` for the rework.

A review that finds work for a human to judge also offers a guided tour of it: when the report holds at least one Blocker or Concern, offer a [`/devenv-chat`](../devenv-chat/SKILL.md) assurance tour of the findings, stating the reason ("2 Concerns on the retry path"). When the report holds only Nits and Praise, mention that a tour is available and do not offer. The move follows the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md), and the report file travels as an artifact reference.

Two wrap-up riders, both offered — never executed unilaterally:

- **Commit reminder (uncommitted-diff reviews).** When the review ran on uncommitted changes (no-args uncommitted mode) or the user says they are reviewing incrementally, remind them: commit this work ("real" or `WIP:` — their choice) so the next incremental review has a findable delta boundary. This skill never commits. (In plan-encoded mode this is the marker-commit close already defined in the shared protocol — no separate reminder.)
- **Ad-hoc-review disposition.** When findings exist and the review was **not** plan-encoded, offer both destinations: fix now (supervised, small — the ordinary minor-work window), or **fold into the plan** — new tasks or a threaded-in new Review/delivery phase via [`/devenv-refine-plan`](../devenv-refine-plan/SKILL.md) structural revision, so the plan stays the as-built record and the fixes gain phase-level reviewability. Fold-in requires the plan to be identifiable (in context, by path, or by issue number); otherwise point at the refine-plan route instead of offering inline. Small/supervised findings favor fix-now; large or cross-phase findings favor fold-in — the user chooses.

## Anti-patterns

- **Reviewing unchanged code** — out of scope. Stick to the diff. If unchanged context reveals a problem, mention it in the summary, not as a hotspot finding.
- **Padding with nits** — empty `Nit` section is better than 20 bullets about formatting. Skip the section entirely if nothing material.
- **Fabricating praise** — don't manufacture a "Praise" entry to soften critical feedback. Skip the section if there's nothing specific to call out.
- **Auto-posting** — every push to GitHub requires explicit confirmation, and the post always comes from the user-edited file, never from what was printed to chat earlier.
- **Reviewing without reading** — skim-based reviews produce vague findings. If the diff is too large to read carefully, narrow the scope or refuse.
- **Mixing review with rewrite** — this skill produces feedback. It does not modify the code under review while the review workflow is open. After the review is complete, a micro fix of the review's own findings may run under the [incidental implementation protocol](../common/references/incidental-implementation-protocol.md); anything beyond micro routes to `/devenv-pair` or `/devenv-delegate` (commissioned autonomous run).
- **Posting without re-reading the file** — if the user said they edited the review file, parsing from a cached earlier read posts deleted findings or misses their rewording. Always re-read at post time.

## Sibling skills

- `/devenv-delegate` — inverse: AI implements, human reviews. Same hotspot format.
- `/devenv-pair` — interactive collaboration with review checkpoints during the work.
- `/devenv-commit` — local-diff review before opening a PR (subset of this skill's no-args mode).
- `/devenv-address-pr-comments` — for the PR author responding to review comments.
- `/devenv-plan` — encodes the Review phase this mode folds into (plan-encoded review offer, step 4c).

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
