# Plan Template

Copy this skeleton verbatim and fill it in. All top-level headings are required, except `## Pending Questions`, `## Prerequisites`, which a plan that needs nothing from outside leaves out, and `## Commits`, which only a commit-aligned plan has and `markdown-plan-commit-table` writes; `## Appendix` is optional for straightforward work and required for medium/high-complexity plans derived from upstream design artifacts. The **Review** phase (below) is optional — present only when the plan-encoded review offer was accepted.

```markdown
<!-- DEVENV_ARTIFACT_V1
doc_id: dv1:<owner>/<repo>:local:plan:<artifact-slug>
artifact_type: plan
artifact_scope: local-file
issue_number: <N | none>
planning_repo: <owner>/<planning-repo | none>
target_repos: <owner>/<repo>[, <owner>/<repo>…]
source_file: <workspace-relative file path>
updated_at_utc: <ISO-8601>
commit_alignment: <commit-aligned | commit-free>
-->

# <Plan Title — short and specific>

<One paragraph: what this plan accomplishes and why. Enough context for a fresh
human or AI to understand the goal without opening other documents.>

**Verification**: <code (default — tests pass, coverage ≥ baseline, build green) |
docs | mechanical file work | ops-runbook | custom — how phases in this plan prove
committable; see phase-rules.md. Must be deterministic, observable, runnable at
phase end.>

**Target repo**: <the single repository this plan writes to; for multi-repo
plans (cross-repo deviation gate passed, or a mechanical cross-repo objective)
the declared repo set, comma-separated. Every `Files:` entry must live inside
this repo/set.>

**Commit alignment**: `commit-aligned` (code-plan default — tasks that close intended commit units carry a `commit:` bullet per [task-format.md](./task-format.md); composition concentrates related changes into individually mergeable units) or `commit-free` (no declared points; `/devenv-commit` judges granularity from the diff post-hoc). Non-code plans may declare either.

## Goals and Acceptance Criteria

<A short end-state paragraph describing what the completed work should look
like, why it matters, and the boundaries of the work. Include explicit scope
boundaries or non-goals when they matter to understanding the shape of the
solution.>

- [ ] <a id="ac-1"></a>**AC-1** <criterion text — observable outcome the work must exhibit when it is done (behavior, document state, file state, command result)> *(explicit)*
- [ ] <a id="ac-2"></a>**AC-2** <criterion text> *(inferred)*

## Context and Orientation

### Problem Context

<What problem are we solving? Who is affected? What does success look like in
business / user terms?>

<Target depth: usually 2-4 sentences grounded in this repo's actual current
behaviour and pain point. Avoid generic one-liners.>

### Solution Context

<Chosen approach at a high level. Key design decisions and the reasoning. Any
explicitly rejected alternatives and why.>

<Target depth: usually 2-4 sentences naming concrete components, seams, or
integration points to change.>

### Forces

<Bulleted list of constraints and pressures shaping the plan: existing
architecture, deadlines, performance specifications, compatibility, team
capacity, etc.>

- **<Force 1>**: <description>
- **<Force 2>**: <description>

### Additional Considerations and Notes

<Anything else worth knowing: known unknowns, follow-up work explicitly out of
scope, related issues, risks and mitigations. This section should be useful even
if the reader never looks at the task list.>

<Target depth: enough detail that a new contributor can start discovery from
this section alone.>

## Prerequisites

<Only when the plan needs something from outside: another ticket, a released
version, access, a secret (its name, never its value), a running service, or
another team's work. One line each, in exactly this form; `for:` names the phase
that needs it. Ticked by whoever checked it, with `met:` and a few words on how.
Leave the section out when there is nothing.>

- [ ] <acme/lib#12 is released> — check: <`release-list acme/lib` shows 2.4.0 or later> — for: <phase 2>
- [x] <The secret STRIPE_TEST_KEY exists in the repo> — check: <ask the user> — for: <phase 3> — met: <the user said so on YYYY-MM-DD>

## Phase TOC

<One row per phase - navigation plus the planner's complexity rating and handling recommendation. Both are mirrored in each phase header; the executing session confirms them with the user at commissioning.>

| Phase | Complexity | Recommendation | Focus |
|---|---|---|---|
| [Phase 1 - Baseline establishment](#phase-1---baseline-establishment-discovery--test-scaffolding-for-code) | Straightforward | Delegation | Lock current behavior; scaffold tests |
| [Phase 2 - <Phase name>](#phase-2---phase-name) | <Simple \| Straightforward \| Moderate \| Complex \| Very Complex> | <Delegation \| Supervised \| Pairing> | <one-line deliverable> |
| [Phase N - Cleanup & docs](#phase-n---cleanup--docs) | Simple | Delegation | Remove scaffolding; update docs |

<Recommendation vocabulary (the recommended handling): **Delegation** - mechanical enough for assistant-led execution; **Supervised** - delegable but with closer supervision (gate boundaries plus task-level handbacks, or the user reviews each unit); **Pairing** - collaborative or high-impact, work turns are user-driven. Complexity vocabulary - planner's judgment, no arithmetic; five calibration anchors, each named by its dominant signal:
  - **Simple** - mechanical, no unknowns: renames, moves, boilerplate; the failure mode is obvious and local.
  - **Straightforward** - a known pattern applied to known surfaces; judgment calls are minor and reversible.
  - **Moderate** - several moving parts or one genuine unknown; judgment calls have real but bounded consequences.
  - **Complex** - non-obvious interactions (contracts, concurrency, data shape, migration) or a consequential unknown; wrong calls are expensive to unwind.
  - **Very Complex** - novel architecture or compounding unknowns across boundaries; outcomes are hard to predict even with discovery.
  State what drives the rating when it is Complex or above. When torn between two ratings, let the Recommendation constrain the answer - Pairing work rates at least Complex, and purely mechanical work does not rate Complex without an explanation. Rate honestly: a Complex-or-above phase forces a delegation stop for user review before it runs, so work the user wants delegated unattended belongs at Moderate or below.>

## Commits

<!-- Written by markdown-plan-commit-table from the commit: bullets of the tasks. Change those, not this table. -->

| # | Title | Tasks |
| --- | --- | --- |
| 1 | `<title of the first commit: bullet>` | <N.M–N.M> |

## Phases

### Phase 1 — Baseline establishment (Discovery & test scaffolding for code)

**Goal:** <What this phase is meant to establish.>

**End State:** <What should be true when this phase is complete.>

**Complexity:** <Simple | Straightforward | Moderate | Complex | Very Complex> - <what drives it, when Complex or above>
**Recommendation:** <Delegation | Supervised | Pairing> - <one clause: why this handling>

**Suggested Strategies:**

- <How to approach the work without over-constraining the implementation order>
- <Existing pattern to follow or first area to inspect>

<Prefer at least two concrete strategy bullets per phase.>

**Acceptance Criteria In Scope:**

- [AC-1](#ac-1)

**Watch Outs / Decisions:**

- <Non-obvious risk, tradeoff, or likely decision>
- [QUESTION] <Phase-level unresolved question that must be answered before related implementation can proceed>

**Deliverables:**

- <Concrete thing that exists by the end of the phase>
- <Another deliverable>

<Prefer at least two concrete deliverables per phase when scope allows.>

**Phase Notes:** *(optional — reproduction-grade execution knowledge for this phase; seed when the work has non-obvious implementation requirements, add to as execution discovers more)*

- <How this phase's work is (or will be) implemented where the how is non-obvious: approaches chosen and why alternatives are not viable, pathways, gotchas, precedent locations, constraint interactions>
- <Write present-tense state only — no edit dates, run-scoped test/build/coverage counts, or per-run narration; see the [Appendix boundary](#appendix-optional-unless-required-by-source-complexity)>

**Tasks:**

- [ ] **1.1 [S] <Task title>**
  - Files: `<workspace-root-relative/path/File.cs>`
  - owner: AI
  - depends on <N.N> (omit if none)
  - guard: <grant | user-run `<command>`> (only when the command guard refuses a command the task runs and no route covers it)
  - Additional context: <Task-specific nuance, edge case, or execution note. Keep this directly under the task.>

- [ ] **1.2 [M] <Task title>**
  - Files: `<workspace-root-relative/path/File.cs>`, `<workspace-root-relative/path/FileTests.cs>`
  - Additional context:
    - <Test strategy or validation detail; if existing coverage already locks the behavior, say so and do not add more tests>
    - <Known caveat or implementation note>

- [ ] **1.3 [S] Add pressure-test checkpoint if discovery surfaces high-risk assumptions**
  - owner: AI
  - Additional context: <Only include when discovery finds boundary, sequencing, failure-mode, or rollout risks that should be challenged before later phases commit to them.>

---

### Phase 2 — <Phase name>

**Goal:** <What this phase is meant to establish.>

**End State:** <What should be true when this phase is complete.>

**Suggested Strategies:**

- <Approach guidance>
- <Where to start>

**Acceptance Criteria In Scope:**

- [AC-2](#ac-2)

**Watch Outs / Decisions:**

- <Risk or decision>

**Deliverables:**

- <Deliverable>

**Phase Notes:** *(optional — as above; seed only when this phase carries non-obvious implementation knowledge)*

- <Reproduction-grade execution detail for this phase's tasks, present-tense state only>

**Tasks:**

- [ ] **2.1 [M] <Task title>**
  - Files: `<workspace-root-relative/path/File.cs>`
  - decision: <the choice to make, and why it's non-obvious> (omit if none)
  - [QUESTION] <Task-level unresolved implementation detail, if any>
  - depends on 1.2
  - Additional context: <Task-specific detail that should live with the task, not in a separate section.>

- [ ] **2.2 [L] <Task title>**
  - Files: `<workspace-root-relative/path/File.cs>`, `<workspace-root-relative/path/NewFile.cs>` (new)
  - Additional context:
    - <Edge case>
    - <Integration detail>

---

### Phase 4 — Review *(optional — plan-encoded review; sits immediately before Cleanup & docs; renumber to its actual position — it is an ordinary phase)*

Include only when the plan-encoded review offer was accepted. Each round: run an adversarial review of the cumulative branch diff (per the [plan-encoded review protocol](../../common/references/plan-encoded-review.md) — executed by whichever session runs the task, or `/devenv-review` directly), fold user-approved findings in as normal numbered tasks, fix them, then apply the convergence bar (converged at 0 Blockers and ≤ 4 Concerns — explicitly rejected findings don't count). The cycle repeats only with the user's permission in both directions: below the bar another round is recommended; at the bar closing is recommended but the user may request a further round; hard cap 4 rounds, and a cap handback warns the user that unresolved issues may remain and the diff needs manual attention. The round number lives in task titles, never in task IDs — plan tooling only accepts dotted numeric IDs.

**Execution mode** (record at planning time): AI-autonomous — the executing session dispatches the review subagent per the protocol — or **user-run** — the implementor stops at each round task and refers the round to the user (who may run it via `/devenv-review` in another session, direct the agent to dispatch after all, or skip).

**Goal:** Adversarially review the phases' code and converge the review cycle on the plan itself.

**End State:** Findings from every round are folded in or explicitly rejected, approved fixes are implemented and green, and a convergence decision (with yield summary) is recorded in the plan.

**Suggested Strategies:**

- Run each round against the cumulative branch diff so later rounds also verify earlier fixes held.
- Fold findings in as normal numbered tasks, citing the finding's file:line and severity under `Additional context:`.

**Acceptance Criteria In Scope:**

- [AC-N](#ac-N)

**Watch Outs / Decisions:**

- Round continuation is the user's call — the yield bar informs, never automates.
- This phase is distinct from any in-line review `/devenv-commit` performs; do not merge them.

**Deliverables:**

- Approved findings encoded as review-round tasks and fixed.
- Recorded yield summary and convergence decision per round.

**Tasks:**

- [ ] **4.1 [M] Review round 1 — adversarial review of the cumulative diff per the plan-encoded review protocol; record yield + convergence decision**
  - Additional context: Fold approved findings in below as `4.2`, `4.3`, … tasks; record rejected findings (with reason) in the round summary. Later rounds repeat this pattern with new task numbers; the round number lives in the title. If this phase records user-run execution mode, stop at this task and refer the round to the user instead of dispatching.

---

### Phase N — Cleanup & docs (always last)

**Goal:** Final cleanup and documentation for the implemented scope.

**End State:** Throwaway scaffolding is removed, docs are updated, and coverage remains stable.

**Suggested Strategies:**

- Complete AC verification before removing DEVENV markers.
- Keep cleanup scoped to artifacts introduced by this plan.

**Acceptance Criteria In Scope:**

- [AC-1](#ac-1)
- [AC-2](#ac-2)

**Watch Outs / Decisions:**

- Ensure AC verification happens before removing evidence comments or temporary markers.

**Deliverables:**

- Final AC verification outcomes are recorded.
- DEVENV markers introduced by this plan are removed.
- User-facing docs and inline docs are updated.

**Tasks:**

- [ ] **N.1 [S] Remove scaffolding tests no longer needed**
- [ ] **N.2 [S] Remove all DEVENV markers** *(if any were added during this plan — `devenv-marker-check .` must pass with zero markers)*
- [ ] **N.3 [S] Update README / changelog / inline docs**
- [ ] **N.4 [S] Verify coverage has not regressed**
- [ ] **N.5 [S] Final AC Review and check-off** — scan for `[AC-N]` DEVENV comments in code (`grep -rn "\[AC-" .`); for each acceptance criterion, verify against current code and tests; run `markdown-plan-complete-ac AC-N... [<plan_file>]` for each criterion that is objectively verifiable (test passes, behaviour observable); present any requiring human judgment for the user to confirm. **This is the final task in the plan.**

---

## Appendix *(optional unless required by source complexity)*

### Deep Context for Pairing *(optional)*

Optional supplemental context for complex or high-risk plans. Keep this
section concise (roughly 10-25 lines) so it remains an appendix, not a second
plan.

Appendix is required when the plan is derived from an upstream design artifact
(design doc, RFC, Blueprint, Redesign doc, or equivalent issue comment) and the
implementation is medium/high complexity or risk. In that case, summarize the
important design context directly in the appendix, do not rely on links alone.
If the same context already appears elsewhere in the plan, do not repeat it here — link back instead.

Complexity triggers (appendix required when source is design-derived and either condition holds):

- Any **1** high-complexity trigger is true, or
- Any **2** medium-complexity triggers are true.

High-complexity triggers:

- Cross-component or cross-repo coordination with ordering constraints.
- Data model or contract changes that require migration/compatibility handling.
- Security/compliance constraints materially shaping implementation.
- Rollout/operational risk requiring staged deployment, fallback, or backfill strategy.

Medium-complexity triggers:

- Three or more phases with non-trivial dependencies.
- Multiple external integrations or interface boundaries affected.
- Significant old/new-code coexistence requiring transition strategy.
- Performance/SLO constraints that influence architecture or sequencing.
- More than one major design alternative rejected for explicit reasons.

Recommended contents:

- **System mental model:** 3-6 bullets describing key moving parts and control/data flow.
- **Invariants and contracts:** non-negotiable behaviour boundaries.
- **Decision log (short):** key choices and rejected alternatives with one-line reasons.
- **Known unknowns:** assumptions to validate during implementation.
- **Canonical references:** links to source files/issues/docs that answer likely pairing questions.
- **Upstream design summary (required when applicable):** key design decisions,
  constraints/invariants, interface contracts, migration/rollout implications,
  and explicitly rejected alternatives that shape implementation choices.

---

## Pending Questions *(optional)*

Use only for unresolved plan-level questions that materially affect execution.
Task- or phase-specific questions should live inline under the relevant task or
phase as `[QUESTION] ...` bullets.

- [QUESTION] <General plan or approach question that is still unresolved>

---

## Reference Information

**Key files to understand before implementing:**

| File | Relevance |
|---|---|
| `<workspace-root-relative/path/File.cs>` | <Why this file matters; what to study; what pattern to follow.> |
| `<workspace-root-relative/path/Other.cs>` | <Relevance.> |

**Related links:**

- <issue, design doc, related PR, external spec, etc.>
- <Link>

**Upstream artifacts (if any):**

- <Grooming artifact link>
- <Design discussion / research / blueprint / roadmap artifact link>

**Coordination context (optional when this plan is one slice of a larger groomed attack plan):**

- Parent grooming issue/artifact: <link>
- Slice issue type: <Feature|Fix|Task>
- Slice independent production target: <one-line statement>
```

