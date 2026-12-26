# Skills Registry

Routing map for the skill catalog. Each skill's `SKILL.md` frontmatter description is canonical — this registry's rows carry the routing view (triggers, NOT-FOR, chains) and are kept consistent with the frontmatter by the `lint-skills` SK010 parity check. The `devenv-help` SKILL.md reads this file at question time to answer which-skill questions, recommend skills and chains, and route workflow intents.

**For fork maintainers:** to add a custom skill, append a row to the appropriate category table below and, if the skill is part of a multi-step workflow, add or extend a chain entry in the Chains section. Rows for skills with a `SKILL.md` must carry that skill's frontmatter trigger phrases and NOT-FOR siblings — the `lint-skills` SK010 parity check enforces their presence.

---

## Category: Document

Skills for producing written documentation of existing systems and components.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-document` | Bootstrap or refresh a repo's documentation family (docs/Architecture_and_implementation.md + Usage_guide.md) and the thin AGENTS.md dispatcher — docs-first, draft-first, family convention as default shape; heavier system investigations keep the session-plan + Q-NNN machinery | "document this repo", "bootstrap docs for", "create the docs family", "add an AGENTS.md", "refresh the docs", "write up how this works", "we need documentation for" | read-only session warm-up → `/devenv-load`; conversational Q&A without a written output → `/devenv-chat`; docs overhaul large enough to be execution work → plan it via `/devenv-plan`; architectural design → `/devenv-create-blueprint`; specifications → `/devenv-write-specifications`; tech debt → `/devenv-audit` |

---

## Category: Explore

Skills for thinking, investigating, and triaging — before any plan or code exists.

NOTE: `/devenv-load` appears in the Plan category table below for workflow-adjacency; its charter is read-only exploration warm-up (it changes no plan).

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-chat` | Conversational fact-finding session with source code, markdown-first repos (specifications, blueprints, plans), or a GitHub issue — the repo talks back, issues included; also runs guided tours — a diff, plan, PR, commits, findings, delegated work, or a use case walked stop by stop with a coverage ledger | "chat with this code", "explain this repo", "how does X work", "walk me through the architecture", "what does this codebase do", "explain this service", "I want to understand this code", "interrogate this specifications doc", "walk this blueprint with me", "what about issue #123", "help me think through how to…", "tour", "guide me through", "show me around", "help me review this carefully" | writing or changing files → `/devenv-pair`, or `/devenv-delegate` for a commissioned autonomous mechanical run; formal debt assessment → `/devenv-audit`; architecture design → `/devenv-create-blueprint` or `/devenv-design`; issue triage/metadata → `/devenv-triage` |
| `/devenv-design` | Opinionated, conversation-first thinking partner for design / architectural choices at any zoom level; especially useful for one bounded blocker or design question; writes `Solution_Proposal_<topic>-NNN.md` only when asked (context for downstream technical design); may draft pattern candidates or knowledge additions when the user targets them or a generalization becomes apparent (shared extraction protocol); the only skill that prepares engineering-repo changes (adds and edits, issue- or session-sourced) as user-merge PRs | "discuss the design", "weigh the options", "talk through the approach", "what's the right way to structure this", "discuss an architectural change", "single blocker in this plan needs brainstorming", "vet this pattern issue", "this pattern proposal needs discussion" |feasibility prototyping → `/devenv-research`; formal architectural decomposition → `/devenv-create-blueprint`; task breakdown when approach is already chosen → `/devenv-plan` |
| `/devenv-research` | Investigate a question and produce a structured findings doc; empowered like the bug hunter — may modify target-repo code and run destructive-class experiments with just-in-time consent and a stated recovery route | "research X", "spike on X", "investigate whether we can Y", "feasibility of Z", "explore the feasibility of Z", "throwaway prototype", "proof-of-concept", "do a quick proof-of-concept" | writing production code → `/devenv-pair`, lightweight thinking → `/devenv-chat`, opinionated approach comparison → `/devenv-design`, verifying a specific suspected bug → `/devenv-hunt` |
| `/devenv-audit` | Opinionated codebase audit that surfaces tech debt and correctness/bug risks, optionally focused by module or bug class | "audit this repo", "tech debt audit", "codebase health check", "architecture review", "code quality assessment", "run a debt audit on", "audit this area for bugs", "find bug risks", "correctness-risk audit", "look for race-condition risks", "scan for null/date/idempotency risks", "audit <module> for correctness risks" | single known or suspected bug (verify / diagnose / fix) → `/devenv-hunt`; single PR review → `/devenv-review`; collaborative implementation → `/devenv-pair` |
| `/devenv-hunt` | End-to-end bug skill, three entry modes: verify (aggressive hypothesis hunt — oracle, discriminating tests/instrumentation, FOUND / NOT-FOUND / INCONCLUSIVE verdict), diagnose (read-only call-chain trace to root cause for an established bug, findings report with confidence + fix sequence), fix (test-first, per-change confirm, never commits; user picks plan / fix-now / self-fix). One invocation carries verify→diagnose→fix | "is this a bug?", "I keep seeing X but expected Y", "bug hunt", "hunt this bug", "go hunting", "go on a bug hunt", "fix this bug", "find the root cause", "why is X broken", "diagnose this", "investigate this issue", an issue number (#N) describing a bug | broad suspicion-less survey → `/devenv-audit`; feature work → `/devenv-plan`; general code Q&A → `/devenv-chat`; feasibility research → `/devenv-research` |
| `/devenv-triage` | Triage an issue on two layers — workflow routing (which skill should handle it: bug / plan / groom / blueprint+roadmap / research (`/devenv-research`) / audit / docs / specifications / refine-queue) and GitHub metadata (labels, priority, size, duplicates, clarifying comment) | "triage this issue", "what should handle this issue", "route this issue", "triage #123", "label and size this", "is this a duplicate" | implementing the routed work → the routed skill; plain summaries → default agent |

---

## Category: Specifications

Skills for capturing and formalising what a system should do, before any planning begins.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-write-specifications` | Structured interview to produce a specifications doc (labelled `ACn` acceptance criteria, then per-item acceptance cases) OR brainstorm changes to an existing doc (pass file path) | "write specifications", "write up specifications", "specifications document", "define the specifications for", "I have a new idea", "brainstorm this change", "what if we...", "interview me for specifications", "continue authoring specifications", "add more specifications", pass an existing Specifications-*.md file path | quick inline feature clarification; code generation; applying known changes to an existing doc → `/devenv-refine-specifications` |
| `/devenv-refine-specifications` | Revise an existing specifications doc when you already know what to change (apply known changes directly), keep `ACn` labels stable, and add acceptance cases; cascade mode co-edits the blueprint in the same session; consumes issues from any source (upstream-impact work orders or user/stakeholder-filed change requests) | "refine the specifications", "refine/update the specifications", "update the specifications", "the specifications need updating", "work the upstream-impact queue", issue # describing a needed specs change, change spans both specs and blueprint | creating a new specifications doc → `/devenv-write-specifications`; brainstorming changes to an existing doc → `/devenv-write-specifications` (pass file path); ad-hoc one-line edits (just edit the file); blueprint-only change → `/devenv-refine-blueprint` (cascade mode here covers changes spanning both) |

---

## Category: Architecture

Skills for architectural design at all zoom levels — system (blueprint), component (technical design), and delivery sequencing (roadmap).

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-create-blueprint` | Architectural decomposition into domains, services, events, and per-component deltas, written as a durable structured `Blueprint-*.md` artifact | "create a blueprint", "design this system", "architect this epic", "produce an architectural design", "blueprint this", "blueprint this epic" | low-level task breakdown → `/devenv-plan`; sequencing into milestones → `/devenv-create-roadmap`; user-level specifications → `/devenv-write-specifications` |
| `/devenv-groom` | Consolidated intake for component-level design work; creates or updates a durable structured `Grooming-*.md` artifact, records confirmed/pending/deferred decisions, and produces a Feature/Fix/Task issue attack plan by repo with independently shippable slices before any implementation handoff; also reconciles material as-built deviations from a completed plan back into the grooming document | "groom this", "groom this work", "help decide design path", "help me decide the right design path", "which component design workflow", "which component design workflow should we use", "plan has architectural issues", "this plan has architectural issues", "accumulated architectural issues in this plan", "shape this feature before planning", "we need to shape this feature before planning/building", "sync grooming with the completed plan", "backport what was actually built" | system-level architecture decomposition → `/devenv-create-blueprint`; pure task planning with no architecture decision → `/devenv-refine-plan`; coding execution → `/devenv-pair` (or `/devenv-delegate` when the user commissions an autonomous mechanical run) |
| `/devenv-refine-blueprint` | Revise an existing durable `Blueprint-*.md` when architecture change direction is known, preserving structure and numbering; cascade mode co-edits the specifications in the same session; consumes issues from any source (upstream-impact work orders or user/stakeholder-filed change requests) | "refine the blueprint", "update the blueprint", "revise the architecture", "the blueprint needs updating", "work the upstream-impact queue", issue # describing a needed blueprint change, change spans both specs and blueprint | broad non-surgical architecture rethink → `/devenv-create-blueprint`; unresolved option-weighing before edits are known → `/devenv-design`; ad-hoc one-line edits (just edit the file); structural roadmap changes → `/devenv-refine-roadmap`; status-only roadmap sync → `/devenv-update-roadmap` |
| `/devenv-create-roadmap` | Phased delivery sequencing from a blueprint and/or specifications doc, published as a roadmap artifact on a parent epic in the planning repo, with optional issue creation (issue-backed input for each step). Canonical entry point for bulk issue creation from a planning doc. | "create a roadmap", "plan delivery order", "build a roadmap from this blueprint", "build a roadmap from these specifications", "lay out the delivery phases" | low-level task breakdown → `/devenv-plan`; syncing roadmap state from issues → `/devenv-update-roadmap`; structural revisions → `/devenv-refine-roadmap`; nothing to plan from yet → `/devenv-write-specifications` or `/devenv-create-blueprint` |
| `/devenv-refine-roadmap` | Structurally revise an existing roadmap artifact (on its parent epic) — split steps, re-sequence, add components; superseded steps deleted clean | "refine the roadmap", "revise the roadmap", "split this step", "re-sequence the phases", "the roadmap structure needs updating" | status-only sync from issues/PRs → `/devenv-update-roadmap`; creating a new roadmap → `/devenv-create-roadmap`; revising the underlying blueprint → `/devenv-refine-blueprint` |
| `/devenv-update-roadmap` | Sync roadmap artifact step status from linked issues and PRs; create missing issues; update epic task list | "update the roadmap", "sync the roadmap", "update roadmap state from issues", "refresh roadmap status", "the roadmap is out of date" | creating a new roadmap → `/devenv-create-roadmap`; structural revisions (split, re-sequence, add steps) → `/devenv-refine-roadmap`; refining the underlying blueprint → `/devenv-refine-blueprint` |

---

## Category: Plan

Skills for creating, updating, and inspecting plans.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-plan` | Interview the user and write a phased current-state `Plan-*.md` (under the repo's gitignored `.local-artifacts/` folder) for any multi-step objective — code (default), docs, mechanical file work, runbooks, mixed work — with a plan-declared verification approach; loads issue body + comments when an issue is the source; triggers grooming redivision when scope is too large/risky; for significantly complex code work offers a plan-encoded Review phase (/devenv-review folds approved findings back in as tasks); supports direct-plan mode for complete specs/RFCs/design docs and treats side-stream artifacts as additional (non-directing) context; micro-plan lane for standalone small deliverables (one phase, ≤1 atomic AC — when the plan itself is the deliverable) | "create a plan", "plan this story", "break this task into phases", "write up a plan for this", "plan from this spec", "convert this issue into a plan", "plan a docs overhaul or mechanical multi-repo update", "micro plan", "simple plan" | vague/incomplete ideas → `/devenv-write-specifications` first; revising existing plan → `/devenv-refine-plan`; small work to execute immediately under delegation → `/devenv-delegate` (one-step micro commission) |
| `/devenv-load` | Pre-load working context for the current repo (or a directed area) into the live session so the next skill starts warm — read-only orientation (skill-orient census, scoped TODO markers, conventions, targeted layout skim), then a one-line handback with no proposals and no routing; same-session only, writes nothing by design | "load this repo", "load context", "orient on this codebase", "warm up for work on X" — work intent with no skill chosen yet | durable written docs (→ `/devenv-document`); conversational code Q&A (→ `/devenv-chat`); devenv tooling/config questions (→ `/devenv-help`); starting actual work (invoke the work skill directly) |
| `/devenv-refine-plan` | Align a plan with reality from any starting point — surgical edits (tick a box, add a note; max 3), structured revision after scope changes/discoveries/deviations, pivot handling when a discovery supersedes the remaining phases' approach assumption (shared pivot protocol: invariant boundary, pivot phase, forward-only rewrite), or staleness assessment with internal routing (slight/significant/intent-only) | "refine the plan", "update the plan", "mark 3.4 done", "tick off task 2.1", "refresh the plan", "is this plan still valid?", "the plan might be out of date", "implementation-plan", "add a note to task X", "answer that open question", "add one more task to phase 3", "rework the plan based on what we learned", "the plan needs a pivot", "pivot the plan after the research landed" | creating a new plan → `/devenv-plan`; executing the plan → `/devenv-pair` / `/devenv-delegate`; design decisions for the pivot → `/devenv-groom` |
| `/devenv-board` | On-demand project management for the issue landscape — project members and unprojected tickets alike. Four classes: Answer (read-only status/composition/progress — board status, epic rollups via workflow-core derivation, roadmap views with step-drift detection, drill-downs, return digests, personal work queues, cross-repo portfolio views), Assess (hygiene sweeps: membership gaps, status drift, staleness from config thresholds, orphan + label hygiene — findings with evidence), Recommend (grooming/flow/triage candidates, routed — never executed here), Act (writes only on explicit instruction or consented batch — including materializing ratified roadmap steps lacking issues as backlog issues; workflow-engine validation governs, never bypassed). Progress stays a derived view via `plan-parse --summary`; report mode compiles markdown to `.local-artifacts/` on explicit trigger | "project status", "board status", "what's in flight", "how is the epic going?", "show the roadmap for epic N", "clean up the board", "board hygiene", "what's drifted?", "what's stale?", "what should be groomed next?", "what should I look at?", "what changed while I was away?", "what's unprojected?", "move #N to X", "create issues from the roadmap steps", "add these issues to the project", cross-plan/issue status roll-ups | plan stewardship → executor skills or `/devenv-refine-plan`; grooming execution → `/devenv-groom`; single-issue intake triage → `/devenv-triage`; plan creation → `/devenv-plan`; roadmap artifact sync/revision → `/devenv-update-roadmap` / `/devenv-refine-roadmap`; in-run status for the current pair/delegation session → those skills |

---

## Category: Build

Skills for implementing work from a plan.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-pair` | Collaborative implementation with bounded autonomy span — one task or small chunk per human touchpoint; the engineer stays in control, and the AI keeps the plan aligned to actual work while raised decision gates block all mutating actions until explicitly resolved. High-impact work goes here at any size | "pair program", "let's pair on this", "pair with me", "work on this issue with me", "implement this together", "let's tackle this plan together", "work through this plan", "just do it", plus any build work the user wants to stay close to, task by task | long autonomous runs of mechanical work → `/devenv-delegate` (explicit invocation required; its `unattended` agenda mode commissions the user's absence); pure exploration → `/devenv-research`; "do this for me" with mechanical scope → `/devenv-delegate` (delegate is the commissioned autonomous lane) |
| `/devenv-delegate` | Commissioned autonomous run for phase-scale mechanical work — entered only by explicit `/devenv-delegate` invocation; assistant-led execution with user review, phase task-list refresh as the execution ledger, and raised decision gates blocking further mutation until explicitly resolved. Per-phase execution agenda (delegate / gate / supervised / pair / unattended — unattended commissions the user as absent for a declared stretch with reversible pre-merge decisions self-made and surfaced for veto at the hand-back). Hand-back review can park for a `/devenv-chat` walk-through whose ledger the run consumes on wake. Accepts ad-hoc task lists (viability audit + materialization into a plan file) and bare issues (issue intake gate materializes a small plan first) — never in-context lists | "delegate this to you", "you take this", "run with this", "implement this plan", "do this for me", "work through this plan", "stop and discuss", "take issue #N", "run it unattended", "I'm stepping away — run phases 2-4" | high-impact phases (public API, data shape, security, novel architecture) → `/devenv-pair`; work without a plan → create one first; granular task-by-task collaboration → `/devenv-pair` |
| `/devenv-orchestrate` | **Preview.** One session that runs many: checks that a set of tickets is ready, agrees a run-sheet, starts one background worker per ticket, with any skill, up to a limit, relays questions and answers, and starts the next ticket when one finishes. For a large goal without tickets it advises on the steps, and starts nothing. A run starts with a preview notice and does nothing before the user's yes; never does a ticket's work, decides for the user, commits or opens a PR | "orchestrate this", "orchestrate these tickets", "groom/plan these tickets in parallel", "run this wave", "start workers for", "what can be done next", "how should I run this", "resume the run-sheet", "take over the run", "what are my workers doing" | one ticket the user works on directly → that skill; executing one plan → `/devenv-delegate`; splitting work into tickets → `/devenv-groom`; board status → `/devenv-board` |

---

## Category: Operate

Skills for live-environment state: diagnosis, class-aware mutation, and the ops toolbox.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-operate` | DevOps engineering for live environments — the senior operator: diagnosis ("what is running where", "why is X not responding" — read-only inventory, stated hypothesis, reproducible evidence chain), class-aware mutation through the mutation matrix (class from the infra declarations) and escalation ladder (local direct; upper-class risky work via the ladder: inline blocks, reviewable scripts, recorded user bypass), ops-toolbox discovery (ops-orient or the manual floor; every command resolves through the caution-vocabulary tier oracle — unknown is a stop), the exploration lane (timeboxed, coverage-ledgered knowledge-base bootstrap/update: read-only free run across repos/clusters/pipelines, batched interviews, research handoffs, un-gated DB writes reviewed at the persist gate), the update lane (directed tool/memory changes: protocol and tool-knowledge updates, worklog clears, article review), the execution-plan lane (gated multi-step runs: framed step plan, tier-derived approval of destructive/restricted/prohibited actions before execution, self-modification with re-gating for exactly the new dangerous actions, crash-recoverable run-ledger state; the same lane follows a `/devenv-plan` plan, whole or by phase, with the plan as task record and plan steps as intent, never approval), the read-only consult mode for planning sessions, the issue lane (issues filed only on request with self-contained evidence and memory references, recorded in the `issues.md` status ledger; issue work triaged live problem / bounded IaC fix under the micro ceiling / plan-shaped → `/devenv-plan`, user's word final), and the two-home memory split (local-class memory stays local; deployed-class work history lands in the agent home) | "operate", "ops toolbox", "what is running where", "diagnose this environment failure", "why is X not responding", "restart the service", "explore the environments", "build the ops knowledge base", "update the ops knowledge", "we now use tool", "clear your worklogs", "get up to date on tool", "run this plan", "execute this run plan", "work through these ops steps", "file an issue for this finding", "work this infra issue", environment-state work handed off (clusters, deployments, infra state), a live-environment plan phase handed over by plan/pair/delegate | code bug fixes → `/devenv-hunt`; major terraform/infra design → `/devenv-plan`; pure codebase Q&A → `/devenv-chat` |

---

---

## Category: Review

Skills for reviewing code and addressing feedback.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-review` | Review assistance for your changes — structured feedback by severity; "review uncommitted"/"review for commit" targets staged + working-tree changes vs HEAD (the natural pre-commit review); `--plan <path>` (or auto-detected) runs plan-encoded review (approved findings fold into the plan's Review phase, cycling to convergence; executors dispatch the subagent brief per the shared protocol instead of switching skills) | "review this PR", "review my changes", "code review", "look over this branch", "review the diff", "review for commit", "review uncommitted", "plan-encoded review" | addressing comments on your own PR → `/devenv-address-pr-comments`; general codebase Q&A; editing a plan outside the fold-in → `/devenv-refine-plan` |
| `/devenv-address-pr-comments` | Work through PR review comments — grouped by type, split between AI and user, full control over code/replies/resolution; accepts a live PR or a markdown document of captured feedback (e.g. a saved review report) | "address PR comments", "work through the review feedback", "go through the PR comments with me", "respond to reviewer comments", "let's address this PR review together", "fix the nits" | batch fix-all without review (use GitHub PR extension's `address-pr-comments`); opening a PR → `/devenv-open-pr` |
| `/devenv-commit` | Create commits through repo-commit — a look at the changes and the marker gate, the titles shown once for approval, then all commits and the push if asked; WIP lane on explicit choice (deep pre-commit review lives in /devenv-review) | "commit this", "let's commit", "commit and push", "craft a commit message", "wip this" (`repo-commit --wip` lane) | running quality gates without committing → checks lane ("run pre-commit checks"); opening a PR → `/devenv-open-pr`; deep review → `/devenv-review` ("review uncommitted") |

---

## Category: Wrap-up

Skills for closing out a session or shipping work.

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-open-pr` | Push the branch and open a GitHub PR for finished work, with the change documented in its body; shows the draft first only when asked | "open a PR", "raise a PR", "create a PR", "open a pull request", "raise a pull request", "create a pull request", "let's open a PR", "ship this phase", "wrap this branch into a PR" | responding to existing PR feedback → `/devenv-address-pr-comments`; ending a session mid-plan → the execution skill's own wrap-up (pair writes the state file) |

---

## Category: Meta

| Skill | One-line purpose | USE WHEN triggers | NOT FOR |
| --- | --- | --- | --- |
| `/devenv-help` | Front door for the devenv: answers factual questions about skills, tooling, wrapper commands, docs, configuration, and the engineering/knowledge repos directly with live-source citations; recommends the right skill or chain for workflow intents (1–4 questions when intent is unclear); advises on working style — session management, execution modes, review setup, issue-pipeline next step — grounded in the canonical docs after asking for specifics when the situation is vague; accepts an issue number for read-only which-skill-handles-this; offers to start but never starts unprompted; routes out instead of doing another skill's work, offering to switch here or in a new session | "help", "how do I", "what tool", "where is", "which skill should I use", "help me pick a skill", "I'm not sure what to use", "which skill handles issue #42", "why does the devenv do X", "how should I manage my sessions?", "am I doing this right?", "help me set up for this work", "why does X behave that way" | starting any skill without explicit permission; code-behavior questions about project repos → `/devenv-chat`; general coding → default agent; issue metadata triage (labels, type, priority, size, duplicates) → `/devenv-triage` |
| `/devenv-skill-maintenance` | Maintain and correct the custom skill system while keeping docs, registry, and routing artifacts in sync | "fix this skill", "update SKILL.md", "repair the skills catalog", "sync skill docs", "correct skill routing", "here is diagnostic output from another skill", "act on this IMPROVEMENT_REPORT", "file this finding as an issue", "fix devenv issue N" | general coding tasks unrelated to customization; feature implementation in product code; runtime bug diagnosis unrelated to skill docs |

---

## Worker kinds

How each skill runs when an orchestrating session starts it as a worker (see the [worker contract](../../common/references/worker-contract.md)). `agent-start` reads this table to decide which launch rules apply, and `lint-skills` fails when a skill is missing from it. A skill that is not listed counts as attended and code-changing.

- **User**: `attended` means the user works in the session; `unattended` means the worker runs alone.
- **Changes**: `code` means the skill may change files tracked in the repo, so only one such worker runs per repo; `documents` means it writes ticket artifacts and `.local-artifacts/` files only.
- **Bulk**: `no` marks a skill that is not meant to be commissioned for many tickets; the orchestrator starts it only when the user explicitly chooses it, as an attended worker.
- **Result and where it goes** is the default when the commission says nothing else. Every skill has one; `lint-skills` fails when it is empty.
- A skill with modes is listed with the most careful of them. The user can override the kind per ticket on the run-sheet.

| Skill | User | Changes | Bulk | Result and where it goes |
| --- | --- | --- | --- | --- |
| `/devenv-address-pr-comments` | attended | code | yes | Changes in the repo, uncommitted, and replies on the review threads of the PR |
| `/devenv-audit` | unattended | documents | yes | `TECH_DEBT_AUDIT-<ticket number>.md`, or `TECH_DEBT_AUDIT.md` without an issue, in the repo's `.local-artifacts/`; its summary also on the ticket when the commission says so |
| `/devenv-board` | attended | documents | no | Answers in chat; board and issue changes only on request |
| `/devenv-chat` | attended | documents | no | Answers in chat; a tour ledger in `.local-artifacts/` when a tour runs |
| `/devenv-commit` | unattended | code | yes | Commits in the repo, after the user approved their titles, pushed when the commission says so |
| `/devenv-create-blueprint` | attended | code | yes | Blueprint in `docs/Architecture/` of the planning repo, uncommitted; in another repo at the place the commission names |
| `/devenv-create-roadmap` | attended | documents | yes | Roadmap artifact on the parent epic |
| `/devenv-delegate` | unattended | code | yes | Commits at the commit points of the plan on the ticket's branch, otherwise uncommitted changes, and the plan kept current; the approved agenda decides per phase where it stops |
| `/devenv-design` | attended | documents | yes | The decision and its reasons in the worker's report; a solution proposal in `.local-artifacts/`, or also on the ticket, when the commission says so. Changes to the engineering repo need `--changes code` |
| `/devenv-document` | attended | code | yes | Documentation files in the repo, uncommitted |
| `/devenv-groom` | attended | documents | yes | Grooming document on the ticket |
| `/devenv-help` | attended | documents | no | Answers in chat |
| `/devenv-hunt` | attended | code | yes | Report with the verdict or the root cause in `.local-artifacts/`, also on the ticket when the commission says so; a fix, uncommitted, only when the commission includes it |
| `/devenv-load` | attended | documents | no | Context in the session; nothing written |
| `/devenv-open-pr` | unattended | code | yes | A pull request; attended when the user wants to see its draft first |
| `/devenv-operate` | attended | code | no | Changes to live environments under its own rules; run ledger |
| `/devenv-orchestrate` | attended | code | no | Never runs as a worker: a worker cannot start workers |
| `/devenv-pair` | attended | code | yes | Changes in the repo, uncommitted, and the plan kept current |
| `/devenv-plan` | attended | documents | yes | Plan on the ticket; or only the recorded approval of an existing plan's agenda |
| `/devenv-refine-blueprint` | attended | code | yes | The revised blueprint in its file, uncommitted |
| `/devenv-refine-plan` | attended | documents | yes | Revised plan on the ticket |
| `/devenv-refine-roadmap` | attended | documents | yes | Revised roadmap artifact on the parent epic |
| `/devenv-refine-specifications` | attended | code | yes | The revised specifications and acceptance cases in their files, uncommitted |
| `/devenv-research` | attended | code | yes | Findings document in `.local-artifacts/`, also on the ticket when the commission says so; a throwaway prototype under `tmp/` |
| `/devenv-review` | unattended | documents | yes | Findings file in `.local-artifacts/`; also on the PR when the commission says so, after the user has seen them |
| `/devenv-skill-maintenance` | attended | code | no | Changes to skill files, uncommitted |
| `/devenv-triage` | attended | documents | no | Routing advice; issue changes only on request |
| `/devenv-update-roadmap` | attended | documents | yes | Synced roadmap artifact on the parent epic |
| `/devenv-write-specifications` | attended | code | yes | Specifications in `docs/Specifications/` and acceptance cases in `docs/Acceptance/` of the planning repo, uncommitted; in another repo at the place the commission names |

---

## Chains

Known multi-step workflows. When the user's stated goal maps to a chain, recommend the full sequence and tell them where to start.

### Chain A — From issue to merged PR

The full lifecycle: triage → plan → implement → quality check → ship → address feedback.

```
/devenv-triage
  → /devenv-plan
    → /devenv-pair      (high-impact phases)
    → /devenv-delegate            (commissioned autonomous mechanical run)
    → /devenv-commit
    → /devenv-open-pr
      → /devenv-address-pr-comments
        → /devenv-commit
```

**Start here:** `/devenv-triage` (or `/devenv-plan` if already triaged)

---

### Chain B — Understand → investigate → shipped code

For work where understanding the codebase comes first, then feasibility, then implementation.

```
/devenv-chat              (understand the codebase)
  → /devenv-research                  (think through / investigate feasibility)
    → /devenv-plan
      → /devenv-delegate         (commissioned autonomous mechanical run)
        → /devenv-review      (review before opening PR)
          → /devenv-open-pr
```

**Start here:** `/devenv-chat` (or `/devenv-research` if the codebase is already understood)

---

### Chain C — Quick maintenance cycle

For in-flight work: check where things stand, progress the plan, ship.

```
/devenv-refine-plan    (returning after a gap → assessment mode;
  ↓ (or surgical mode to tick off)      known edits → surgical mode)
/devenv-delegate                    (commissioned; run the next mechanical phase)
  → /devenv-commit
```

**Start here:** `/devenv-refine-plan` (assessment mode if unsure, surgical mode for quick ticks)

---

### Chain D — From raw idea to merged PR (full lifecycle)

For new systems or features where specifications are undefined. Default happy path: specifications, then blueprint, then component design, then executable plan, then delivery.

```
/devenv-write-specifications
  → /devenv-create-blueprint
    → /devenv-groom
      → /devenv-plan
        → /devenv-pair       (high-impact phases)
        → /devenv-delegate             (commissioned autonomous mechanical run)
        → /devenv-commit
        → /devenv-open-pr
          → /devenv-address-pr-comments
            → /devenv-commit
```

**Start here:** `/devenv-write-specifications`

---

### Chain E — From specifications to delivery roadmap (architecture-driven)

For epic-scale work where specifications need to translate into architecture and a sequenced delivery plan with per-step issues. Each roadmap step then spawns a technical design (for new components) and a plan as work begins.

```
/devenv-write-specifications
  → /devenv-create-blueprint
    → /devenv-create-roadmap         (creates issues across component repos)
      → /devenv-groom             (classify component-level design work before tasks are written)
        → /devenv-design  (if approaches need weighing)
          → /devenv-plan   (per roadmap step, draws from the current design delta)
            → (Chain A continues from here)

  Throughout delivery:
    /devenv-update-roadmap            (sync status from issues + PRs)
    /devenv-refine-roadmap            (structural changes — split steps, re-sequence)
    /devenv-refine-specifications       (when stakeholder priorities or scope shift)
    /devenv-refine-blueprint          (when architecture changes mid-flight)
    /devenv-groom                  (when a component's internal design needs a delta for in-flight work)
```

**Start here:** `/devenv-write-specifications` (or `/devenv-create-blueprint` if specifications already exist)

---

### Chain F — Design a new component from a blueprint

For building a single new component identified in a blueprint. The grooming step confirms whether component-level design work is actually needed before planning.

```
/devenv-create-blueprint             (or existing blueprint as input)
  → /devenv-groom                   (confirm whether component-level design work is needed)
    → /devenv-design        (if approaches need weighing)
      → /devenv-plan   (task breakdown draws from the current design)
        → /devenv-pair / /devenv-delegate (commissioned autonomous mechanical run)
          → /devenv-commit → /devenv-open-pr
```

**Start here:** `/devenv-groom` (if blueprint already exists)

---

### Chain G — Document an existing system, then plan future work

For undocumented or poorly documented systems that need to be understood before any new work begins. Document first, then use the output to bootstrap planning.

```
/devenv-document                     (understand and write up the existing system)
  → /devenv-create-blueprint         (if architecture changes are coming)
  → /devenv-write-specifications      (if functional specifications need to be defined)
  → /devenv-plan   (if a specific deliverable is already defined)
```

**Start here:** `/devenv-document`

---

### Chain H — Existing-component feature discovery to delivery

For adding a feature to an existing component when the implementation approach is not yet clear. Start with grooming; use /devenv-design only when one bounded question needs deeper option-weighing; then flow back into plan updates and execution.

```
/devenv-groom
  → /devenv-design            (only when one bounded blocker needs deeper option-weighing)
  → /devenv-groom                     (when the component design artifact needs updating)
  → /devenv-plan or /devenv-refine-plan
    → /devenv-pair / /devenv-delegate (commissioned autonomous mechanical run)
```

**Start here:** `/devenv-groom`

---

### Chain I — Design/research artifact to delivery

For work that starts from a /devenv-design or /devenv-research artifact, route through grooming first to produce coordination slices before planning execution details.

```
/devenv-design or /devenv-research
  → /devenv-groom                     (capture design delta + issue attack plan)
    → /devenv-plan   (one selected issue slice)
      → /devenv-pair / /devenv-delegate (commissioned autonomous mechanical run)
```

**Start here:** `/devenv-groom` (unless grooming already exists for the artifact)

Direct-plan exception:

- If the user explicitly chooses to skip grooming and provides sufficient context, start with `/devenv-plan`.
- Side-stream artifacts may be provided whether or not grooming exists; they inform planning but do not direct scope.
- If a grooming artifact exists, grooming remains the directing source for scope/slice boundaries.

---

### Chain J — Plan trouble during execution

For work already in execution when the plan starts to hurt. Route by problem size rather than sending every problem back through the same step.

```
/devenv-pair or /devenv-delegate (commissioned autonomous mechanical run for either)
  → stay in execution                     (small local problem / question)
  → /devenv-design            (single bounded blocker)
    → /devenv-refine-plan
      → back to execution
  → /devenv-groom                     (accumulated questions / architectural drift)
    → /devenv-refine-plan
      → back to execution
  → /devenv-refine-blueprint             (if grooming finds the real problem is upstream)
    → /devenv-groom
      → /devenv-refine-plan
        → back to execution
```

**Start here:** stay in the current execution skill unless it is clear that the problem is larger than a local plan update

---

## Fork extension guide

To extend this catalog after forking:

1. **Add a skill row** to the appropriate category table above. Use the same column format: skill name (with `/`), one-line purpose, 2–4 USE WHEN trigger phrases (comma-separated), NOT FOR clause.

2. **Create a new category** if the skill doesn't fit any existing one — add a new `## Category: <Name>` section before the Chains section.

3. **Add a chain** if the new skill participates in a multi-step workflow — follow the chain block format with a `**Start here:**` line.

4. The `devenv-help` skill reads this file at question time, so no changes to its SKILL.md are needed for simple additions. If the skill requires new Q1 options (a new work stage), update the question protocol in `devenv-help/references/routing-mechanics.md` as well.
