---
name: devenv-groom
description: 'Consolidate component-level design intake into one grooming workflow that classifies work as option-weighing or design update, maintains the design target state, and produces an issue attack plan (Feature/Fix/Task) grouped by repo and independent production deliverables. Always works from a grooming document. USE WHEN the user says "groom this work", "help me decide the right design path", "this plan has architectural issues", "we need to shape this feature before planning/building", returns an in-flight plan with open architectural decisions, or hands off a completed plan so as-built deviations can be reconciled into the grooming document. Recommends options and trade-offs but does not make final design decisions without explicit user confirmation. DO NOT USE FOR system-level architecture decomposition (use /devenv-create-blueprint), pure planning once design is settled (use /devenv-refine-plan or /devenv-plan), or coding execution (use /devenv-pair or /devenv-delegate).'
argument-hint: '[problem statement | component repo path | design doc path | plan path | issue number]'
user-invocable: true
---

# Groom

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well. The preparation is Phase 0, the reading of the ticket, and the classification with its first questions; the interviews start when the user is in the session. Keep the grooming document as a [draft](../common/references/worker-contract.md#documents) with the open questions in it. The user approves it in the session, or from the orchestrator when you [ask for it](../common/references/worker-contract.md#approvals). The commission covers posting it to its ticket after that, so do not ask for that again. Creating tickets still needs the user's yes in the session.

Use this as the default intake for **component-level architecture and design direction** when the right next step is not obvious.

`/devenv-groom` standardizes how we choose among the remaining design paths.

## Purpose

Grooming is the **design steward** for a piece of work. It always works with a **grooming document** — a single artifact that tracks design decisions (confirmed, pending, deferred), outstanding questions, and links to any plans spawned from the work.

> **Issue operations during grooming: wrappers only.** Creating or batch-creating child issues uses `issue-create` / `issue-create-batch` — never the raw provider CLI (`gh issue create`). Full rules in the child-issue creation section.

Grooming also produces a **suggested issue attack plan** as a set of issues classified as **Feature**, **Fix**, or **Task**. Each suggested issue must:

- map to one repo/component,
- include a size signal (`S|M|L`), and
- represent a fully deliverable production target that can ship independently.

Each suggested issue is expected to have its own plan.

**Epic is orchestration, not size.** Classify a suggested issue as **Epic** only when it is long-lived and coordinates work across multiple repos or multiple independently-delivered efforts — an epic orchestrates, it does not deliver. A large single-repo deliverable with several steps is a **Feature** with a plan, not an epic; when in doubt, prefer Feature.

Given a component-level change request (from user text, issue, or returned plan), grooming either:

1. **Creates a new grooming document** and classifies the work into the right design track.
2. **Loads an existing grooming document** and surgically updates only the affected parts.

When regrooming, keep the document body focused on the current target design. Do not narrate prior states in main sections (for example, "previously" or "before" phrasing). Historical notes belong only in `## Revision History`.

Grooming recommends options and trade-offs but never finalises a design decision without explicit user confirmation.

**Resolution is the default.** Grooming assumes the user wants every open question and pending decision resolved — in this session wherever possible. A question or decision is deferred only when the user explicitly indicates it, and every deferral records a reason and a revisit trigger.

The grooming document is mandatory, not implied. Conversational design iteration never substitutes for the written artifact.

## When to Use

Use when the user says things like:

- "Let's groom this before we implement"
- "I need to decide if this is redesign vs refinement"
- "Which design workflow should I run?"
- "This plan has architectural faults"
- "We changed scope and need to reassess design direction"

Do not use for:

- System-wide architecture decomposition -> [`/devenv-create-blueprint`](../devenv-create-blueprint/SKILL.md)
- Pure plan/task editing with no architecture decision -> [`/devenv-refine-plan`](../devenv-refine-plan/SKILL.md)
- Coding execution -> [`/devenv-pair`](../devenv-pair/SKILL.md), or [`/devenv-delegate`](../devenv-delegate/SKILL.md) when the user commissions an autonomous mechanical run

## Intake flow

### Phase 0: Find or create the grooming document

Before anything else, locate the grooming document for this work.

**Step 1 — Accept input.** One of:

- Problem statement or feature description
- Component repo path
- `Architecture_and_implementation.md` path
- `Plan-*.md` path (returned from implementation)
- Issue number

**Step 2 — Search for an existing grooming document.** A grooming document may live:

- On the same issue (as a comment or linked file)
- Under `.local-artifacts/` in the repository (the standard local markdown folder). Grooming documents are only written to disk while being actively edited, reviewed, or while related work is going on; the intended source of truth is the issue.

Ask the user if the location is not obvious:

> "Is there an existing grooming document for this work? It may be on a issue, or as a `Grooming-*.md` file under `.local-artifacts/` in the repo (a working copy from active related work)."

**Step 3 — Load or create.**

- If an existing grooming document is found: load it, show a brief status summary (confirmed decisions, pending decisions, open questions, linked plans), and ask the user to confirm before proceeding.
- If no grooming document exists: create a new one using [grooming-doc-template.md](./references/grooming-doc-template.md).
- Default location for a new local grooming document is `.local-artifacts/` in the active repo (the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts) — temporary working location until persisted to a GitHub issue artifact).
- Default filename is `Grooming-<topic>-NNN.md`.
- If the user wants a non-default location or filename, ask and follow their preference.

