---
name: devenv-plan
description: 'Create a structured Plan.md for a user story, task, GitHub-style issue, spec/RFC/design doc, or any multi-step objective planned for later execution (code by default; also docs, mechanical file work, runbooks). USE WHEN the user says "create a plan", "plan this story", "break this task into phases", "plan from this spec", "convert this issue into a plan", or hands off an issue/story/spec to be implemented. Also USE WHEN asked for a "micro plan" or "simple plan". Interviews when needed, scans repo conventions, drafts phased atomic tasks with a declared verification approach, gets approval, writes the file to the target repo''s .local-artifacts/ folder, and offers to publish it as an issue artifact comment. For complex code work it offers a plan-encoded Review phase. DO NOT USE for ad-hoc coding tasks where no plan file is wanted, for pure research/Q&A, or for editing an existing plan (just edit the file). To execute immediately under delegation, prefer /devenv-delegate''s one-step intake.'
argument-hint: '[issue-number[:doc_id] | path-to-story | freeform description]'
user-invocable: true
---

# Plan

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well. The preparation is steps 1 to 3, a draft with the first interview questions in it, and the report; the interview happens when the user is in the session. Save the outline, and later the plan, as a [draft](../common/references/worker-contract.md#documents) before you ask about it. The user approves the outline, the plan and the agenda in the session, or from the orchestrator when you [ask for it](../common/references/worker-contract.md#approvals). The commission covers posting the approved plan to its ticket (step 9), so do not ask for that again; the lint gate still applies. A code plan takes the run's [standard answers](#4-interview-the-user) instead of asking for them. Make the offer of step 11 before you report `done`, even when the user seems finished: without a recorded approval the orchestrator cannot start the plan. In an orchestrated run it has [other choices](#choices-in-an-orchestrated-run). If the user is not in the session then, ask with `approve-agenda` and the table in the report. The user can also [approve in advance](#approval-in-advance). Put the outcome (approved, declined, or not asked and why) in the report's result. Do not offer to delete the local file: the delegate run needs it.

Produce a phased, committable plan that gives a human or another AI enough context to execute a user story or task collaboratively. The plan is human-first: goals and orientation first, phase guidance second, detailed task tracking third.

## When to Use

Trigger phrases:

- "create a plan" / "write a plan"
- "plan this story" / "plan out this work"
- "break this task into phases" / "break down this work"
- "plan from this spec" / "convert this issue into a plan"
- An issue URL or number is handed off with intent to implement
- A pasted user story / specifications blob / complete spec with intent to implement
- "micro plan" / "simple plan" for a small standalone piece of work (routes to the [micro-plan lane](#4e-micro-plan-lane-standalone-small-deliverables))

Do **not** use for:

- Quick coding tasks where no plan file is desired
- Small work to execute immediately under delegation — `/devenv-delegate`'s micro commission materializes the minimal ledger in one step; this lane's micro plan is for when the plan itself is the deliverable (persistence, later refinement, issue attachment)
- Pure research / Q&A
- Editing an existing plan (edit the file in place). One exception: "approve the agenda of this plan" runs only [step 11](#11-offer-to-approve-the-agenda-now-when-phases-are-for-delegation) on the existing file and writes no new plan
- Epic-scale work spanning multiple components — use [`/devenv-create-blueprint`](../devenv-create-blueprint/SKILL.md) + [`/devenv-create-roadmap`](../devenv-create-roadmap/SKILL.md) first; each roadmap step then gets its own plan

If the primary upstream artifact is a design artifact (see [`/devenv-design`](../devenv-design/SKILL.md)) or research output and there is no grooming artifact yet, route through [`/devenv-groom`](../devenv-groom/SKILL.md) first (unless the user explicitly asks to bypass grooming).

Exception: direct-plan mode is valid when the user intentionally wants to create a plan without grooming (for example from thin-air context, mixed pasted notes, unclassified artifacts, or a complete spec/RFC/design doc). In this mode, the skill disambiguates from user input and available sources.

## Inputs the Skill Collects

1. **Source material** (one or more of):

- Issue (number or URL) — fetch with `issue-get` and `issue-comment-list`; use both the issue body and comments as source material
- Pasted user story / specifications text
- Complete spec / RFC / design doc / issue body
- Linked design docs or files in `planning.*` repos
- Recipe document — a how-to template that determines the objective and supplies or informs most of the plan's steps (see the recipe recognition rule below)

2. **Related code** — read-only exploration via the `Explore` subagent
3. **Repo conventions** — `copilot/copilot-instructions.md`, `copilot/copilot-rules.md`, `AGENTS.md`, and any `planning.*` repo in the workspace
4. **Acceptance criteria, scope boundaries, non-goals, risks** — gathered via interview

Source precedence rule:

- Side-stream artifacts (design discussion docs, research output, copied text, issue comments, and other upstream artifacts) may be present with or without grooming. They are additional informational inputs and do not direct plan scope.
- If a grooming artifact exists for this work, it is the directing source for plan scope, slice boundaries, and coordination context.
- If no grooming artifact exists, the plan skill disambiguates scope from user-provided context and confirmation gates, using side-stream artifacts as supporting evidence.

**Recipe recognition rule.** A source document is a **recipe** when any of these signals holds:

1. the document claims to be a recipe (self-claim),
2. the user says it is a recipe (user statement),
3. the user hands it over as plan input and context makes it implicit (implicit handoff — the planner may confirm), or
4. the user directs the planner to one by prose — "use recipe XYZ in the copilot knowledge repo" (prose pointer; the planner locates the document, reads it, and confirms the identification with the user before treating it as the recipe).

A recognized recipe is a strong input, not a governing artifact: it determines the objective and supplies or informs most steps, while the planner remains the authority — resolving any ambiguity, and ratifying the recipe's steps as drafted tasks (never pre-ticked checkboxes). Where recipe-ness itself is ambiguous, resolve by question, not assumption. Official recipes will eventually live in the copilot knowledge repo; until then this rule is the operative definition.

## Procedure

**External knowledge lookup (apply the [Knowledge & Engineering-Pattern Lookup Protocol](../common/references/knowledge-lookup-protocol.md) — consult intensity):** while drafting phases and tasks, consult copilot knowledge (org implementation specifics) and the engineering standards (canonical import at `~/.copilot/engineering`) so plans declare which patterns and practices each phase applies, citing sources.

### Event signal

At plan approval (file written / artifact published), signal `workflow-signal _on_end_planning <issue-number>` — a visible side effect of this already-approved boundary; state the signal in your normal output (one line). See the [event-signal convention](../_conventions.md#skill-event-signals).

### 1. Identify inputs and target repo

- Determine which repo the plan applies to (the plan file is written to **that** repo's `.local-artifacts/` folder, not necessarily the current workspace root). **A coding plan targets exactly one repo — the default, no confirmation exception.** Writing to any additional repo requires explicit, loudly-obvious permission at the interview (see the cross-repo deviation gate below). Cross-repo coding work follows the standard shape: one grooming artifact coordinating the work, plus one plan per repo — the user may deliberately attach multiple plans to one issue, which is their prerogative; either way the plan-per-repo shape is unchanged. For mechanical cross-repo objectives (updating many repos with new files plus follow-ups), the plan declares its target repo set up front — that set becomes the agreed change-scope for execution; feature delivery spanning multiple components still routes through blueprint/roadmap first.
- **Cross-repo deviation gate (coding plans — hard stop):** if the drafted `Files:` or phase scope for a code objective spans more than one repository, do **not** treat that as ambient detail. Ask one dedicated question naming every repository the plan writes to, even when the set seems obvious from the issue — the user must explicitly choose either (a) split into per-repo plans (the default shape) or (b) proceed with this single cross-repo plan. Multi-repo visibility in an artifact (issue ACs, a grooming row, a phase title, or `Files:` lists) is not permission: each layer approving an artifact that happens to mention a second repo has never settled this question. Only the user's explicit answer does. This gate is specific to **coding** plans — docs objectives, mechanical file work across a declared repo set, and skills with their own multi-repo mandates (research, unplanned ad-hoc work) are out of its scope.
- If a issue number/URL is provided, fetch the issue body and all comments. Treat comments as first-class source material; design docs often live there. Capture the issue number for later.
- Capture any pasted story / linked docs, and any recipe document (pasted text, file path, or prose pointer — see the recipe recognition rule above; for a prose pointer, locate and read the document, then confirm the identification with the user).
- Classify the objective type: **code** (default), **docs**, **mechanical file work**, **ops/runbook**, or **mixed**. This drives the verification declaration (step 4).

### 2. Scan repo conventions (always)

Read, in this order, if present:

- `<target-repo>/copilot/copilot-instructions.md`
- `<target-repo>/copilot/copilot-rules.md`
- `<target-repo>/AGENTS.md`
- Any `planning.*` repo in the workspace that may contain related context

### 2.1 Classify component type and load context only when needed

Before exploring code, classify the target's component type per the knowledge repo's orchestration file. Resolve the knowledge repo location from `devenv.config` `[copilot]` (`knowledge_repo`, `knowledge_subpath`) and read `orchestration.md` at its content root: classify per its Component taxonomy section, route from the current planning decision per its Read routing section, and load only the files the routing names.

If the knowledge repo or `orchestration.md` is absent, continue using general repository and plan conventions and note that specialized org context is pending.

### 3. Explore related code (read-only)

Use the `Explore` subagent (or `search_subagent`) to find existing modules, tests, and patterns the plan must respect. Do not edit anything in this step.

### 4. Interview the user

Use `vscode_askQuestions` to confirm/fill gaps. Every interview in this skill follows the shared [referenced-material rule](../_conventions.md#direct-query-style-questions-and-selections): any question that rules on drafted material — AC candidates, the phase outline, trade-off sets — presents that material in chat, fully formatted and labeled, immediately before the ask. A question tool invocation with nothing visible above it is a defect: the user cannot rule on content they were never shown. Always cover:

**Recipe basis (when a recipe was recognized).** The recipe forms the basis of this interview — objective and steps are clarified from the outset, and the interview runs *only if necessary*: when the recipe leaves ambiguity, gaps, or contradictions, resolve them with the recipe as the basis; when it resolves objective and steps without ambiguity, proceed directly to drafting the phase structure. The interview is compressed, never the gates: the phase-structure approval (below) is always presented and approved before any task detail is written.

- Acceptance criteria — **infer these from the goals, scope, and codebase context rather than asking the user to define them directly.** Draft a candidate list, present it in chat labeled AC-1, AC-2, … each marked `*(explicit)*` if it was stated directly in the input or `*(inferred)*` if you deduced it from goals, "must"/"should" language, or domain context — then ask via the structured query, referencing the labels. The user is better positioned to recognise a good AC than to produce one from scratch.
- Scope boundaries and explicit non-goals
- Known risks / unknowns
- Decision points / pending questions — try to resolve as many as possible during planning. Leave questions pending only when they are implementation-level details or the user explicitly asks to defer.
- Target repo path (confirm). For coding plans this is a one-repo fact plus the [cross-repo deviation gate](#1-identify-inputs-and-target-repo) when scope spans repos — never skipped as "obvious from the issue"; for multi-repo mechanical objectives confirm the declared repo set
- Any preferred phase breakdown or constraints
- Whether throwaway scaffolding tests are expected (code declaration; for non-code declarations, what temporary scaffolding — if any — is acceptable)
- **Documentation placement (when the plan touches documented surfaces — public APIs, tool flags, config formats, user-facing behavior, `docs/` guides).** Present the placement in the phase-outline confirmation, not just phase names: which phases carry first-time `Docs:` updates for the surfaces they change, and what genuinely-late content (cross-phase integration docs, stale sweeps) the final phase keeps. Full deferral of first-time docs to the final phase is a doctrine deviation the user must explicitly approve — surface it as such, never bury it (see the [documentation doctrine](./references/phase-rules.md#documentation-doctrine-surface-docs-ride-with-the-change)).

Once the above is gathered, **draft the phase structure — names and one-line deliverable descriptions only — plus the verification declaration, and discuss both before writing any task details.** Phase objectives and the verification approach should be agreed before the task list is written; tasks do not need to be discussed in detail. Present the phase outline like:

> *"Here's how I'd divide this work:*
>
> - *Phase 1 — Discovery & test scaffolding: read existing code, inspect existing coverage, add/adjust tests only where needed to lock current observable behaviour (including stub/default behaviour where applicable), and end fully green*
> - *Phase 2 — Contracts & boundaries: define or tighten interfaces, request/response shapes, message schemas, extension points, or other contracts that later phases implement against; use temporary coverage exclusions only when unavoidable and always pair them with FIXME:DEVENV[plan-key]: markers*
> - *Phase 3 — [Name]: [deliverable]*
>   - *Phase N-1 — Review (only when the plan-encoded review offer is accepted): adversarial review of the phases' code via /devenv-review plan-encoded mode; approved findings fold back in as tasks; rounds repeat until the yield bar converges. For large plans (≥ 5 delivery phases or ≥ 3 subsystems) incremental interim review phases may join it — delta reviews after chosen anchors, terminal round stays cumulative*
> - *Phase N — Cleanup & docs: remove scaffolding, docs integration (polish, cross-phase overview, stale sweep — first-time docs for landed changes live in the phases that landed them per the [documentation doctrine](./references/phase-rules.md#documentation-doctrine-surface-docs-ride-with-the-change)), verify coverage*>
> *Verification: code (default) — tests pass, coverage ≥ baseline, build green. For non-code objectives, propose the instrument here (docs: lint + link-check + consistency pass; mechanical: script exit 0 + counts + spot-check diff; runbook: per-stage checks + rollback path) — it must be deterministic, observable, runnable at phase end.*>
> *Docs placement (when documented surfaces change): name which phases carry first-time `Docs:` updates for the surfaces they change, and what the final phase keeps (integration, polish, stale sweep). Full deferral of first-time docs to the final phase is a doctrine deviation the user approves explicitly.*>
> *Does this structure make sense for what you're building? Any phases to merge, split, or reorder before I fill in the tasks?"*
Present the final confirmation question via the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections): the outline itself (phases + verification line) goes in chat as referenced material, then the choice — structure approved as-is / merge-split-or-reorder (freeform: name the changes) / split Phase N into sub-steps — via `vscode_askQuestions`. Prose follow-up remains open for reshaping the structure conversationally before deciding.

**Green-policy question (code plans — always asked, phase-green recommended).** Still in the same interview: *"Green policy: every phase ends green and PR-ready — or milestone-green, where named checkpoint phases end green and intermediate phases may carry declared red work (TDD reds and contract tests that close in a later phase)? Reviews/PRs then concentrate at milestone phases."* Phase-green is the default and correct for most work; offer milestone-green when the work genuinely spans phases with contract-first or TDD-across-boundary shape. The answer stamps the `**Verification**` line as `code (phase-green)` or `code (milestone-green)` (with milestone phases named).

**Commit-alignment question (code plans — always asked; `commit-aligned` default).** Still in the same interview, right after green policy: *"Commit alignment: declare commit points — tasks that close intended commit units carry a `commit:` bullet, and task composition concentrates related changes into individually mergeable units? — or commit-free, leaving granularity to `/devenv-commit`'s judgment on the finished diff?"* `commit-aligned` is the default: individually mergeable is already required under rebase merges ([Commit Conventions](../../../docs/Commit-Conventions.md)), so declaring points surfaces an existing obligation earlier, at planning time where unit boundaries are best known. Offer `commit-free` when the user prefers post-hoc granularity judgment. Non-code plans may declare either — offer the question only when the objective is naturally chunked (a doc set landing in stages, runbook phases). The answer stamps the header's `commit_alignment:` field as `commit-aligned` or `commit-free`; under `commit-aligned`, draft tasks so each declared unit compiles and passes its gates standalone (see [task-format.md](./references/task-format.md) § `commit:` bullet and [phase-rules.md](./references/phase-rules.md) § Commit points and green policy).

**Standard answers in an orchestrated run (code plans).** A plan worker does not ask the green-policy question, the commit-alignment question or the [review offer](#4c-plan-encoded-review-offer-code-plans--always-offered). It takes the run's planning standard: **phase-green, `commit-aligned`, and an AI-autonomous Review phase immediately before Cleanup & docs**, unless its commission names something else. It asks one of them only when this plan needs another answer, for example contract tests that close in a later phase, or a plan large enough for interim reviews, and then says why. The outline names the three choices in one line, and the user approves or changes them there.

Do **not** propose Phase 1 as "add failing tests for new behaviour" or any equivalent wording when the plan is phase-green — a phase proposal is invalid unless each phase is independently committable — its declared verification gates pass and the phase has a clear standalone deliverable (for code plans: tests pass, coverage does not regress). Under `milestone-green`, intermediate phases may describe declared-red deliverables per the plan's red-test register (see phase-rules.md, Code regimes).

Bias toward defining important contracts early, before broad implementation begins. For medium/large work, initial phases should usually lock down the core interfaces, API shapes, message contracts, plugin seams, or persistence boundaries that the rest of the plan depends on. This improves shared understanding and exposes design problems earlier.

Wait for explicit approval of the phase structure before proceeding to draft tasks.

### 4a. Optional pressure-test pass (user-gated)

After phase-structure approval and before drafting detailed tasks, offer an optional pressure-test pass using [pressure-test-protocol.md](../common/references/pressure-test-protocol.md).

- Use this when the plan has high-impact contract decisions, brittle sequencing, or unresolved high-blast-radius assumptions.
- Never run automatically; proceed only on explicit user consent.
- Keep it bounded to at most two passes per draft state.
- If the pass exposes risks that should be revisited during execution, translate them into explicit pressure-test tasks or checkpoints in the plan at the cheapest useful phase boundary.
- If findings expose broader architecture drift instead of plan-local fixes, route to [`/devenv-groom`](../devenv-groom/SKILL.md) before continuing this skill.

### 4b. Scale/risk redivision gate

Before drafting detailed tasks, check whether the proposed plan is too large or risky for a single implementation issue.

Re-division signals:

- Multiple repos/components are required before any value can ship.
- The work does not split into independently deliverable production slices.
- Phase count or dependency density suggests high coordination risk.
- The user states uncertainty and high implementation risk for one combined plan.

If triggered, propose redivision through grooming and provide a copyable markdown handoff block the user can paste into `/devenv-groom` — the new-session handoff block under the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md), with its owed-obligations line:

```markdown
## Grooming Redivision Request

Current planning context indicates this should be split into multiple independently deliverable issues.

- Source issue/plan: <issue number or plan path>
- Target area: <component/repo scope>
- Why split: <risk/size/dependency summary>

Suggested split axes:
- Repo/component boundaries
- Feature vs Fix vs Task issue type
- Independent production deliverables

Please produce a grooming attack plan with proposed issues including:
- issue type (Feature/Fix/Task)
- repo
- size (S/M/L)
- independent production target statement
- expected plan artifact per issue

After grooming updates the upstream artifact, return with:
- grooming artifact location
- selected issue slice to plan now

Owed obligations: <what the stop protocol or another contract still requires, or "none">
```

After grooming returns an updated upstream artifact, use it to reshape this plan into a smaller, focused plan for one selected issue slice.

Do not continue detailed task generation while redivision is unresolved.

### 4c. Plan-encoded review offer (code plans — always offered)

For code plans, always offer to encode a dedicated **Review** phase into the plan; the user decides per plan. Ask via `vscode_askQuestions` (add Review phase / skip; if adding, a second question — **execution mode**: AI-autonomous / user-run). On acceptance:

- **Placement:** the Review phase sits immediately before Cleanup & docs — Cleanup remains the last phase.
- **Execution mode** (recorded in the Review phase's prose so the executor reads it at kickoff): **AI-autonomous** — the executing session dispatches the review subagent per the protocol (the default and today's shape). **User-run** — each round is executed by the user: the implementor **stops at every round task and refers it to the user** rather than dispatching (the research encoding's `owner: User` shape; here a preference, not a safety wall — review is read-only). On referral the user chooses: run the round themselves (e.g. [`/devenv-review`](../devenv-review/SKILL.md) in another session), direct this session to dispatch the subagent after all, or skip — their option governs; the referral is a stop, not a prohibition.
- **Default tasks:** run the adversarial review round (cumulative branch diff) → present findings and fold user-approved ones in as tasks (Blockers, Concerns, Missing tests; see [`/devenv-review`](../devenv-review/SKILL.md) plan-encoded mode and the shared [plan-encoded review protocol](../common/references/plan-encoded-review.md)) → fix the approved findings → convergence gate. Task wording is invocation-neutral: whichever session executes the round (executor, or a direct `/devenv-review` run) follows the protocol — the task never names a skill invocation as its method.
- **Convergence gate:** continue rounds while a round yields any Blocker or ≥ 5 Concerns (findings the user explicitly rejected at fold-in are excluded from the count); the cycle converges at 0 Blockers and ≤ 4 Concerns. The phase records the yield summary and the convergence decision; Cleanup never starts before the Review phase is converged or the user explicitly closes it.
- **Incremental reviews (large plans — offered, never imposed):** when the plan crosses the size bar — **≥ 5 delivery phases, or the work spans ≥ 3 subsystems** (a deterministic trigger read from plan shape; never an LOC estimate) — extend the offer with dedicated **interim Review phases**, each reviewing the delta since the previous review's close, before the terminal cumulative round. Ask via `vscode_askQuestions` which anchors to use (suggested default: immediately after a Contracts & boundaries phase — contract mistakes compound — plus any phase the rest of the plan builds on; the user may accept, pick others, or decline). Placement is the user's decision; interim phases record their delta scope in their prose so the executor resolves the diff target per the shared protocol. Below the bar the incremental offer is not made — but the user can request interim review phases at any time; inserting one mid-execution is a structural plan revision (`/devenv-refine-plan`).
- **Separate from in-line review:** this phase is a deliberate, plan-encoded adversarial pass with its own cycle — distinct from any in-line reviews `/devenv-commit` performs before committing.
- The Review phase's committable deliverable is the fixes from approved findings plus the recorded convergence decision; the plan's declared code gates still apply to those fixes.

### 4d. Research-task encoding (feasibility-shaped unknowns — offered)

When an interview answer would rest on an **empirical unknown** — "can we do X at all?", "what's actually true about Y?" — offer to encode it as a research task instead of a guess or an open question. Ask via `vscode_askQuestions` (add research task / leave as open question / resolve by assumption). Scope rule: feasibility-shaped questions only — preference or approach choices route to `/devenv-design`'s existing round trip, not research. Cap research tasks at 2–3 per plan; more than that is a grooming signal (the scope needs research before planning).

Encoded shape:

- `- [ ] **N.M [S|M] Research: <question>**` with `owner: User` — the research session runs in a **separate chat**, user-supervised (`/devenv-research` is empowered: destructive-class experiments, code modification with just-in-time permission), and the executor stops at this task and hands back rather than attempting it inline. **Dispatching a research subagent is not a shortcut around this:** research is not read-only computation, so the plan-encoded review asymmetry does not have a dispatch-safe lane here — just-in-time consent needs the user present to grant it, and a stateless subagent has no one to ask. The executor stops and hands back; the user decides whether to run the session themselves or route it elsewhere.
- At the stop, the executor emits a copyable markdown handoff block the user can paste into a fresh `/devenv-research` invocation (same shape grooming's research handoff uses; the new-session handoff block under the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md), with its owed-obligations line):

  ```markdown
  ## Research Handoff — <topic>

  - **Question:** <the empirical unknown from the task line, stated so a fresh session can act on it>
  - **Why it matters:** <which plan tasks/decisions this unblocks — the `depends on N.M` consumers>
  - **Constraints:** <what's fixed — stack, performance envelope, compatibility>
  - **Return route:** bring the findings doc back to this plan via `/devenv-refine-plan <plan-path>` — the answer folds in and resolves the open question
  - **Owed obligations:** <what the stop protocol or another contract still requires, or "none">
  ```

  The asymmetry with plan-encoded review is deliberate: review is read-only computation (safe to dispatch); research needs a user present.
- `Additional context:` carries the return route — findings land in the research doc, then `/devenv-refine-plan` folds the answer back into this plan (resolving the open question that spawned it).
- Downstream tasks that depended on the unknown get `depends on N.M` so the DAG shows the research task is load-bearing.

### 4d-2. Live-environment awareness (consult offered)

Stay alert for work that touches live environments or infrastructure problems — a failing deployment, drifted infrastructure, an environment the plan must change or depend on — and for steps that need devops knowledge or that ops memory should hold. The routing factors and the two invocation modes live in the shared [live-environment routing protocol](../common/references/live-env-routing.md). When an interview answer rests on an unknown about live state or on devops practice, offer to ask `/devenv-operate` in **consult** mode (read-only: diagnosis and recommendations, never mutation) the way research or design sessions are offered — via `vscode_askQuestions` (add consult task / leave as open question / resolve by assumption).

- Encoded shape: `- [ ] **N.M [S|M] Consult: <question>**` with `owner: User` — the session runs in a **separate chat**, user-supervised, and the executor stops at this task and hands back. It counts against the same 2–3 cap as research tasks.
- The stop emits a copyable handoff block under the routing protocol's [handoff shape](../common/references/live-env-routing.md#handoff-shape) (mode: consult; return route: findings come back through `/devenv-refine-plan`).
- Never encode a task that expects *planning* to read or mutate a live environment itself; planning stays read-only over the repo, and live reads happen in the consult.

### 4e. Micro-plan lane (standalone small deliverables)

A degenerate form of this skill for work small enough that the full ceremony exceeds the work itself, but where a durable plan artifact is still wanted. Definition — the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) triplet, verbatim: **one concern, one sitting, observable check**. This lane, delegate's micro commission, and the incidental micro-fix lane are one family: one definition, three consumers.

Micro plan shape (hard caps):

- **Single phase** (hard cap) and at most **one atomic AC** — one checkable statement; a count-1 AC with smuggled sub-conditions does not qualify.
- **Zero-AC floor** — a micro plan may carry zero ACs only if the verification line fully substitutes for the AC ("script exits 0, diff matches expectation" *is* the acceptance statement) — the same floor as delegate's materialization ("acceptance = task completion conditions + tests pass"), never a weaker form. ACs absent because the goal is *underspecified* is not micro — clarify first. The delegation hand-off mapping: a single atomic AC approximates the aggregate of the ad-hoc materialization's task-completion conditions; at the zero-AC floor the verification line *is* the acceptance, exactly as in delegate's minimal ledger.
- 2–4 condensed task steps (step entries, not full phase scaffolding); single repo; small file set.

Lane selection — classify silently, confirm explicitly:

- **No universal lane gate.** Full-lane behavior is unchanged when micro is not proposed. When the sizing signals say micro, interrupt once with a one-line sizing statement ("Micro lane: one concern, one sitting, observable check `X` — confirm?") and proceed only on explicit confirmation. When in doubt, full plan — the misclassification risk is asymmetric (false micro silently skips AC inference; false full costs a few questions).
- **Language:** "micro plan" / "simple plan" is a directive — it names the plan form and forces the micro proposal. "Simple task" / "this should be simple" characterizes the *work*, not the form — leaning signal only, still judged against the work's nature.
- **Provenance signals** (leaning, never hard gates): an issue attached leans full lane (issue context carries AC/scope weight); ad-hoc origin without an issue leans micro; an **active plan execution in scope** turns the micro proposal into a redirect proposal to [`/devenv-refine-plan`](../devenv-refine-plan/SKILL.md) — extend the live ledger rather than spawning a sibling plan file. An upstream governed artifact (grooming/blueprint/spec) present means never micro.
- **Unsmuggled impact** — nothing public-API, data-shape, or security-flavored dressed in mechanical wording; such work is not micro regardless of size.

What collapses vs. survives (ceremony collapses; the ledger does not):

| Collapses | Survives (degenerate form) |
|---|---|
| Green-policy question (single phase is trivially phase-green) | AC read-back — the one AC, restated for confirmation |
| Pressure-test offer (4a) | Target-repo confirmation |
| Scale/risk redivision gate (4b — micro is already at the floor) | Phase-structure approval — the 1-phase outline, confirmed |
| Plan-encoded review offer (4c) and research-task encoding (4d) | Verification declaration — deterministic and observable; it *is* the observable check |
| Full code exploration and full conventions scan (light touch: skim the files in scope) | DEVENV marker policy and all approval gates |
| Issue-artifact publication offer (nothing to publish to by default) | File write + `next-id` naming |

- **The wall survives:** if drafting reveals a second concern, a contract decision, or plan-shaped scope, stop and offer conversion to a full plan. The lane is a door, not a lock; misclassification is recoverable in the cheap direction.
- **Delegation boundary:** this lane's value is when the plan is the *deliverable* (persistence, later refinement, issue attachment). If the user intends to execute immediately under delegation, delegate's micro commission materializes the minimal ledger in one step — skip this lane. A micro plan that *does* feed delegation routes as a standard (tiny) commission when it carries tasks beyond minimal grade; one that collapses to minimal grade (1 task, verification line only) is the micro commission's ledger directly.
- **Naming:** follow step 7 with the no-issue base name — `Plan-<topic>-001.md` via `next-id --pattern 'Plan-<topic>-{N}.md'` (topic = a short stable slug for the concern).
- **Event signal:** with no associated issue, skip `_on_end_planning` (no issue number exists to pass).
- **Phase rules precedence:** this lane's shape rules (single phase, ≤1 atomic AC, condensed steps) override the Phase Rules summary and phase-rules.md defaults for micro plans; everything else in this skill applies unchanged.

### 5. Draft the plan in chat

Use the [plan template](./references/plan-template.md). Follow:

- [Task formatting rules](./references/task-format.md) — atomic `- [ ] **N.N [S|M|L] Title**` tasks written as concise step entries; keep optional metadata (`Files:` / `decision:` / `depends on`) and keep deeper context directly under each task
- [Phase rules](./references/phase-rules.md) — Phase 1 is **Discovery & test scaffolding**; the last phase is **Cleanup & docs**; every phase must end committable (tests pass, coverage doesn't regress, single-PR sized)
- Where the work introduces or changes important boundaries, add an early **Contracts & boundaries** phase (usually Phase 2, sometimes merged into late Phase 1 for smaller work) before broad implementation starts
- When the plan-encoded review offer (4c) was accepted, place the dedicated **Review** phase immediately before **Cleanup & docs** with its default task set (run round → fold in approved findings → fixes → convergence gate)
- The plan must follow this section order: `## Goals and Acceptance Criteria`, `## Context and Orientation`, `## Prerequisites` *(only when there are any; [how](#5b-find-the-prerequisites))*, `## Phase TOC`, `## Phases`, `## Appendix` *(optional unless required by source complexity)*, `## Pending Questions` *(optional)*, `## Reference Information`
- `## Goals and Acceptance Criteria` must include an end-state paragraph plus important scope boundaries before the AC checklist
- `## Context and Orientation` must be useful on its own to a human who may never read the task list
- `## Context and Orientation` should be concise but substantive: each subsection should usually be 2-4 sentences with concrete repo-specific details (affected components, current behaviour, target behaviour, and constraints), not placeholder-style one-liners
- When a recipe was recognized, `## Context and Orientation` records the recipe as the objective source (its document, path, or the prose pointer that named it), and every recipe-supplied step enters the task list as a draft the planner ratifies — never as a completed or pre-ticked task
- `## Phase TOC` must appear immediately
before `## Phases` as a table: one row per phase with anchor-linked name, the planner's **Complexity** rating (Simple / Straightforward / Moderate / Complex / Very Complex), **Recommendation** (Delegation / Supervised / Pairing), and a one-line Focus. Each phase header then repeats its row's rating and recommendation as `**Complexity:**` and `**Recommendation:**` lines — **required in every phase header, not optional decoration** (vocabulary and the header lines live in the [template](./references/plan-template.md)); a reader who jumps straight to a phase body sees its handling recommendation without scrolling back to the TOC. The executing session confirms the recommendations with the user at commissioning — building the per-phase execution agenda from them — and a plan whose phases skew Supervised should surface the agenda's `supervised` mode (handback per task or tight cluster) for those phases.
- `## Phases` is the human-facing execution section: each phase gets goal, end-state vision, suggested strategies, AC links, watch-outs / decisions, deliverables, its task list, and an optional **Phase Notes** block
- **Phase Notes** is per-phase, reproduction-grade execution knowledge — how the work is or will be implemented where the how is non-obvious (chosen approaches and why alternatives fail, pathways, gotchas, precedents, constraint interactions). Include only what passes the reproduction test (needed to redo the work from scratch — a fork, a re-plan, a redo after revert) and the currency test (still true at plan completion — present-tense state; never edit dates, run-scoped test/build/coverage counts, or per-run narration — those belong in execution handbacks). It is phase- and task-scoped: the `## Appendix` remains plan-level (upstream design context, plan-wide contracts and constraints), and `## Pending Questions` remains plan-level unresolved questions. Resolve pending questions as early as possible during plan creation. Unresolved items are allowed only for implementation-level details or explicit user deferral.
- Once the target repository is known, run `devenv-marker-check --todo-report` during the convention scan and surface any scoped `TODO:DEVENV[plan-key]:` markers with their discharge conditions in the plan's orientation/context section — execution will be required to honor them.
- When contract-first phases temporarily reduce meaningful coverage (for example because interfaces, schema holders, or placeholder adapters land before their implementations), the plan may use temporary coverage-exclusion mechanisms only when truly necessary. If it does, include explicit cleanup/removal tasks in a later phase and require `FIXME:DEVENV[plan-key]: ...` markers at the code locations that need real implementation or coverage restoration.
- Every unresolved decision that can block execution must appear in both places:
  - `## Phases` under the relevant phase's **Watch Outs / Decisions**
  - the phase task list as a task-level `decision:` metadata line on the earliest task where the decision matters
- Pending-question placement is strict:
  - phase/task-specific unresolved questions stay inline under the relevant phase/task as `[QUESTION] ...`
  - only plan-level unresolved questions belong in `## Pending Questions`
- `## Phases` should carry practical execution guidance, not just labels: include at least 2 suggested strategies and at least 2 concrete deliverables per phase whenever the scope permits
- Include a condensed 3-6 step task list directly in each phase so users can read intent and execution details together
- For discovery-oriented Phase 1 tasks, prefer `owner: AI` when the work is read-only or mechanical; reserve `owner: User` for domain judgment, policy choices, or business-intent decisions
- Add explicit pressure-test tasks or checkpoints when high-risk assumptions, boundaries, failure modes, rollout paths, or sequencing hazards should be challenged before later phases make them expensive to change
- `## Appendix` is optional only for straightforward work. It is **required** when the plan is derived from an upstream design artifact (design doc, RFC, Blueprint, Redesign doc, or equivalent issue comment) and the work is medium/high complexity or risk.
- Use the explicit complexity triggers in [plan-template.md](./references/plan-template.md): appendix is required when design-derived work meets the threshold (any 1 high-complexity trigger, or any 2 medium-complexity triggers).
- When required, the appendix must summarize the important upstream design context, not just link to it: key decisions, constraints/invariants, interface contracts, migration/rollout considerations, and any explicitly rejected alternatives that affect implementation sequencing.
- Keep the appendix bounded (roughly 10-25 lines) so it stays focused and actionable.
- If the same rationale already appears in `## Phases` or `## Reference Information`, do not repeat it in the appendix; link instead.
- `## Pending Questions` is optional and sits immediately above `## Reference Information`. Use it only for unresolved plan-level questions that matter to execution; task- or phase-specific questions should be placed inline below the relevant task/phase using `[QUESTION] ...`
- Reference Information uses a **table** of key files with a relevance column, plus a separate links sub-list
- If upstream artifacts exist (grooming doc, design discussion, research, blueprint, roadmap issue), link them explicitly in `## Reference Information` and include the parent grooming artifact when this plan is one slice of a larger issue attack plan.
- Mark dependencies as `depends on N.N` inline; readers infer parallelism
- Every task with non-obvious context should include an `Additional context:` bullet directly under the task
- If Phase 1 discovery causes plan changes, make those edits only when they materially improve or alter the plan. Do not add wording that merely says discovery "confirmed" or "completed" what the plan already encoded.
- Include the AC checklist in `## Goals and Acceptance Criteria` using the agreed format: `- [ ] <a id="ac-N"></a>**AC-N** criterion text *(explicit|inferred)*`.
- Every AC mention outside the checklist must be a link to the specific AC anchor (`[AC-N](#ac-N)`), not plain text.
- These criteria are formally reviewed and checked off as the final task in the Cleanup phase.

### 5a. Guard moments (tier oracle)

The command guard refuses some commands to agents, so a task that runs one will meet a denial at execution unless the plan says how. While drafting, for each command a task will run (a workspace tool, or a verb of `kubectl`, `helm`, `terraform`, `git` and the like), resolve it with `command-tier NAME -- ARGS` (read-only; one call per command, never a copied tier list) and act on the answer:

- **prohibited, with a route** — the task uses the route instead of the raw command; no mark.
- **prohibited, no route, grantable** — mark the task `guard: grant` and name the command: the executor asks the user for a grant before the task and stops until it is given.
- **prohibited, not grantable** — mark the task `guard: user-run` and give it `owner: User`: the user runs that command and the plan continues after.
- **restricted** — not a guard denial: the guard allows it and no grant exists for it; the license (`restricted-to`) is a skill's own check. If the executor is a licensed skill, no mark: it runs the command without asking. A restricted answer that names no skill licenses none, so every executor asks. Otherwise say so in plain prose in the task (e.g. "restricted to `/devenv-operate`: ask the user's permission before running it, or hand off to that skill") or give it `owner: User`; never `guard: grant`.
- **read-only, mutating, destructive** — no mark; the guard allows them, and the tool's own confirmation is the tool's business.

The mark is a planned stop, never a way around the guard: it never suggests disabling or weakening the guard, and it asks the user for a grant only through the plan's task, not by naming how a grant is made. See the `guard:` bullet in [task-format.md](./references/task-format.md).

### 5b. Find the prerequisites

Look for what the plan needs from outside before a phase can run: another ticket, a released version, access, a secret (its name only, never its value), a running service, or another team's work. Sources are the ticket and its dependencies, the grooming document, and what the exploration showed.

1. Write each as one line of `## Prerequisites`, in the form of the [template](./references/plan-template.md): what is needed, how to check it, and which phase needs it. A plan that needs nothing leaves the section out. What a task needs from another task of the plan is a `depends on`, not a prerequisite.
2. Check now what you can check read-only, such as a release, a merged PR, or a tool that is installed. Tick what is met, and add `met:` with a few words on how you checked it. Never tick an entry because it is probably met.
3. Ask the user about the rest before the plan is approved. What only they can know, such as access or a secret, is ticked on their word: `met: the user said so on YYYY-MM-DD`. What is still missing stays open; it does not stop the planning.

### 6. Iterate until approved

Show the draft in chat. Revise based on feedback. **Do not write the file yet.**

For a `commit-aligned` plan, end the draft with the planned commits as a table: line number, title, and the tasks each one covers. The user approves them with the plan and changes them by line number, such as "2: fix instead of feat" or "join 3 and 4". Change the `commit:` bullet, never only the table, and show the table again.

### 6a. Decision carry-forward verification (required)

Before final approval and file write, run a carry-forward check in chat so important upstream points cannot silently drop.

- Build a compact checklist from upstream inputs (especially grooming `Confirmed`/`Pending`/`Deferred` decisions when present, plus critical constraints/non-goals from issue text, comments, specs, or design docs).
- For each point, map it to its location in the draft plan: phase `Watch Outs / Decisions`, task-level `decision:` metadata, `## Pending Questions`, `## Appendix`, or explicit non-goal/scope text.
- **Record every carried point as current state** — the decision's content and its reason, never provenance annotations: no "(revised <date>)", "(resolved <date>)", "(user direction, <date>)", or similar in decision/question/AC text. The grooming artifact holds the decision lineage (history is its job); the conversation holds who decided and when; the plan states only what is now true.
- If a point is intentionally not carried into the plan, mark it `excluded` and include a one-line reason.

If any high-impact point has no destination, update the draft before asking for final approval. Ask explicitly: "Any missing important point before I write the file?"

### 6b. Decision-package parity check (required for semantic decisions)

Before file write, run a decision-package parity check for each semantic decision/question touched during planning.

For each decision package, verify both are present and aligned:

- decision source text in the plan (for example, phase `Watch Outs / Decisions` and task-level `decision:` metadata as applicable), and
- matched question state/text (`[QUESTION] ...` inline or `## Pending Questions`).

Parity dimensions to verify between decision and question text:

- lifecycle lane coverage,
- ownership boundary,
- failure mode expectations, and
- scope exclusions/non-goals.

If any parity dimension is missing, do not proceed to file write.

Asymmetric-update blocker:

- if semantic wording is updated only on one side (decision or question), keep the draft in progress and reconcile before approval.

Concurrent-edit rule:

- if upstream source text changed during iteration (issue comments/spec/grooming artifact updates), reread touched decision/question sections and rerun parity before final write.

### 7. Resolve target filename (numbered suffix, always)

In the target repo's `.local-artifacts/` (the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts); create it if missing):

- If a issue is associated → base name `Plan-issue-<N>`
- Otherwise → base name `Plan`
- Find the next available zero-padded numeric suffix (`-001`, `-002`, ...) via `next-id --pattern 'Plan-issue-<N>-{N}.md' --dir <repo-root>/.local-artifacts` (deterministic; never overwrites):
  - `.local-artifacts/Plan-issue-15-001.md`, `.local-artifacts/Plan-issue-15-002.md`, ...
  - `.local-artifacts/Plan-001.md`, `.local-artifacts/Plan-002.md`, ...

### 8. Write the file

Write the approved plan to `<target-repo>/.local-artifacts/<resolved-filename>.md`.

Header stamping at write time: set `commit_alignment:` per the interview answer — `commit-aligned` (code default) or `commit-free`. A `commit-free` declaration records the user's explicit opt-out, the same pattern as `artifact_sync: off`; under `commit-free`, no `commit:` bullets appear anywhere in the plan.

Stamp the header's `target_repos:` in every new plan: the same repositories as the **Target repo** line, as `owner/repo`, separated by commas. Tools read it, for example to check that an approved agenda still fits the plan.

Stamp the **Target repo** line (template) from the interview answer: the single repo for a one-repo coding plan, or the declared repo set for a multi-repo plan that passed the cross-repo deviation gate or a mechanical objective — so the write surface is visible at the top of the plan, not buried in phase bodies.

For a `commit-aligned` plan, run `markdown-plan-commit-table <file>` after writing it, and again after every later change to a `commit:` bullet or a task number: it writes the `## Commits` section after the phase table. Never write that section by hand.

Revision policy: do not create, append, or normalize `## Revision History` in the plan. If an existing plan already contains that section, leave it unchanged unless the user explicitly asks to edit it.

Confirm the path back to the user.

### 9. Offer issue artifact publication (only if an issue is associated)

Ask, verbatim:

> Publish this plan to issue #N as a plan artifact comment?

If the user doesn't answer and moves on (for example straight into `/devenv-delegate`), the question is not dead: the delegate commissioning interview defaults `artifact_sync: auto`, which publishes at kickoff and keeps every boundary synced — so "move on" resolves to yes-and-keep-synced unless the user opts out there. Only a decline here *or* an opt-out at commissioning leaves the plan permanently local.

Only after explicit confirmation:

1. Verify the plan file has `DEVENV_ARTIFACT_V1` header with `doc_id: <value>` in first 256 characters and `artifact_type: plan`.
2. Run the pre-upsert lint gate: `plan-parse --lint --require-header` — errors block the upsert until fixed (the user may explicitly accept publishing with errors as a documented deviation; never silently). Warnings surface for awareness.
3. Upsert the artifact comment:

```bash
issue-artifact-upsert --issue <N> --body-file <path-to-plan>
```

The tool automatically extracts `doc_id` from the file header and creates or updates the comment accordingly.

4. If upsert reports duplicate `doc_id` conflict, stop and ask the user which comment ID is canonical before continuing.
5. **Offer to retire the local file** (y/n), after step 11, and not at all when an agenda was approved there, because the run needs the file — after publication the issue artifact is the sole source of truth; see the [issue-backed artifact edit protocol](../common/references/issue-backed-artifact-edit-protocol.md). Never auto-delete; if the user keeps it, note that `/devenv-open-pr` may offer cleanup at PR time but never requires it.

Execution posture for this step:

- Once issue number and plan file path are established, treat this as an execution step, not a syntax-discovery step.
- Use `--dry-run` only if there is a real ambiguity or command failure, not as a default preflight.

Notes:

- This supports multiple plans on the same issue by using one `doc_id` per plan file/slug.
- For an existing plan file with a header `doc_id`, preserve identity by reusing that value instead of regenerating.
- Do not replace the issue description/body with the plan.
- **Planning-repo stamping:** when the plan descends from a governed hierarchy (roadmap step, grooming attack-plan row, epic child), stamp `planning_repo: <owner>/<planning-repo>` in the header — inherited from the grooming doc / roadmap / epic linkage, or resolved via the [planning-repo resolution chain](../_conventions.md#repo-targeting-guard-required-for-issueartifact-calls) — so every later session (execution, refinement, progress reporting) routes epic/artifact calls to the right repo without re-deriving it. Omit the key (or `none`) for standalone ungoverned work.

### 10. Recommend the implementer (always)

The plan's last planning act: present a short **implementer recommendation table** mapping each phase to a suggested execution skill with one-line rationale. Contracts, public surfaces, security, data shapes, or high-impact work bias [`/devenv-pair`](../devenv-pair/SKILL.md) (collaborative, human-checked); mechanical, rote, or low-impact work biases [`/devenv-delegate`](../devenv-delegate/SKILL.md) (commissioned autonomous run with phase gates). Mixed phases say which character dominates.

Format:

| Phase | Suggested skill | Why |
|---|---|---|
| 1 — Discovery & test scaffolding | `/devenv-delegate` | mechanical: inventory, scaffolding, baseline locks |
| 2 — Contracts & boundaries | `/devenv-pair` | public contract shapes need human review in-loop |
| 3 — Implementation | `/devenv-delegate` | mechanical against the settled contracts |
| N-1 — Review | `/devenv-review` | plan-encoded mode: folds approved findings back into this plan and cycles to convergence |
| 4 — Cleanup & docs | `/devenv-delegate` | rote removal + doc sync |
| *(live-environment phase)* | `/devenv-operate` | touches infrastructure or live environments, needs ops knowledge or tools, or should be remembered by operate's memory — executed write-enabled under its rulebook (see the [routing protocol](../common/references/live-env-routing.md)) |

One passive line follows the table, with no offer: when a plan ends up executed in a different mode than the table recommends, a `/devenv-chat` guided tour of the result is available. Recommend, don't decide: state that the user picks the invocation (`/devenv-pair` for collaborative execution, `/devenv-delegate` for a commissioned run, `/devenv-operate` for live-environment phases) and may mix modes per phase. If every phase rates pair-worthy, say so and recommend starting with `/devenv-pair` rather than a mixed commission.

If step 9's publish offer was never answered (the user moved straight to execution), re-surface it here in one line: an unpublished plan loses issue-artifact sync during execution; the offer is cheapest to settle now, before the run starts.

### 11. Offer to approve the agenda now (when phases are for delegation)

A delegate run needs an agenda the user approved. `/devenv-delegate` asks for it in its own session; an orchestrator starts that session without the user, so the approval has to exist before. Offer it once, when at least one phase is recommended for Delegation or Supervised: *"Approve the execution agenda now, so that an orchestrated run can start without asking you?"* (yes / no, decide when the run starts). On no, nothing changes. When the session was opened only for this approval, start here: read the plan (if there is no local copy, fetch it from its issue with `issue-artifact-get` into `.local-artifacts/` first), run `plan-parse --lint` on it, and skip the offer.

On yes:

1. Build the agenda per `/devenv-delegate`'s [agenda construction rules](../devenv-delegate/SKILL.md#6-confirm-and-start) and show the full table: phase, the plan's recommendation, mode, what happens at the boundary, whether the plan stays synced to its issue, and in one line whether the run commits at the plan's commit points, with their titles from the `## Commits` table ([the rule](../devenv-delegate/SKILL.md#commits-during-the-run)). The user changes or approves it; an agenda that was not shown is not approved, except in an orchestrated run [in advance](#approval-in-advance).
   In an orchestrated run, propose `unattended` for the plan's AI-autonomous Review phase: the worker then decides on each finding itself, and the user can veto every decision at the hand-back. Say in the agenda table that the review [closes after at most 4 rounds](../common/references/plan-encoded-review.md#the-round-cap-under-unattended), also when findings are still open.
2. Look for what would stop the run while nobody is there: open [prerequisites](#5b-find-the-prerequisites), `[QUESTION]`s, `decision:` tasks, `owner: User` tasks and `guard:` marks. Settle the ones that can be settled now, and name the rest with the phase where the run will stop.
3. Put the sync answer at the end of the agenda line as `sync: auto` or `sync: off`; it is part of the approval. Get the fingerprint with `plan-parse <plan> --approval --agenda '<agenda line>'`, and write the section `## plan — approved YYYY-MM-DDTHH:MMZ` (UTC, no spaces in the time) with its two lines, without backticks, at the end of the plan's session file, exactly as described under [recorded approval](../common/references/session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run). Copy the fingerprint; never work it out yourself. After a relayed approval it must be the one that the approval names; if it is not, ask again.
4. Say what ends the approval: other target repos, a changed phase list, a changed agenda entry, or another plan sync. A plan that writes to several repos cannot run this way; say so instead of offering it.

#### Choices in an orchestrated run

Instead of yes / no, ask how the plan should run, as one structured question with these choices in this order:

1. **The whole plan unattended.** One hand-back at the end: `1-7 unattended (4 was Pairing)`.
2. **Unattended, with a stop after each phase recommended for Pairing**, only when there is one. Each stretch ends with such a phase: `1-4 unattended (4 was Pairing) | 5-7 unattended`.
3. **The plan's recommendation per phase.**
4. **Decide later.** Say what that means: no worker can start this plan without an approved agenda, so the orchestrator starts a planning worker for the approval first.

Name with the question, in one line each, the phases that the plan recommends for Pairing or Supervised, with the reason, and what stops the run in any case: what you found in step 2 above, and the forced stops of `/devenv-delegate`. The answer picks the agenda; you still show its full table and have it approved, as above. It changes the agenda only, never the recommendations in the plan. If the commission names an agenda for the run, propose that one directly.

#### Approval in advance

When the discussion is enough, the user can say so before the plan is written, such as "write the plan, I approve it, no need to ask again", in the session or through the orchestrator. In an orchestrated run you then finish without another question: write the plan, run `plan-parse --lint`, post it to its ticket, record the agenda, and report `done`.

- **It covers** the plan as discussed, and its agenda. If the user named no mode, that is the run's **Agenda**, or the whole plan unattended when there is none. This is the only case in which an agenda is recorded without being shown first.
- **It needs clear words** that ask you to finish the plan without coming back, or that approve the plan itself before it exists. "Done", "bye" or "ok" are none. A yes to something you asked, such as the outline, covers only that, also when it says "do it, I approve", unless it also says to finish the plan without asking again; so do words that come with `[user, relayed approval]`. When in doubt, ask.
- **It exists only in an orchestrated run**, for the plan of the worker's own ticket.
- **Come back with a question** only when the plan goes beyond the discussion: another repo, a larger scope, a public contract that was not discussed, or an open decision that changes the result. The approval then does not cover the plan; ask for it again.
- **It never covers** a commit, a permission, or work on another ticket.
- **The report** has the link to the plan, each phase in one line, the agenda, the decisions you made after the approval, and what is needed before the run can start, with every open prerequisite. The user can take the approval back until then.

#### Later changes

If the plan changes later in this session in one of those ways, ask again and write a new section. If the user takes the approval back, add the heading `## plan — approval withdrawn YYYY-MM-DDTHH:MMZ` below it.

## Phase Rules (summary)

See [phase-rules.md](./references/phase-rules.md) for the full checklist.

- **Phase 1 is always**: Baseline establishment — for code plans (default) this is Discovery & test scaffolding; other declarations use their own baseline instrument
- **Last phase is always**: Cleanup & docs (an optional plan-encoded Review phase may sit immediately before it; Cleanup is never displaced)
- Each phase must be **atomic and committable**: the plan's declared verification gates pass, deliverable stands alone (code default: tests pass, coverage does not regress)
- **Commit-aligned composition** (`commit_alignment: commit-aligned` plans): order and group tasks so related changes concentrate into individually mergeable units — each unit compiles and passes its gates standalone, mirroring phase-committability at unit scale; mark each unit-closing task with a `commit:` bullet per [task-format.md](./references/task-format.md). Granularity follows mergeability, not phase boundaries ([Commit Conventions](../../../docs/Commit-Conventions.md)) — a phase may hold several units; a unit may span a phase boundary
- Include verification tasks alongside work tasks in every phase (code default: test tasks with code tasks) — never defer all verification to a final phase
- Surface documentation rides with the change — a task touching a documented surface carries its `Docs:` update in the same phase; the final docs/cleanup phase polishes, integrates, and sweeps stale docs rather than writing first-time docs for landed changes (see [phase-rules.md](./references/phase-rules.md) documentation doctrine; run its Drafting checklist while drafting tasks — it operationalizes this rule per phase)
- TDD red-green cycles must close within the same phase (code declaration)
- When old and new code mix across phases, prefer a dedicated early old-code cleanup phase — see [phase-rules.md](./references/phase-rules.md) for patterns
- **Coverage escape hatch** (Form A/B): see [phase-rules.md](./references/phase-rules.md); flag candidates at plan creation
- Tasks with no `depends on` between them may be done in parallel

## Task Formatting Rules (summary)

```
- [ ] **N.N [S|M|L] Task title**
  - Files: `workspace-root-relative/path/File.cs`, `workspace-root-relative/path/FileTests.cs`
  - decision: <the choice to make, and why it's non-obvious> (omit if none)
  - owner: User | AI  (omit when either party can take it — default)
  - depends on N.N (omit if none)
  - Additional context: <task-specific nuance, edge case, or execution note>
```

- **Bold task header** with size label.
- **Concise step entries, metadata optional** — each task line should read as a concrete step. Add `Files:` / `decision:` / `owner:` / `depends on` only when it meaningfully improves execution clarity.
- `[S/M/L]` size label on every task: S ≤ 30 min, M = 30 min–2 h, L > 2 h (consider splitting).
- `Files:` lists every file the task reads or modifies using workspace-root-relative paths. New files get a `(new)` suffix. Powers the **Files in scope** links in pair-programming and delegation at phase kickoff.
- `decision:` flags a non-obvious design choice — signals AI to stop and ask, signals pair-programming to discuss at handoff.
- `owner: User` flags tasks the human must drive (design intent, domain judgment). `owner: AI` flags mechanical tasks the AI should take by default. Omit when either party can take it.
- Discovery-heavy Phase 1 tasks are often good `owner: AI` candidates when they are read-only, coverage-inventory, or seam-mapping work.
- `N.N` — first number is the phase. Sub-tasks extend the series: `1.3.1`, `1.3.2`, ...
- Task numbering is numeric-only. Do not use alphabetic suffixes like `1.3a`; use numeric subtasks (`1.3.1`) or structural renumbering.
- Keep additional detail under `Additional context:` bullets directly under the task rather than moving it to a separate section.

See [task-format.md](./references/task-format.md) for the full spec and examples.

## Document Skeleton

Use the full template at [plan-template.md](./references/plan-template.md). Required top-level structure:

```
# TITLE

Brief one-paragraph context.

## Goals and Acceptance Criteria

End-state paragraph, why the work is being done, and scope boundaries.

## Context and Orientation

Human-oriented context loading section. Useful even if the reader stops here.

## Prerequisites *(only when the plan needs something from outside)*

- [ ] <what> — check: <how> — for: <phase>

## Phase TOC

Table: anchor-linked phase name | Complexity (Simple ... Very Complex) | Recommendation (Delegation / Supervised / Pairing) | one-line Focus. Mirrored in each phase header; confirmed with the user at commissioning.

## Phases

### Phase 1 — Baseline establishment (code default: Discovery & test scaffolding)

Goal, end-state vision, suggested strategies, AC links, watch-outs / decisions, deliverables.

**Tasks:**

- [ ] **1.1 [S|M|L] ...**
  - Files: `...`
  - Additional context: `...`

### Phase 2 — ...

Same structure.

## Appendix *(optional unless required by source complexity)*

### Deep Context for Pairing *(optional)*

Supplemental deep context for complex/high-risk plans. Required when significant upstream design context must be preserved for execution.

## Pending Questions *(optional)*

- [QUESTION] <General plan or approach question that is still unresolved>

## Reference Information
  - Key files table (with relevance column)
  - Related links
```

Every phase in `## Phases` should include both human-facing guidance and a condensed step list (typically 3-6 tasks). If `## Appendix` is present, treat it as supplemental context and keep it intentionally brief. If `## Pending Questions` is present, keep it to genuinely unresolved execution questions rather than dumping notes. Section headings use Title Case.

## Anti-patterns

- Writing the file **before** the user approves the draft
- Vague tasks ("Implement the feature") with no acceptance signal
- Splitting task context into a separate catch-all section that forces readers to jump around
- Skipping the repo-conventions scan
- Recording an approved agenda the user was not shown in full, or did not approve in this session or, in an orchestrated run, with a relayed approval or [in advance](#approval-in-advance)
- Overwriting an existing `Plan-*.md` (always use a numbered suffix)
- Auto-running `issue-update` without explicit user confirmation
- Replacing a significant existing issue description without first preserving it in a comment titled `# Original Issue Description`
- Running ad-hoc `--help` or `command -v` during issue-artifact publication when the command path is already specified

## Sibling skills

- `/devenv-create-blueprint` + `/devenv-create-roadmap` — for epic-scale work across multiple components; each roadmap step eventually becomes a plan.
- `/devenv-groom` — when the component's internal design direction is unsettled; classify it before writing tasks.
- `/devenv-design` — when the right approach for this work isn't settled yet; weigh options before planning tasks.
- `/devenv-refine-plan` — align this plan with reality later: surgical edits (tick boxes, add notes), structured revision after scope changes, or staleness assessment.
- `/devenv-operate` — live environments and infrastructure problems: consulted read-only while shaping a plan (4d-2), and the executor for plan phases that touch live environments (implementer table).
- `/devenv-review` — plan-encoded review mode folds user-approved findings from a review round back into this plan's Review phase; new complex code plans offer the phase (4c).

Spec-derived planning is handled by this skill in direct-plan mode.

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