## Notes on filling it in

- **Title** — name the outcome, not the activity. "Add a retry policy" beats "Work on the service".
- **Opening paragraph** — assume the reader has zero prior context.
- **Goals and Acceptance Criteria** — this is the first section a human should be able to use to understand the intended end state and scope boundaries.
- **Acceptance criteria anchors** — define each AC with an explicit anchor (`<a id="ac-N"></a>`) and link to those anchors everywhere else (`[AC-N](#ac-N)`). Avoid plain-text references like "AC-2" without a link.
- **Context and Orientation** — write this so it still helps a human who never reads past it. Aim for concise depth (usually 2-4 sentences per subsection) and repo-specific details over generic phrasing.
- **Phase TOC** — keep it concise and place it directly before `## Phases` so users can jump between phases quickly.
- **Phases** — this is the human-oriented breakdown and execution surface. Include tasks directly under each phase so readers do not need to jump to a separate task-list section. Prefer at least two concrete strategy bullets and two concrete deliverables per phase when scope allows.
- **Phase Notes** — per-phase, reproduction-grade execution knowledge: how the work is or will be implemented where the how is non-obvious (chosen approaches and why alternatives fail, pathways, gotchas, precedents). Governed by two tests: the **reproduction test** (would someone redoing this work from scratch — a fork, a re-plan, a redo after revert — need this to reproduce the outcome?) and the **currency test** (every sentence still true the day the plan completes — present-tense state, never edit dates, run-scoped test/build/coverage counts, or per-run narration; those belong in the phase handback). Scope is phase- and task-specific: the `## Appendix` stays plan-level (upstream design context, plan-wide contracts and constraints), `## Pending Questions` stays plan-level unresolved questions. Planners seed it; execution skills add to and rewrite it in place as discovery lands — current state, never appended history. Documentation follows the same ride-with-the-change rule as tests: a task touching a documented surface carries its `Docs:` update in the same phase; the final docs/cleanup phase polishes and integrates, never writes first-time docs for landed changes (see the phase-rules documentation doctrine).
- **Decision placement** — unresolved execution decisions should appear in both places: phase-level under **Watch Outs / Decisions** and task-level as `decision:` metadata on the earliest affected task.
- **Pending questions** — resolve as many as possible during planning. Keep unresolved items only for implementation-level details or explicit user-requested deferral.
- **Question placement** — phase/task-specific unresolved questions stay inline as `[QUESTION] ...`; `## Pending Questions` is only for plan-level unresolved items.
- **Tasks per phase** — prefer a condensed list (typically 3-6 tasks per phase). If a phase needs more, split the phase or keep task context concise.
- **Appendix** — optional for straightforward work. Required for medium/high-complexity plans derived from upstream design artifacts; summarize the important design context directly (decisions, constraints, contracts, migration notes, rejected alternatives), then link references.
- **Appendix complexity trigger** — treat appendix as required when design-derived work hits the threshold: any 1 high-complexity trigger or any 2 medium-complexity triggers.
- **Prerequisites** — optional; between `## Context and Orientation` and `## Phase TOC`. What the plan needs from outside, never what one of its own tasks needs from another (`depends on`). The entries are no tasks: they have no number, do not count in the progress, and ticking one does not end an approval. `agent-start` holds a delegate worker back while an entry is not ticked, or is ticked without `met:`.
- **Pending Questions** — optional. Place it immediately above `## Reference Information`. Use it only for unresolved plan-level questions; keep task- and phase-local questions inline as `[QUESTION]` bullets where they belong.
- **Phase boundaries** — under `phase-green`, each phase must end committable; if a phase can't, split it. Under `milestone-green`, milestone phases must end committable and intermediate phases must carry only declared red work per the plan's red-test register.
- **Task headers** — bold, with size label, optional inline `(additional context)` link.
- **Step-first tasks** — each task line should be a concrete step. Include `Files:` for execution-facing plans by default; include `decision:` and `depends on` only when needed. Keep additional context directly under each task.
- **Reference table** — prefer a "key files" table with a relevance column over a flat link list. Add a separate **Related links** sub-list for issues/docs/PRs.
- **Upstream artifacts** — when a grooming/design/research/blueprint/roadmap artifact exists, include explicit links in the `Upstream artifacts` block.
- **Planning-repo header key** — set `planning_repo: <owner>/<planning-repo>` in the `DEVENV_ARTIFACT_V1` header whenever this plan descends from a governed hierarchy (roadmap step, grooming attack-plan row, epic child): the planning repo is project-dependent and the header key is the durable back-link (see the [Artifact Identity Convention](../../_conventions.md#artifact-identity-convention)). Set `none` (or omit) for ungoverned standalone work.
- **Target-repos header key** — set `target_repos:` to the repositories execution may write to, as a comma-separated list of `owner/repo`. It repeats the **Target repo** line in a form tools can read (see the [Artifact Identity Convention](../../_conventions.md#artifact-identity-convention)).
- **Coordination context** — when this plan is one slice of a larger groomed issue attack plan, fill the coordination fields (parent grooming artifact, slice type, independent target statement).
- **No Revision History section, no dated provenance annotations** — plans are living documents describing current state; revision history is never created. Superseded tasks and criteria are deleted clean (git holds what was there; a significant why is stated as current-state rationale in phase decisions or `## Appendix` — plans never produce ADRs). Never write "(revised <date>)", "(resolved <date>)", "(user direction, <date>)", or similar into decision/question/AC text — decisions are stated as what is now true; the grooming artifact holds decision lineage and the conversation holds who decided and when.
- **Section heading case** — Title Case for `## Phase TOC`, `## Phases`, `## Reference Information`, etc.