Do not continue to Phase 1 until the grooming document exists either on disk or as an issue artifact. If the session started conversationally and no artifact exists yet, stop and create it before continuing.

For every grooming artifact (local file or issue comment), follow the shared [Artifact Identity Convention](../_conventions.md#artifact-identity-convention) with `artifact_type: grooming`.

- Always keep the `DEVENV_ARTIFACT_V1` header at the top of the artifact body (with `doc_id` in the first 256 characters).
- For local files (no issue target yet), set the `doc_id` by hand following the convention's local-file form — `dv1:<owner>/<repo>:local:grooming:<artifact-slug>`, slug derived from the filename stem — and stamp it into the header via `artifact-header <file> --set doc_id=<value>`. Once the grooming document is persisted to a GitHub issue, derive its issue-bound `doc_id` deterministically instead: `issue-artifact-doc-id` with `--artifact-type grooming`.

If the grooming document is stored as an issue comment:

- Materialize the current comment artifact to a local working copy under `.local-artifacts/` (temp folder only on explicit user request). Edit that local working copy during the session.
- Header placement and general publication mechanics follow the shared convention and [issue-backed artifact edit protocol](../common/references/issue-backed-artifact-edit-protocol.md) — grooming-specific: republish via `issue-artifact-upsert` only (never `mcp_gitkraken_*` or generic `issue-comment` for the persisted artifact), and only after the grooming changes for this effort are settled
- Republish with `issue-artifact-upsert` only (the grooming file as the body). Do not use `mcp_gitkraken_*` tools or generic `issue-comment` tooling for the persisted grooming artifact.
- Tool automatically extracts doc_id from the file header; do not pass `--doc-id` parameter
- Republish the finalized local working copy back to the original issue comment location only after the grooming changes for this effort are settled.

Follow the shared [issue-backed artifact edit protocol](../common/references/issue-backed-artifact-edit-protocol.md).

**Step 4 — Classify component type** (needed for context loading; gate before Phase 1):

Use the knowledge repo's `orchestration.md` (resolve the knowledge repo location from `devenv.config` `[copilot]` — `knowledge_repo`, `knowledge_subpath`): classify the component the design changes, per its Component taxonomy section — not the repo the grooming document lives in, so a planning-repo target is classified by the service or library its design touches. Then route from the current grooming decision per its Read routing section and load only the files it names. Before Phase 1, name the routed files you loaded (or the classification reached). If the knowledge repo or the orchestration file is absent, continue unclassified and note that specialized org context is pending.

**Step 5 — If input is a returned plan:** determine which kind it is:

- **In-flight plan (phases/tasks still open, architectural decisions pending):** run the [plan architectural review protocol](../common/references/plan-architectural-review.md) to produce a scoped architectural brief, then map its pending decisions back to the grooming document's `Pending` table before Phase 1.
- **Completed plan (all phases done; the plan is now an as-built record):** run the [as-built reconciliation protocol](#as-built-reconciliation-from-a-completed-plan) below to backport material deviations into the grooming document.

### Phase 1: Classification interview (max 4 questions)

The cap covers **routing** questions only — the four below that place this work on a track. Probing the design itself (unknowns, assumptions, gaps) is not capped; it is the scan's job (see [Empirical-unknown scan](#empirical-unknown-scan-before-closure)) and it is never skipped for brevity.

Ask only what is missing (the grooming document may already answer some of these):

1. Is the approach still undecided, or already chosen?
2. Is this a new component or an existing component?
3. For existing components: are we patching drift/gaps, or replacing the core approach?
4. Is the relevant `docs/Architecture_and_implementation.md` up to date?

### Event signal

When grooming completes for an issue (routing confirmed / decisions closed), signal `workflow-signal _on_end_grooming <issue-number>`. Fire-and-forget per the [event-signal convention](../_conventions.md#skill-event-signals) — never block on its result.

### Phase 2: Route with rationale

Respond with:

- **Recommended skill**
- **Why this is the best fit (1-2 sentences)**
- **Also consider** (optional fallback)
- **Start command** (`Say /skill-name to start.`)

If the user asks you to continue directly, continue in the selected track's style and constraints.

### Value-scrutiny of inherited decisions

When the input includes an upstream design artifact (blueprint, specifications, RFC, design discussion) and the approach is already chosen, its decisions enter as **claims to scrutinize, not a stack of settled truth**. Before moving artifact-derived decisions into `Confirmed`:

1. **Scan** each inherited decision for mechanism-with-a-claimed-benefit shapes — cryptographic/integrity features, performance machinery, abstraction layers — anything whose *consumer* is not this service's callers.
2. **Ask the two questions** (chat, one line each, no ceremony):
   - *Who consumes this mechanism's output, and where?*
   - *If we removed it entirely, what observable behavior would change?*
3. **Route by answer:**
   - Concrete in-scope consumer exists → confirm as-is.
   - No consumer / output never read → surface to the user as a challenge candidate with a one-paragraph rationale, offering: remove now / slim to the minimal honest version / keep with explicit justification. A user decision, never a silent drop.
   - Uncertain → record as an open question (Q-NNN) in the grooming document, then work to resolve it in this session (ask the user, or investigate the code). Hand it to the plan's Phase 1 discovery only when the user explicitly defers it or it is genuinely implementation-level detail.

This pass is a checklist item, not a redesign loop — a few minutes per artifact at most. If it starts arguing with the whole blueprint, that is the existing escalation to `/devenv-design` (or an upstream-impact issue when the artifact itself is wrong), not this gate.

### Falsifiability line per major decision

When recording a **major** decision in `Confirmed` (one that shapes interfaces, data, or sequencing — not wording or internal mechanics), attach one falsifiability line to its rationale: *what would prove this choice wrong, and would we find out before implementation starts?* If the honest answer to the second half is "only mid-build," the decision is not actually settled — route it through the [empirical-unknown scan](#empirical-unknown-scan-before-closure) (research handoff or accepted-assumption entry) instead of confirming it on confidence alone. Keep it to one line; the [pressure-test pass](#optional-pressure-test-pass-user-gated) remains the deep interrogation when the user wants one — this line is the cheap always-on form.

## Routing guardrails

- If the user primarily needs alternatives/trade-offs -> route to `/devenv-design`.
- If existing design doc mostly stands and only sections changed -> stay in grooming and produce the doc delta for the current work.
- If this is really task-level reprioritization with no architecture shift -> route back to `/devenv-refine-plan`.
- If the session needs a formal component design artifact, keep working in grooming until the design boundary is explicit and ready to write down.

### Issue attack plan construction rules

When grooming is active, propose a deliverable issue attack plan in issue-sized slices:

- Use **Feature** for net-new user/business capability.
- Use **Fix** for defect/risk remediation.
- Use **Task** for enabling or operational work that does not stand as user-facing capability.
- **Type follows placement.** A row placed under an existing **Feature or Bug** parent is a **Task** — Features and Bugs are user-visible deliverables; Tasks are required work users don't see, and a nested Feature under a Feature claims deliverable status the parent already carries. Feature/Fix rows are legitimate only as top-level rows or rows under an Epic. When proposing types, name the parent's type first; if the parent's type is unknown, resolve it before proposing types rather than drafting per-row and reconciling later.
- Split by repo/component and independent production deliverability.
- Avoid bundles that require multiple repos to be completed before anything can ship.

**Waves.** When the attack plan has more than one row, add the order of the issues as a table in the shared [wave format](../common/references/wave-format.md): which issues can go first and which wait for others. Use titles in quotes until the issues exist, and replace them with the numbers afterwards. Aim for one issue, one repo, one plan and one release per row.

Placement guidance:

- **Single repo + small/medium scope:** one issue can be enough; grooming and plan may live on the same istHub issue.
- **Multiple repos/components or multiple production deliverables:** grooming should live at epic level (typically in a planning repo issue) and coordinate multiple downstream plan issues.

**Directive/placement collision (coding work — ask, never infer).** A user directive like "one pass", "do it together", or "all under this issue" that collides with the per-repo placement above is an ambiguity, not an override: "one pass" may mean one continuous execution session over separate per-repo plans just as easily as one plan writing across repos. The interpretation must become an explicit interview question ("one plan writing across the repos, or separate per-repo plans executed back-to-back under a single grooming artifact?") — never a recorded inference in an attack-plan column. A directive can override the placement guidance only via the user's answer to that question; coding plans target one repo by default, and deviation from that requires explicit, loudly-obvious permission (the plan skill's cross-repo deviation gate enforces it again downstream).

The grooming document is the coordination artifact across those plans.

**Planning-repo back-link (multi-project workspace):** planning repos are project-dependent — never assume a fixed one. When the grooming doc lives at epic level, stamp its `DEVENV_ARTIFACT_V1` header with `planning_repo: <owner>/<planning-repo>` (`artifact-header <file> --set planning_repo=<owner>/<repo>`), and record the same value in each component-repo child issue's body (a one-line `Planning repo: <owner>/<repo>` in the issue context) so downstream plan sessions can route epic/artifact calls without guessing. Follow the [planning-repo resolution chain](../_conventions.md#repo-targeting-guard-required-for-issueartifact-calls) when the governing repo is not yet known.

Planned implementation artifact column policy:

- In `Planned plan issue/artifact`, default each row to `TBD` while shaping scope.
- Replace `TBD` only after a concrete issue/artifact exists.
- If the user asks grooming to create child issues, create them with `issue-create`, then write the created issue number into this column (for example, `#123`).

When creating child issues from grooming (user-gated):

- Run `issue-create` once per approved attack-plan row.
- Prefer `issue-create-batch` when creating 3+ child issues in one pass:
  - fast mode first: repeat `--issue "Title|type=..."`, then add `--create` after preview.
  - use `--file <manifest>` only when per-row fields are too heterogeneous for fast mode.
- Do not generate ad-hoc shell orchestration (for example helper functions, inline mini-frameworks, or procedural wrappers) when direct `issue-create`/`issue-create-batch` calls are sufficient.
- Use workspace issue wrappers for this flow (`issue-create`, `issue-create-batch`). Do not execute raw provider-CLI issue-create commands in grooming child-issue creation.
- Do not inspect wrapper source (for example `command -v issue-create` followed by `sed/cat` on the script path) during normal child-issue creation.
- Exception: if wrapper execution fails unexpectedly, perform minimal diagnostics to unblock the run, then resume wrapper-based execution.
- Use deterministic, non-interactive invocation (no template/editor prompts):
  - `issue-create` with the title, the approved `--type`, the body from a file, and `--no-template`
  - add optional flags as needed (`--parent`, `--label`, `--assignee`, `--milestone`, `--project`, `--blocked-by`).
- `--parent` resolution scope: a bare `N` resolves in the TARGET repo (the
  repo the child is created in); `owner/repo#N` resolves in the named repo —
  cross-repo sub-issue parenting works (the sub-issue API takes global node
  IDs), and the child's body records the fully-qualified parent URL. For
  epic-in-planning-repo + children-in-component-repo trees either form works;
  keep the same form within one batch. Post-hoc linking of existing issues:
  `issue-graph-link` (parent, child; `--unlink` removes; same reference forms,
  idempotent add; removing an absent link is a no-op).
- Type value source is explicit:
  - if the grooming row already has an approved issue type, pass that exact value to `--type`.
    - if type is not approved yet, list the allowed issue types (see the [deterministic issue creation recipe](../_shared/references/protocol-common.md#deterministic-issue-creation)), present the allowed list, and ask the user to choose one before running `issue-create`. The **parent's type is part of that presentation** — name it alongside the allowed list so the placement rule above (Feature/Bug parents take Task children) can be applied with the choice, not after it.
- If the call shape is needed, look it up with `issue-create --help`, never the raw provider CLI's help, and keep the deterministic forms above: `--no-template` stays.
- Extract the created issue number from command output and update the matching attack-plan row.
- Keep `TBD` for any row not created in the current session.

### Upstream artifact intake policy

**External knowledge lookup (apply the [Knowledge & Engineering-Pattern Lookup Protocol](../common/references/knowledge-lookup-protocol.md) — consult intensity):** when constructing the grooming document and issue attack plan, consult copilot knowledge (org implementation specifics) and the engineering standards (canonical import at `~/.copilot/engineering`) so the plan names the patterns to use and practices to apply, citing their sources.

/devenv-design and research artifacts should normally flow through grooming before planning.

- For straightforward cases, grooming may be brief: capture key decisions/constraints from the upstream artifact, generate the issue attack plan, and then hand off to plan generation.
- Do not route /devenv-design/research output directly to planning unless the user explicitly asks to bypass grooming.

### As-built reconciliation from a completed plan

A completed plan is an as-built record (see the *plan starts theoretical and ends as-built* principle in [Workflow](../_shared/docs/Workflow.md)). When a completed plan is handed to grooming, reconcile the grooming document against what was *actually* built:

1. **Determine completion.** All phases complete, no open `[QUESTION]` markers. If the plan is actually in-flight, use the plan architectural review path in Phase 0 Step 5 instead.
2. **Diff against the grooming document.** Compare the grooming document's confirmed decisions and architecture deltas against the plan's recorded decisions (`decision:` metadata), deviation notes, and the actual outcome each phase describes.
3. **Apply the materiality bar.** Backport only differences that would make the grooming document *inaccurate* if left unchanged — a confirmed decision that was implemented differently, a component/dependency that changed, a scope boundary that moved, an approach that was replaced mid-execution. Do **not** backport minor or inconsequential differences (task reordering, naming, refactors internal to a component, updated wording).
4. **Present the delta before writing.** Show the user each proposed grooming-document change with its as-built justification and let them confirm. Materiality is the user's call when ambiguous — surface the borderline cases rather than deciding silently.
5. **Update surgically.** Apply confirmed changes with the [surgical grooming document updates](#surgical-grooming-document-updates) rules — rewrite the affected decision/delta entries in place as current-state truth; do not append change logs or provenance annotations.
6. **Record the linkage.** Ensure the grooming document's planned-implementation column points at the completed plan's issue/artifact so the as-built relationship is traceable.

This flow updates the grooming document only; it does not modify the completed plan. If the plan itself failed to record a material deviation, flag that to the user — plan currency is the responsibility of the execution skill that drove it.

### Decision rules (explicit handoff)

- **Precedence rule:** if an `Plan-*.md` is in-flight and the user's goal is to unblock active implementation, stay in `/devenv-groom` by default and facilitate decision closure here.
- Route to `/devenv-design` when two or more viable approaches are still live and the team needs an explicit recommendation.
- Route to `/devenv-design` for a single large blocker/question when it needs deeper option-weighing, but the expected outcome is still a bounded plan change rather than a broader design reset.
- Stay in grooming when the approach is already chosen and the work is to capture/update the architecture delta for in-flight implementation.
- When the approach comes from an upstream artifact, run the [value-scrutiny pass](#value-scrutiny-of-inherited-decisions) on its inherited decisions before confirming them — "already chosen" upstream does not exempt a decision from the who-consumes-this question.
- Stay in grooming when questions are accumulating, multiple decisions are entangled, or the current design may need sweeping revision, replacement, or upstream artifact changes.
- Route to `/devenv-refine-plan` when architecture is settled, a plan **already exists** for the groomed scope, and the remaining work is sequencing/scope edits in its tasks.
- Route to `/devenv-plan` when architecture is settled and **no plan exists yet** for the groomed scope — plan generation from a grooming artifact always starts at create, not refine. If the attack plan has multiple rows, create the child issues first so each slice gets its own plan.
- If uncertain between grooming and /devenv-design after Phase 1, ask one tie-breaker question: "Are we deciding between approaches broadly, or picking the fastest safe decision to unblock the current plan phase?"

### Assumption sweep while drafting

While drafting or updating the grooming document's design sections, catch silent assumptions as they form: every fact the session relies on that nobody has verified in this work's context — a library behaves as expected at the target scale, an API covers the needed operations, a format round-trips losslessly, an upstream system stays within documented limits. Record each in the grooming document's **Assumptions** table (A-NNN) the moment it is used to support a decision, not retroactively. An assumption that carries a Confirmed decision must carry its own entry; discovering it at closure is late. A claim about what a library or the chassis can or cannot do is an assumption until its knowledge file or source has been read, and it may not enter `Confirmed` before then. A search that finds nothing supports absence only within the scope it covered (one repo, one term); it does not establish that a capability is missing. When a design question depends on library or chassis behavior at any point in the session, re-run the knowledge lookup for that component before answering.

### Empirical-unknown scan (before closure)

Before proposing decision closure or any implementation handoff, run one deliberate scan over the grooming document's Confirmed and Pending decisions plus the design notes. For each, ask against a fixed checklist of unknown **shapes**:

- **Feasibility** — can X actually be done with the named components? Has anyone run it?
- **Performance** — is the assumed speed/throughput/latency measured anywhere, or remembered?
- **Dependency behavior** — does the library/service actually do what the design assumes (at our scale, in our configuration)?
- **Scale/capacity** — do the data volumes, rates, or sizes fit the assumed limits with headroom?
- **Compatibility** — do the versions/formats/contracts actually interoperate as drawn?
- **Security posture** — are the assumed guarantees (isolation, sanitization, authz) attested by anything, or folklore?
- **Data shape** — does the source data actually look like the design's model of it (checked against real samples)?

Every hit is an empirical unknown, and each gets exactly one of three dispositions — decided by the user, never silently:

1. **Research handoff** — issue the [research handoff block](#research-handoff-empirical-unknowns--offered) so a fresh `/devenv-research` session can answer it (feasibility-shaped only).
2. **Accept as assumption** — record it in the Assumptions table with *what if it's wrong* and the blast radius if the design proceeds on it.
3. **Resolve now** — answerable cheaply in this session (read the code, check the docs, run a read-only probe); do it, then update the decision.

The scan is required, not optional — grooming's failure mode is confirming decisions that quietly rest on unverified truths. A scan that finds nothing is stated explicitly in chat ("scan clean: no empirical unknowns on the confirmed set") so its having run is visible.

### Research handoff (empirical unknowns — offered)

When a grooming decision rests on an **empirical unknown** — feasibility, performance truth, what a dependency actually does — offer a research handoff via `vscode_askQuestions` (run a research session / decide without it / route to /devenv-design instead). Research is empowered (destructive-class experiments, code modification) and user-supervised by design, so it runs in a **separate session**: on agreement, output this copyable block (mirror of the redivision block) and let the user paste it into a fresh `/devenv-research` invocation:

```markdown
## Research Handoff — <topic>

- **Question:** <the empirical unknown, stated so a fresh session can act on it>
- **Why it matters:** <which grooming decision this unblocks; the options waiting on the answer>
- **Constraints:** <what's fixed — stack, performance envelope, compatibility>
- **Return route:** bring the findings doc back to this grooming session — the classification and attack plan are redone with the answer in hand (`/devenv-groom <grooming-doc-path>`)
- **Owed obligations:** <what the stop protocol or another contract still requires, or "none">
```

This block is the new-session handoff block under the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md), including its owed-obligations line.

Never run the research inside the grooming session — and **dispatching a research subagent is not a way around that:** research is not read-only computation (destructive-class experiments, code modification under just-in-time consent), so it has no dispatch-safe lane; the consent points need the user present, and a stateless subagent has no one to ask. The handoff block exists precisely so a fresh, user-supervised session picks the question up. Scope rule: feasibility-shaped questions only — approach or preference choices route to `/devenv-design` (existing round trip), not research.

### Artifact gate before any implementation handoff

Before routing onward to planning or execution, verify all of the following:

- A grooming document already exists on disk or as an issue artifact.
- The current design decisions are recorded in that document's `Confirmed`, `Pending`, or `Deferred` tables.
- Any decisions discussed in the current session have been written into the document before proposing the next skill.

If any of those checks fail, write or update the grooming document first. Never treat conversational design iteration as a substitute for the written artifact.

**Upstream-impact discovery:** when the session concludes that the root cause of a design problem lives above the plan — a specification item is wrong or missing, or the blueprint's structure no longer matches what implementation needs — offer to file an **upstream-impact issue** in the planning repo per the [upstream-impact filing recipe](../_shared/references/protocol-common.md#upstream-impact-filing). Do not edit the specifications/blueprint from grooming; the refine skills consume this queue in cascade mode. Grooming discovers; refinement executes.

### Decision carry-forward review (required)

Before final handoff to planning or execution, run a short carry-forward review in chat:

- List the important points from this grooming pass (confirmed decisions, deferred decisions, non-negotiable constraints, explicit non-goals, and any rejected option that still matters to safe implementation).
- For each point, show where it is recorded in the grooming document (`Confirmed`, `Pending`, `Deferred`, `Assumptions`, or question status).
- For each point, state the expected downstream destination (`plan phase watch-outs`, `task-level decision metadata`, `appendix constraint`, `pending question`, or `intentionally excluded` with reason).
- **Load-bearing-unknowns gate:** every open question (Q-NNN), pending decision (D-NNN), and unverified assumption (A-NNN) that a downstream plan would silently inherit must map to exactly one route: *resolved in this session*, *research handoff issued*, *inherited by a named plan task/phase (the plan text names it — an open question section the planner might read is not enough)*, or *explicitly accepted with reason*. Anything that maps to none of these blocks the handoff until it maps to one. This is the complement of the plan side's research-task encoding: grooming guarantees the handoff declares its unknowns; planning encodes them as tasks.

Ask explicitly: "Any important point missing before we hand off?" Do not hand off until this review is shown and the user confirms or amends it.

When the user signals closure with ambiguous phrases like "let's do it", "let's write it", or "go ahead":

- In an active grooming session, default "it" to the grooming artifact, not production code.
- If the user's intent is still unclear, ask: "Do you want me to write/update the grooming document now, or are you asking to hand off to implementation work?"
- Do not create code, project files, or implementation scaffolding from grooming unless the user explicitly asks to leave grooming and start the next skill.

### Optional pressure-test pass (user-gated)

Before final routing or decision closure on medium/high-impact design choices, offer an optional pressure-test pass using [pressure-test-protocol.md](../common/references/pressure-test-protocol.md).

- Never run automatically; ask and wait for explicit consent.
- Keep it bounded (max two passes per current grooming-doc state).
- Use findings to either close decisions safely in grooming, route one bounded blocker to `/devenv-design`, or route broader drift to upstream design reshaping.
- **Convergence is disposition, not count.** A pass is done when the protocol's disposition gate completes — every finding confirmed or vetoed by the user. Findings accepted with rationale are a successful pass, not open debt; pressure-tests are generative, so a findings-count bar (like plan-encoded review's blocker/concern gate) never converges and must not be imported here.
- **Re-test only on material change.** After the fold-in, re-offer one more pass only if it materially changed the design — a Confirmed decision flipped, a new major decision appeared, or a finding was disposed in a way that reshapes interfaces/data/sequencing. Scope the re-offer to the delta since the last pass. A fold-in that only accepted or deferred findings changes nothing structural: the two-per-state cap holds and no re-test is offered.

### In-flight decision facilitation loop

When the input is an in-flight plan with pending architectural decisions, run a conversational loop one decision at a time:

1. Surface the decision with source evidence (phase/task/decision marker in the plan).
2. Present 2-3 viable options with trade-offs.
3. Give a recommendation and why.
4. Ask the user to choose (or explicitly defer).
5. Record the confirmed/deferred outcome in the grooming document immediately.
6. Repeat for the next unresolved decision.

Do not batch-resolve all decisions in one monologue and do not proceed as if decisions are closed until the user confirms each one.
If no grooming document exists yet, create it before recording the first confirmed or deferred outcome.

### Surgical grooming document updates

When iterating on a returned plan, update the grooming document **only in the affected parts**. Never rewrite unrelated decisions or questions.

For each resolved decision:

- Move the row from `Pending` → `Confirmed` with the chosen option, rationale, and date.
- Leave all other `Pending` rows untouched.

For each deferred decision:

- Move the row from `Pending` → `Deferred` with a reason and a revisit trigger.

For each resolved question:

- Update its status to `[resolved]` with the resolution text inline.

For each semantic decision or question clarification, treat the change as one decision package and reconcile all parts before closing:

- update the decision row (`Confirmed`/`Pending`/`Deferred` as appropriate),
- update the matching question entry/state, and
- add/update one revision-history reason describing the semantic delta.

Run a parity check across decision row and matching question text for:

- lifecycle lane coverage,
- ownership boundary,
- failure mode, and
- scope exclusions/non-goals.

If any parity item is missing, do not mark the question or decision as complete.

After updates, show the user a summary of what changed in the grooming document and confirm before writing.
Record one revision-history entry for the overall grooming update effort when the artifact is finalized; do not add a separate revision entry for each intermediate local iteration.

If the grooming artifact changed concurrently during iteration, perform one final section-level reread of `Confirmed` and `Outstanding questions` before finalizing, then rerun the decision-package parity check.

When all architecture/design decisions required for execution are confirmed, explicitly hand off to the downstream plan skill instead of editing a plan directly in grooming. Select the successor by artifact state (see the [successor selection gate](../_conventions.md#successor-selection-gate)):

- **No plan exists yet for the groomed scope** → [`/devenv-plan`](../devenv-plan/SKILL.md). This is the default after initial grooming of new scope. If the attack plan has multiple rows, create the child issues first, then plan one slice at a time.
- **An in-flight plan exists and needs its decisions/tasks updated** → [`/devenv-refine-plan`](../devenv-refine-plan/SKILL.md). When the input was a returned or in-flight plan, make this handoff explicit: point to the plan path/issue, note that the grooming artifact was updated, and instruct the next skill to carry confirmed/deferred decisions into the plan's execution surfaces.

Do not hand off until the grooming document on disk or on the issue reflects those confirmed decisions. Never select the successor from naming familiarity — check whether the plan artifact exists first.

### Session change summary handoff (required on request)

During regrooming/refinement sessions, keep a compact ledger of net document changes so you can emit a downstream handoff summary on request.

When the user asks for a session summary to pass into plan refinement, output a copy-ready markdown block that includes:

- scope edited in this session (artifact path/issue, sections touched),
- decision movements (`Pending -> Confirmed`, `Pending -> Deferred`, `Confirmed -> revised`),
- question movements (`open -> resolved`, `resolved -> revised`, still open),
- semantic deltas captured (lane semantics, ownership boundary, failure mode, scope exclusions),
- explicit non-goals or exclusions added/changed,
- revision-history entry text added for this effort,
- downstream mapping for the plan skill (`/devenv-refine-plan` for an existing plan, `/devenv-plan` when no plan exists yet) (`Watch Outs / Decisions`, task `decision:` metadata, `## Pending Questions`, `## Appendix`),
- unresolved items and recommended first refinement targets.

Summary rules:

- report net effect only (not intermediate drafts),
- include unchanged/high-risk items only when they materially affect safe refinement,
- if no substantive changes were made, state that explicitly.

### Current-target writing rule (required)

- Keep `## Design decisions`, `## Outstanding questions`, and `## Design notes` written as the current target state.
- Do not include narrative comparisons to prior designs in those sections.
- If a change from an earlier design must be recorded, put it in `## Revision History` only.

### No progress in the document (required)

The document is about decisions: what was unclear and how it was settled, the approach, how the work is divided, and what depends on what. How far a ticket is stands on the ticket, its PR, the release and the run-sheet; in the document it would be wrong as soon as something moves.

- Never write "not started", "in progress", "merged", "released", "closed" or the like for a ticket, a plan or a PR, and no section on the state of releases. A finished ticket stays in the attack plan and the wave table without a mark.
- `Decisions: open | settled` at the top speaks about the document only. The states of decisions, questions and assumptions stay: confirmed, pending, deferred, open, resolved, verified.
- **Something that is not released yet** is a dependency, with its ticket: "needs chassis 14.0.0 (#81)". A fact about a version that a decision rests on stands with that decision or in the assumptions, with the version it was checked against.
- **An existing document with such statuses:** remove them when you change it, and keep a decision or fact that is mixed in with one.
- Send someone who wants progress to `/devenv-board`.

## Escalation compatibility

This skill is escalation-aware:

- If invoked from `/devenv-pair` or `/devenv-delegate` handoff context, preserve escalation evidence and classification context.
- Keep the deterministic marker format from the shared decision protocol when quoting handoff excerpts.

See [decision-resolution-protocol.md](../common/references/decision-resolution-protocol.md).

## Output format

**Routing recommendation** (when classifying and routing):

```text
Recommended: `/skill-name`
Why: <fit rationale>

Also consider:
- `/other-skill` — <when that would be better>

Say `/skill-name` to start.
```

Omit "Also consider" when unnecessary.

**Grooming document status summary** (shown when a grooming doc is loaded):

```text
Grooming doc: <path or issue ref>
Confirmed decisions: N
Pending decisions: N  (<titles>)
Open questions: N
Linked plans: N
```

**Suggested attack plan** (required when scope is being shaped):

```text
Suggested issue attack plan:

1. [Feature] <title>
 Repo: <repo>
 Size: <S|M|L>
 Independent production target: yes/no (if no, split further)
 Planned plan issue/artifact: TBD (or #<issue-number> after creation)

2. [Fix] <title>
 Repo: <repo>
 Size: <S|M|L>
 Independent production target: yes/no
 Planned plan issue/artifact: TBD (or #<issue-number> after creation)

Waves:

| Wave | Ticket | Depends on |
| --- | --- | --- |
| 1 | "<title 1>" | |
| 2 | "<title 2>" | "<title 1>" |
```

**Per-decision facilitation** (one at a time):

The template below demonstrates the *content* of a facilitation turn. Present it per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections): the Decision/Evidence/trade-off narrative goes in chat; the bounded choice itself (options + recommendation) is presented via the structured interview (`vscode_askQuestions`) — options as selectable choices with their trade-offs as descriptions, the recommended one flagged, freeform input allowed for re-grounding or non-enumerable answers. The one-decision-at-a-time rhythm is unchanged.

```text
Decision: <short decision title>
Evidence: <where this appears in plan/issue>

Options:
- A: <trade-offs>
- B: <trade-offs>
(- C: <trade-offs>, optional)

Recommendation: <A|B|C> because <reason>
Your call: choose A/B(/C) or defer.
```

**Session change summary handoff** (on request, for plan refinement):

```markdown
## Grooming Session Change Summary

- Source artifact: <path or issue ref>
- Session type: regrooming | refinement
- Sections touched: <Confirmed | Pending | Deferred | Outstanding questions | Revision History>

### Decision changes
- <ID/title>: Pending -> Confirmed | Pending -> Deferred | Confirmed -> revised
 - Why: <one-line rationale>
 - Semantic delta: <lane semantics | ownership boundary | failure mode | scope exclusions>

### Question changes
- <Q-ID/title>: open -> resolved | resolved -> revised | still open
 - Resolution/remaining blocker: <one line>

### Non-goals and exclusions
- <what was added/changed>

### Revision history entry (this effort)
- <exact bullet text or concise equivalent>

### Carry-forward mapping for the downstream plan skill
(Use `/devenv-refine-plan` when a plan already exists; `/devenv-plan` when none does — the same mapping feeds both.)
- Watch Outs / Decisions: <items>
- Task-level `decision:` metadata: <items>
- `## Pending Questions`: <items>
- `## Appendix`: <items>

### Remaining unresolved items
(Expected to be empty or near-empty — an item remains unresolved only by the user's explicit deferral, with reason and revisit trigger recorded.)
- <item> -> recommended first refinement target: <phase/task/section>
```

## Next-step offer

Per the shared [next-step offer](../common/references/execution-gates.md#next-step-offer-wrap-up-convention) convention, wrap-up ends with one structured offer: the grooming artifact hands to `/devenv-plan` ("plan this") for the selected slice, or `/devenv-create-roadmap` if the attack plan spans multiple deliverables.

## Anti-patterns

- Running a full design session before classifying.
- Routing to redesign just because implementation is hard.
- Routing to grooming for an existing component that already has a healthy design doc.
- Ignoring plan-provided context when a plan path/issue is supplied.
- Suggesting implementation skills before architecture path is settled.
- Treating recommendations as decisions without explicit user confirmation.
- Recommending `/devenv-refine-plan` when no plan exists for the groomed scope — plan generation from a fresh grooming artifact starts at `/devenv-plan`; refine is only for aligning an already-existing plan.
- Dumping all pending decisions at once and moving on without interactive closure.
- Ending a grooming pass with open questions or pending decisions the user was never asked to resolve — resolution is the default; deferral happens only when the user explicitly indicates it.
- Skipping Phase 0 (grooming document lookup) and working without a grooming document.
- Creating a new grooming document without first searching for an existing one.
- Rewriting unrelated parts of the grooming document when doing a surgical update from a returned plan.
- Backporting minor or inconsequential differences from a completed plan into the grooming document — the materiality bar exists so the grooming document tracks design truth, not implementation noise.
- Treating a completed plan as a fault to diagnose — as-built reconciliation is not plan architectural review; a completed plan is evidence of what was built, not a problem to fix.
- Confirming inherited complexity without scrutiny — moving artifact-derived mechanisms (hashes, caches, abstractions) into `Confirmed` without asking who consumes their output and what removal would change.
- Writing "previously/before" design narrative in main document sections instead of `## Revision History`.
- Creating child issues via the raw provider CLI — grooming child-issue creation uses `issue-create` / `issue-create-batch` only, every time, regardless of what earlier session phases did. Raw CLI calls in this flow lose native type and parent-linkage enrichment.

## Sibling skills

- [`/devenv-design`](../devenv-design/SKILL.md) — approach-level, pre-requirement questions (component shape, cross-cutting concerns); groom owns **bounded-requirement design**: a fleshed-out requirement whose ambiguity needs resolving within a change-bound piece of work
- [`/devenv-plan`](../devenv-plan/SKILL.md) — downstream when no plan exists for the groomed scope
- [`/devenv-refine-plan`](../devenv-refine-plan/SKILL.md) — downstream when an in-flight plan exists

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
