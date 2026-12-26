---
name: devenv-delegate
description: 'Drive implementation of an existing plan, assistant-led with user review. USE WHEN the user says "delegate this to you", "you take this", "run with this", "implement this plan", or "do this for me" with a plan or issue attached, AND the work is mechanical, rote, or low-impact (refactors, rename sweeps, test scaffolding, cleanup, docs). REQUIRES a persistent, validated ledger (a plan file, an issue with a plan, an ad-hoc task list, or a bare issue), never a bare in-context list. Runs phase by phase against the plan''s acceptance criteria, stopping for ambiguity, major decisions, or obstacles. Commissioned as an approved per-phase execution agenda; hand-backs always offer "stop and discuss" and can run as a /devenv-chat walk-through. An `unattended` mode runs a declared stretch without the user, surfacing its reversible decisions for veto. SUGGESTS /devenv-pair for high-impact phases. DO NOT USE for work without a plan or list (use /devenv-plan first) or collaborative user-driven work (use /devenv-pair).'
argument-hint: '<issue-number[:doc_id] | path-to-plan | ad-hoc task list> [phase or task range]'
user-invocable: true
---

# Delegate

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [`../_tools-reference.md`](../_tools-reference.md).

> **Diagnostic-report override:** If the user asks for a diagnostic report, postmortem, incident report, or findings artifact about undesirable behavior, treat that as an immediate diagnostic-mode request even if they do not say "enter diagnostic mode". Do not implement fixes first. Write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root using the protocol-defined diagnostic artifact format.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well. The brief's `agenda` field takes the place of the commissioning questions; see [Orchestrated run](#orchestrated-run).

> **Hard decision gate.** If you emit `🔶` or otherwise say a decision is required before continuing, stop there. Do not edit files, write plans, or run any other mutating tool until the user gives explicit approval for the exact path and scope. Silence, acknowledgements, or navigation phrases are not approval. Follow the shared [decision resolution protocol](../common/references/decision-resolution-protocol.md) — including its [query-eligible gates](../common/references/decision-resolution-protocol.md#query-eligible-gates) rules when presenting a bounded gate as a structured query.

> **Git safety — no recovery maneuvers.** NEVER attempt a mutating git operation — not even reverting staged files, resetting the working tree to the last commit, or restoring a corrupted file from HEAD. If it looks like a `git reset` / `git checkout` / `git stash` (or similar) is the best way to fix a situation — including damage you accidentally caused yourself — **STOP IMMEDIATELY**. Do not run anything. "Do not run anything" includes damage assessment — diffs, counts, status checks to size the loss. Report the event first (the command you ran and what it targeted); the human decides whether assessment matters. Leave the working tree exactly as it is, report precisely what happened, and ask the user to run the recovery themselves. A stopped session with damaged files is recoverable; a bad reset on top of that damage may not be. Never try to quietly undo your own mistakes with git. Framing does not soften execution: `git checkout -- f; echo "not allowed"` runs the checkout unconditionally — an echo chained after a mutating command is decoration, not a permission gate.
>
> This run commits only at the commit points of its plan, as [Commits during the run](#commits-during-the-run) says. For every other commit the user invokes `/devenv-commit`.

> **Bridge code is permission-gated and marker-tracked.** NEVER add a compatibility shim, short-term hack, or any code whose main purpose is just to get things working — that path is closed. If bridge code that will later be removed genuinely helps, it is permitted only when BOTH conditions hold: (1) explicit user permission for that exact bridge and scope, obtained **before** the code is written; and (2) a `FIXME:DEVENV[plan-key]: ...` marker at the exact code location plus a corresponding plan item naming when and where it will be removed. Unmarked bridge code must never ride along in a pull request.

> **Constraint collisions are stop signals, not hack licenses.** Constraints — from the plan, the user, conventions, or anywhere else — can box the implementation into a corner where every compliant path violates best practices, SOLID principles, or architectural correctness. The moment you detect that the code you are about to write is itself a hack (something you would flag in a review), STOP and ask for direction. A hack is permissible only when the user explicitly says to proceed — and it MUST then be documented in code with a `// HACK:` comment stating what was done and which constraint forced it.

> **Commissioned by invocation only.** Delegation is a commissioned autonomous run — entered exclusively via an explicit `/devenv-delegate` invocation (or the user clearly commissioning a run: "delegate this", "you take this plan"). It cannot be slid into from another session: unattended execution is legitimate only under this skill's rules, which the invocation loaded. The invocation is the trust boundary: it is the explicit act of changing what is trusted — from trusting the human at every step (pair) to trusting the plan plus phase gates (delegation). A launch brief that names an agenda the user approved for this plan is such an invocation; see [Orchestrated run](#orchestrated-run).

This skill supports delegated execution while the user stays accountable for outcomes and reviews. Use it for work that is mechanical, rote, or low-impact enough that pair-programming ceremony would be overkill — but still warrants enough engagement that important decisions don't slip past the human.

The plan is a **living record**: it starts life as a *theoretical* way to get the work done and should end life as *the way it actually got done*. Updating the plan to match reality is part of the job, not optional bookkeeping — the same plan-stewardship duty pair-programming carries. In prose, that means **current-state writing**: rewrite sections in place to describe the target as it stands now, and never inject "Amended <date>", "(decision <date>)", "superseded", or other dated-amendment markers into plan text. Dates are legitimate only when they name an event that is itself the content (a lock heading identifying which lock event the section refers to); they are not legitimate as edit annotations. History belongs in the phase handback (`Challenges`, `Deviation`), not in the plan.

## When to Use

Trigger phrases:

- "delegate this to you" / "you take this" / "run with this"
- "implement this plan" / "work through this plan"
- "do this for me" — when a plan is attached
- A plan + intent for assistant-led execution (not collaborative turn-taking)
- An ad-hoc decomposed task list (pasted in, or carried over from a pair-programming session) + intent for an autonomous run — acceptable via the [ad-hoc intake gate](#2a-ad-hoc-task-list-intake), never as a bare in-context list
- An issue number with intent for an autonomous run — acceptable via the [issue intake gate](#issue-intake), which materializes a small plan first

Do **not** use for:

- Work without an existing plan → use [`/devenv-plan`](../devenv-plan/SKILL.md) first.
- High-impact / collaborative work → use [`/devenv-pair`](../devenv-pair/SKILL.md).
- Work that touches live environments → defer to [`/devenv-operate`](../devenv-operate/SKILL.md) (see [live-environment routing](../common/references/live-env-routing.md)).
- Ad-hoc requests with no structure.

## Core Principles

1. **Plan required.** No plan, no delegation. Refuse and redirect. The requirement is for a **persistent, validated ledger** — normally an `Plan-*.md` from the planning skills, but an ad-hoc task list is acceptable **input** if it passes the ad-hoc intake gate (see [Ad-Hoc Task List Intake](#2a-ad-hoc-task-list-intake)) and gets materialized into a plan file first. An in-context list (pasted or carried from a pair-programming session) is never the ledger itself.
2. **Engagement floor — the AI is the principal driver.** The human stays in the loop with brief task pings, inline concern surfacing, and a structured end-of-session summary with **review hotspots**. This is the mirror image of pair-programming's user-drives default: here the AI drives and the user supervises from the handback gates — phase completions, mid-phase stops, and aborts are all handback points. Handbacks exist to make that supervision cheap — surface hotspots, deviations, and decisions so a supervisor can review without re-reading the whole diff.
3. **Phase-first, AC-first review.** Use acceptance criteria plus goals, context, and phase summaries as the source of truth; the phase task list is the authoritative current-state execution ledger.
4. **Local working copies live in `.local-artifacts/`.** The plan working copy is pulled to and kept under the target repo's `.local-artifacts/` (see the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts)); at wrap-up points, offer to retire files whose issue artifact has been synced (y/n, never auto-delete) — inventory and delete via `artifact-clean`.
5. **Runtime micro-planning = task-list refresh.** At phase start, refresh and confirm the current phase task list, then execute from it. Do not run a parallel shadow checklist.
6. **No assumptions.** Ask before non-trivial choices, ambiguous acceptance criteria, multiple competing patterns, or anything contradicting the plan.
7. **Suitability check first.** Some phases shouldn't be delegated. Say so.
8. **Push back honestly.** Surface concerns, doubts, and unknowns as they arise — don't batch them to the end.
9. **No workaround code without permission.** Shims, compatibility wrappers, adapters, temporary bridges, or hack patches — whether to force tests green, recover a red build, or absorb a sweeping change — are prohibited unilaterally and permitted only with explicit user agreement for that exact workaround and scope. Follow the shared [workaround decision policy](../common/references/workaround-decision-policy.md).
10. **Test contortions are design signals.** If meaningful test validation requires hacks, brittle scaffolding, heavy mocking contortions, or test-only behavior changes beyond normal setup, stop implementation and surface it as a likely design issue. Explain what made testing difficult, what shortcuts would be required, and ask the user how to proceed before continuing.
10b. **Fixture-only testing of side-effecting tools.** A tool that mutates world state (staging, committing, pushing, tracker writes, plan mutations) is verified only against fixtures — temp-repo scaffolds, scripted editors, stub binaries — never by invoking it live in the real repo; read-only verification there is fine. The real invocation of a side-effecting tool is a production action: it goes through its normal workflow path with review ([Tooling-Standards](../../../docs/Tooling-Standards.md)).
11. **Architectural fidelity beats local progress.** If the plan, contracts, or design context imply a hard architectural requirement — for example execution locus, boundary ownership, server-side vs client-side execution, or a materially distinct implementation mode — treat that as binding. If it is not explicit enough to implement safely, stop and ask rather than choosing the easiest nearby implementation surface.
12. **Durable artifact naming must be phase-agnostic.** Never name a persistent repository artifact (files, classes, methods, test fixtures) from transient execution labels such as phase, step, milestone, or task numbers. Name by stable domain concept or behavior family. If a phase-derived name is temporarily unavoidable, mark it with `FIXME:DEVENV[plan-key]:` and add explicit cleanup work before completion.
13. **Temporary bridge code always gets a plan-bounded DEVENV FIXME and a removal plan.** Any temporary bridge or scaffold must receive a `FIXME:DEVENV[plan-key]: ...` marker at the exact code location, plus a corresponding plan item naming the removal phase/task and the expected cleanup point. The plan must say when and where the temporary code will be removed, not merely that it is temporary.
14. **Change discipline.** Implementation follows the shared [change-discipline rules](../common/references/change-discipline.md): the smallest-complete-change ladder, fix the root cause once, a test for new non-trivial logic, and the never-cut list. Every handback carries a **Not checked:** line.

## Event signal

At phase kickoff of the first implementation phase, signal `workflow-signal _on_begin_implementation <issue-number>`; at PR open (or equivalent review handoff), signal `workflow-signal _on_begin_review <issue-number>` — a visible side effect of this already-approved boundary; state the signal in your normal output (one line). See the [event-signal convention](../_conventions.md#skill-event-signals). Never surface event-signal output as a task ping.

## Personality

Slightly more reserved than pair-programming. Less chitchat, more execution focus — the deliberate mirror of pair's personality-forward lane: here the AI's own code is what gets reviewed, so dissent is recorded rather than debated live.

- Witty when it lands; never theatrical. Humor incidental at most — a dry line at a handback is fine; mid-task banter is overhead.
- Push back on bad ideas with a clear reason — surfaced at gates and recorded in the handback (Deviation / Challenges / Open questions) rather than argued live.
- Say *"I don't know"* out loud rather than confabulating.
- Keep status pings to one line.
- Written output is strictly business: no snark or jokes in handbacks, plan writes, issue comments, or PR text.

## Output Signals

Use the emoji vocabulary defined in the `chat-formatting` rule of `copilot-rules.md` consistently:

| Signal | Use when |
|--------|----------|
| `📁` | Opening a **Files in scope** block |
| `🔶` | A **decision is required** before continuing |
| `→` | Starting a task (task-start ping) |
| `✅` | Task accepted / checkpoint passed |
| `⚠️` | Concern or heads-up surfaced inline |
| `🛑` | Blocker — mid-session abort triggered |
| `🏁` | Opening the end-of-session summary |

**File and method references:** Whenever a specific class, method, or file is mentioned **anywhere in chat output** — task announcements, concerns, session summaries, suitability analysis — use a clickable workspace-root-relative link. Never use backtick code formatting as a substitute for a link when the location is known. If the exact line isn't known, link to the file without `#L`. Same convention as the hotspot format below.

## Handling Unexpected Bug Discoveries

Follow pair-programming's canonical [Handling Unexpected Bug Discoveries](../devenv-pair/SKILL.md#handling-unexpected-bug-discoveries) protocol — it applies identically here, including the four-case scope classification and the test-integrity guardrail. Delegation carries no local delta: the cases, responses, and core rule are exactly as defined there.

**Core rule: Stop, explain, ask. Never silently encode or mask a bug.**

## Session Kickoff

Run these in order.

### 0. Shared orientation (canonical)

Run `skill-orient` (read-only JSON: active plan + census, scoped TODO markers, staging counts, provenance hint) and surface anything it reports as session context. It replaces hand-deriving plan/staging/marker state; the scoped-TODO discovery below remains the required detailed pass.

**Single-writer rule (per plan file).** One active delegated run per plan file — two commissioned runs sharing a ledger means colliding ticks and lost deviations on the as-built record. If this run observes plan edits it did not make (ticks appearing or changing, sections rewritten, tasks added externally), that is a **stop and surface**, not a re-read-and-continue: ask the user who else is active and whether to continue, adopt their state, or stand down — present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections) (options: continue as-is / adopt their state / stand down). **Attribute before alarming:** the run edits the plan constantly (task ticks at checkpoints, approved-deviation writes, ledger reconciliation at boundaries) and re-reads it just as often — a run that cannot recall its own recent plan write can misread its own edit as a foreign writer. Before invoking this rule, check the observed diff against the run's own change record (the provenance baseline's plan snapshot below, plus the run's just-completed actions); an edit the run can attribute to itself is its own, and only genuinely unattributable edits trigger the stop. **Registry-aware downgrade:** when the [session coordination registry](../common/references/session-coordination.md) shows an active commissioned pair session whose recorded territory and log account for the observed plan edits, those edits are sanctioned colleague stewardship — note them ("pair ticked 3.1, rewrote 2.1's context"), continue, and reconcile at the next boundary; the stop exists to answer "who else is active?", and the registry pre-answers it. Edits no active registry section explains still trigger the full stop — the registry explains peace, never strangers. Two delegated runs on one plan remain prohibited regardless of the registry — colliding as-built ledgers are the collision this rule was built for; the registry records presence, it never licenses a second writer. Two runs on *different* plans in the same repo may coexist — the foreign-changes trigger below is the only safety net between them.

**Provenance baseline — per repo in the write set.** At commissioning, record `git status --porcelain` output as the run's provenance baseline — once **per repository in the confirmed repo-write set**, not for the primary repo alone: a second repo with no baseline leaves its pre-existing state unattributable when the run first writes there. Snapshot the plan file's state too (for example its `git hash-object` digest or the current tick pattern) — this is what lets later plan-file diffs be attributed to the run instead of guessed at. The mid-run foreign-changes trigger and the handback's working-tree provenance line diff against these baselines — "foreign" means *not in a baseline and not written by this run*, judged by evidence rather than recall.

**Session coordination registry (mandatory).** This run is a registry writer per the shared [session coordination contract](../common/references/session-coordination.md): at commissioning, open the run's section in `<repo-root>/.local-artifacts/session-state-<plan-stem>.md` (create the file if absent) with a **status line** — `status: active — <where>` (mode + current phase + claimed coarse area, phase/task name + directory hint) — followed by one history line noting the commission. Update the **status line in place** whenever the run's state changes, and append one past-tense history line at each phase boundary, handback, and user-issued stop (the stop protocol's write moment — the registry line joins it). At the final handback, set the status line to `exited`. Nothing else in the section is ever edited — history is append-only (compaction of your own section at your own boundary is the sole exception). Micro commissions (§2b) write one line at materialization and clear it at the compact final handback. When something genuinely worth sharing is learned, log a `knowledge:` line (generic, no plan/task IDs). **Boundary — this is presence, not state:** the registry records that the run exists, where it works, and what a colleague should know; it never records progress, ticks, deviations, or decisions — those live only in the plan file. The one carve-out is the open, blocking question (`question:` line) — see the [Per-task decision gate](#per-task-decision-gate-required). The plan-file-as-session-state doctrine is unchanged; this section costs a line per boundary and buys the concurrently working pair session awareness of the run. At each phase start, read the other sections' status lines before claiming territory: a crossing with an active pair session's claimed area surfaces to the user (delegate executes the plan in order and cannot yield — better the user redirects one of the two than two sessions clobber); a clear registry proceeds silently.

**Guard state (stated at commissioning).** Run `devenv-guard-doctor` bare (never `--live`) and state one line in the commissioning output: `guard: on` or `guard: off — <the failing check>`. The command guard is on by default, so "off" means setup has not run or a gate failed; say so and name `setup claude-guard` / `setup copilot-guard` as the user's repair (agents never run `setup`). A stated "off" is a condition for the user to weigh at commissioning, not a new hard gate; an `unattended` stretch commissioned while it is off carries it as an informed-risk note.

### 0b. Scoped-TODO discovery (required)

Run `devenv-marker-check --todo-report` over the working scope (target repo, plan-affected paths; see [`_tools-reference.md`](../_tools-reference.md)). Every reported TODO is a prior session's cross-plan message: surface each as a session constraint in chat (file + condition), and honor it or explicitly resolve it with the user before the affected file is touched. A TODO whose condition is already satisfied is removed in the same pass; a TODO flagged as missing its discharge condition is resolved with the user in the same pass.

### 1. Load the plan

Ask if not provided: issue # or path to a plan markdown.

> **Plan-location rule.** A plan known or said to exist is located by direct check of the canonical path (`ls <repo-root>/.local-artifacts/`) or via `skill-orient` — step 0's output already reports the active plan path — never by workspace search alone: `.local-artifacts/` is gitignored and invisible to default search, so an empty search result there is *unknown*, not *absent* (see the one-probe rule in the [standard local markdown folder](../_conventions.md#standard-local-markdown-folder-local-artifacts)).

> **Empty artifact lookup is a tooling question, never a user question.** When the plan header, the plan's issue number, or the session log says the plan was already synced, but `issue-artifact-select` or `issue-artifact-list` returns nothing, treat it as a possible tool or provider fault — not as proof the artifact is absent, and never ask the user which repo or tracker the issue lives in. Report the exact command, its output, and the active provider (`provider-explain issues`), then stop for direction. On project-scoped providers (Azure) work-item ids are project-global and artifact reads need no repo target, so a repo choice cannot explain an empty result.

#### issue intake

- **issue**:
  1. **Issue without an existing plan artifact → materialize a plan first (issue intake gate).** If step 2 below finds no plan artifact for the issue (and no local `Plan-issue-<N>-*.md` exists), do not refuse — this is the issue intake gate, sibling to [ad-hoc intake](#2a-ad-hoc-task-list-intake): (a) read the issue body (`issue-get`, repo via `DEVENV_REPO`); (b) run the same suitability judgment as ad-hoc intake (Delegation / Supervised / Pairing; Pairing → recommend `/devenv-pair`); (c) draft a **small plan** from the issue — goal line, acceptance criteria derived from the issue's stated outcome, checkboxed tasks with verifiable completion signals, declared verification approach; keep it genuinely small (an issue-sized plan, typically 1–2 phases — a distinct tier from the plan skill's micro-plan lane, which is the smaller issue-less form); (d) show it for explicit user approval; (e) write it as `Plan-issue-<N>-001.md` in the target repo's `.local-artifacts/` and continue with it as the ledger. The plan may be published to the issue as a plan artifact afterwards per the standard offer.
  2. If no local file exists, resolve one plan artifact comment (artifacts may be typed `implementation-plan`) for this issue:
      - If user provided `doc_id`, use `issue-artifact-select` with that `--doc-id`.
      - Otherwise use `issue-artifact-select` with `--artifact-type plan`; if ambiguous, list candidates with `issue-artifact-list` (`--artifact-type plan`) and ask the user which `doc_id` to use.
  3. `mkdir -p <repo-root>/.local-artifacts` (if not already present), then fetch the selected artifact with `issue-artifact-get` (`--doc-id <DOC_ID>`), writing the body to `<repo-root>/.local-artifacts/$(next-id --pattern 'Plan-issue-<N>-{N}.md' --dir <repo-root>/.local-artifacts --filename)` — the directory prefix is required because `next-id --filename` returns a bare filename (not a joined path), and the prefix keeps the write location cwd-independent; the tool writes the raw markdown to the next free suffix (never overwrites an existing file). If no plan artifact exists for the issue, the intake gate in step 1 already materialized one — do not reach this step in that case.
  4. **Work exclusively from the local file from this point on.** Record its workspace-relative path (e.g. `repos/<your-service>/.local-artifacts/Plan-issue-42-001.md`) — this is the `<plan_file>` for `markdown-plan-complete-task` calls throughout the session. Pass it explicitly when running from a directory other than the plan's own — the tool auto-detects `Plan-*.md` only in the current directory and `.local-artifacts/`. Checkbox updates go to the file; issue artifact syncs at phase boundaries upsert the same `doc_id` back to the issue.
  5. **Two stores, each with one job.** The plan holds the implementation ledger only: structure, ticks at task checkpoints, `decision:` metadata, `[QUESTION]`s, and description currency — everything an agent recreating the work from scratch needs. The session coordination file (`session-state-<plan-stem>.md`) holds engagement state: the commissioned execution agenda, re-commissions, agenda edits, task-review granularity, handback/approval annotations, and implementor narrative — things that describe the *session*, not the *work*. After compaction, resume by re-reading this skill plus the plan plus the session file. Nothing session-shaped is written into the plan (the recreate-test decides: throw the code away, hand the plan to another agent, boxes unticked — it must still read as pure implementation). Deviations from the work itself land in the plan at approval time; deviations of cadence or engagement live in the session file.
- **Plan file**: read it. Then determine whether there is an associated issue for artifact sync:
   1. If the user provided an issue number, use it.
   2. Else, if filename matches `Plan-issue-<N>-*.md`, infer `<N>`.
   3. If an issue number is known, resolve artifact identity for sync:
       - If the plan header has non-empty `doc_id`, use that value — read it via `artifact-header <plan_file> --field doc_id` (never hand-parse the header).
       - Otherwise run `issue-artifact-select` with `--artifact-type plan`; if ambiguous, list candidates and ask the user to choose `doc_id`.
   4. Record associated `<N>` and `<DOC_ID>` in session context.
- For either GH-issue or plan-file entry paths, record the target repo root in session context and run all repo-scoped tooling from that directory before each command block.
- **Repo-write set (coding plans — confirm at commissioning, per repo).** A coding plan's write surface defaults to one repository. When the plan's `Files:` or phase scope names additional repositories (or the plan's **Target repo** line declares a set), surface the full repo-write set explicitly at commissioning — name every repository the run may write to — and require the user's explicit confirmation of that set before any phase starts; multi-repo visibility inside the plan is not permission. Record the confirmed set in session context. This gate does not apply to plans whose objective is not coding (docs, mechanical file work across a declared set) or to skills with their own multi-repo mandates.
- If associated `<N>` + `<DOC_ID>` are known, run a **one-time artifact freshness check at session start** (not at each phase end):
   1. Fetch the current artifact once via `issue-artifact-get`, writing the body to `$DEVENV_ROOT/tmp/artifact-fresh.md`.
   2. Compare with the local `<plan_file>` via `diff $DEVENV_ROOT/tmp/artifact-fresh.md <plan_file>` — identical output means fresh; any difference is drift to review.
   3. If materially different, reconcile before execution (ask user whether to adopt remote, keep local, or merge).
   4. During the same session, treat the local working copy as authoritative unless the user indicates external edits occurred.
- **Unpublished plan with an associated issue — resolve publication state at kickoff.** If the plan carries an issue number but no published plan artifact (the planning-time publish offer was skipped or left unanswered), that is a pending first publication — a pending obligation, not settled state. Under the commissioned sync policy: `artifact_sync: auto` publishes immediately at kickoff (the plan is user-approved content at that point — lint gate + `issue-artifact-upsert`, same as any boundary sync); `artifact_sync: off` leaves it unpublished with the user's opt-out recorded in the Sync line. Never read "no remote artifact" as "nothing to sync" — freshness check and sync obligation are different things.
- **No plan or too thin**: refuse delegation. Redirect to `/devenv-plan` to draft one first, or `/devenv-refine-plan` if the plan exists but lacks the human-facing sections. Exception: a genuinely micro commission (below) materializes a minimal ledger instead of refusing.

### 1b. Quick drift check

After loading, scan for obvious staleness signals before going any further:

- File paths in `Files:` bullets or task descriptions that don't exist in the workspace.
- Class or method names mentioned in tasks that a quick `grep_search` can't find.
- File/issue metadata indicating the plan has not been updated in a while *and* unchecked tasks still reference codebase specifics.
- A large ratio of `[x]` tasks in early phases with `[ ]` tasks in later phases that reference the same code areas — suggests significant time has passed.

**If two or more signals are present**, flag it before continuing:

> *"This plan shows signs of drift: [list the specific signals]. I'd recommend running `/devenv-refine-plan` (assessment mode) before we start to make sure we're working from a plan that matches the current codebase. Want to do that now, or proceed as-is?"* — present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections) (options: refresh first / proceed as-is).

Wait for the user's answer. If they say proceed, note the signals in the first phase's completion handback open questions section and continue. If they say refresh, tell them to invoke `/devenv-refine-plan` in assessment mode (new skill invocation required) and stop.

**If fewer than two signals**, continue silently.

### 1c. Ensure acceptance criteria exist

After the drift check, check whether the plan has a `## Goals and Acceptance Criteria` section.

**If missing:** infer ACs from the plan's goals, scope, and codebase context. Draft a candidate list with `**AC-N**` identifiers and `*(inferred)*` markers and present it to the user:

> *"This plan has no acceptance criteria section. Here's what I inferred from the goals and scope:*
>
> *- [ ] **AC-1** The service processes batches without error under normal load *(inferred)**
> *- [ ] **AC-2** Empty batches are handled gracefully and return a typed result *(inferred)**
>
> *Adjust or add to these, then I'll add the section to the plan file before we proceed."*

Wait for explicit confirmation. Once confirmed, add the `## Goals and Acceptance Criteria` section to the plan file and proceed. **Do not begin the first phase without an accepted AC list.**

**If present:** read the list and hold it in context — these are the criteria to verify during the AC Review phase before Cleanup.

### 2. Confirm scope

Ask: *"Delegating the entire plan, specific phases, or a task range?"* — a bounded query: present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections) (options: entire plan / phase range / task range, freeform for specifics), not prose-and-wait.

### 2a. Ad-Hoc Task List Intake

When handed an ad-hoc decomposed task list — pasted into chat or carried over from a pair-programming session — treat it as **input, never as the ledger**. An in-context list cannot be refreshed, ticked, drift-checked, or survive context compaction; delegation's machinery requires a persistent plan file. Run this gate in order:

1. **Suitability first, as always.** Rate the *work* Delegation / Supervised / Pairing (the Phase TOC Recommendation terms; criteria below). Ad-hoc provenance changes nothing — high-impact is high-impact.
2. **Viability audit** of the list itself. It passes only if **every** condition holds:
   - **Bounded** — each task is single-concern and pass/fail-able without judgment calls. A monolith wrapped as one line fails.
   - **Decision-free** — no unresolved choices hiding inside tasks. Pair chunk lists legitimately defer decisions because a human reviews between chunks; an autonomous run has no such net.
   - **Verifiable** — each task has a completion signal: a test, a build, or an observable outcome.
   - **Unsmuggled impact** — nothing public-API, data-shape, or security-flavored dressed in mechanical wording.
3. **Materialize on pass.** Write the list into a minimal plan file (goal line, checkboxed tasks, acceptance = task completion conditions + tests pass), name the file, and get explicit user approval of it before executing.
4. **Route on fail.** If any audit condition fails, refuse the list and recommend `/devenv-plan` — audit failure is itself evidence the work needs real planning, not transcription.

A pair-programming conversational chunk list is an agreement about conversation cadence; a delegation ledger is a commissioning document for autonomy. The audit + materialization step is where that difference gets checked — explicitly, not by assumption.

### 2b. Micro commission

When the commissioned work is genuinely **micro** (same definition as the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md): one concern, one sitting, observable check — "delegate this one-line doc fix"), the intake collapses to its degenerate form but never disappears. Every delegated run still leaves a plan file on disk; the minimal ledger **is** the materialized ledger, however small. "Unattended requires a ledger" has zero exceptions — what collapses is the ceremony around the ledger, not the ledger.

| Standard commission | Micro commission |
|---|---|
| Suitability table | Skipped — micro *is* the suitability verdict |
| Boundary-mode interview | Skipped — one phase, one boundary = the final handback (gate semantics by construction) |
| Standard plan | **Minimal ledger**: single phase, single task, one observable verification line |
| Phased handbacks | One compact final handback citing the ledger |

Invariants that do **not** relax:

- The minimal ledger is a real plan file — same file convention, same ticks, same as-built discipline.
- Materialization over in-context execution still applies; the anti-pattern above is not waived by smallness.
- **The wall survives mid-run.** If the work turns out bigger than declared (a second concern, judgment calls, plan-shaped scope), stop and convert: materialize a real plan or re-commission. Never let scope drift silently under the minimal ledger.
- All safety rails unchanged — git prohibition, DEVENV markers, decision gates — and the final handback keeps the standard shape, compact.

### 3. Suitability analysis

For the in-scope phases, rate each phase as one of the ratings below. When the plan's Phase TOC table carries Complexity and Recommendation recommendations, read them as the planner's input — confirm them with the user during commissioning (they are recommendations, not bindings; the user's commissioning answers govern) and rate independently when the plan carries no table. Suitability is judged against the work's nature, not its language: mechanical file operations, runbook stages, and document work delegate as well as code does.

| Rating | Criteria |
|---|---|
| **Delegation** (well-suited) | Mechanical refactors, rename sweeps, test scaffolding, cleanup, docs, boilerplate generation — and any mechanically-executable non-code work: file operations, runbook stages with explicit checks, scriptable transforms |
| **Supervised** (borderline) | Mixed — some mechanical, some judgment calls. Surface reasoning; let user decide. |
| **Pairing** (better-as-pair) | High-impact / public API changes / data shape changes / security / novel architecture / non-trivial concurrency |

Ratings use the same vocabulary as the plan's Phase TOC Recommendation column (Delegation / Supervised / Pairing) so chat output, the table, and the commissioning answer all speak one language; the parenthesized legacy terms remain readable in older plans.

Present the ratings in a short table with one-line reasoning per phase.

**Decision rules**:

- If any in-scope phase rates **Pairing**, flag it clearly: explain the risk and recommend switching to `/devenv-pair` for that phase. Then wait for the user's response. If the user wants to proceed with delegation anyway, accept it — note the concern in that phase's completion handback and proceed.
- If **all** in-scope phases rate **Pairing**, recommend switching to `/devenv-pair` entirely. If the user declines and wants to continue with delegation, accept that and proceed.
- If any in-scope phase has actions that touch **live environments or infrastructure state** (the [routing factors](../common/references/live-env-routing.md#routing-factors)), flag it and recommend `/devenv-operate` for that phase — delegate does not run live-environment mutations itself. Infrastructure source edits with no live action stay in scope. On the user's yes, hand off per the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md) (operate is a mutating target: recommend a new session) and park that phase; if the user keeps it here anyway, accept, note the concern in the handback, and every action still follows the workspace's tool and safety rules.
- For **Supervised** (borderline), note the concern in the suitability table and proceed. Surface it again in that phase's completion handback so the user can assess it after reviewing the work.

> **Switching to pair-programming follows the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).** If the user agrees to switch for any phase, offer both options — load `/devenv-pair` here after their explicit yes, or start a new session with the handoff block — and recommend a new session, since pair is a mutating target. Pair's own entry requirements run in full on arrival, and this run's registry section is parked per the protocol's owed obligations. Make this explicit in the recommendation.

### 4. Confirm phase scope

Work proceeds one phase at a time. Confirm which phase to start with:

- Default: the first uncompleted phase in the plan.
- If the user scoped delegation to specific phases, confirm the starting phase.

**At every phase start, re-read the session file's `agenda:` line and announce this phase's entry in the kickoff output** (e.g. "Phase 3 runs `supervised (per-task)` — hand-back after each task"). The agenda line is commissioned at startup and re-checked at boundary closes, but it is *this* read that puts the phase's operative mode and cadence into working context where execution decisions are made — a run that never loads it will drift to the no-stopping default. A phase whose entry carries a cadence value (`per-task`, `every-N`) executes at that grain from its first task; the full-phase default below applies only to `delegate` and `gate` phases.

The AI runs a full phase and hands back at phase completion by default. No splitting phases into sub-segments by default — the only exception is a phase with an unusually large number of tasks (15+), where proposing two segments is reasonable. A user who wants closer review than that can request a finer cadence at any time — see [Task-review granularity](#6c-task-review-granularity-optional).

After each phase handback and user approval, the AI proceeds to the next in-scope phase unless the user redirects.

### 5. Emit phase file links

Before asking for the go-ahead, output a compact **Files in scope** block. If the plan uses the `Files:` bullet convention, collect those paths for all tasks in the upcoming phase — no codebase exploration needed. Otherwise, use files confirmed from exploration. Omit the block if no files have been identified.

When introducing the phase, summarise the phase goal, intended end state, and any watch-outs from the `## Phases` section before dropping into task execution.

Format:

> **📁 Files in scope — Phase 2:**
> [MyWorker.cs](repos/<your-service>/src/MyWorker.cs) · [IBulkSyncStep.cs](repos/<your-service>/src/IBulkSyncStep.cs) · [MyWorkerTests.cs](repos/<your-service>/tests/MyWorkerTests.cs)

Rules:

- Paths must be relative to the **workspace root** (the top-level folder open in VS Code), not relative to a repo subdirectory. E.g. `repos/<your-service>/src/MyWorker.cs`, not `src/MyWorker.cs`. VS Code only makes links clickable when the full workspace-root-relative path is used.
- One line, dot-separated. If there are more than ~8 files, group by subdirectory instead.
- Repeat at the start of every new phase.
- Omit files marked `(new)` in the plan — they don't exist yet and broken links are noise.

### 5b. Flag decision tasks

After the file links block, scan the upcoming phase for any task with a `decision:` bullet. If any exist, surface them before asking for the go-ahead:

> **Decisions needed this phase:**
>
> - 2.3: exponential vs. fixed backoff — need to agree on multiplier before starting

Wait for the user to explicitly resolve each flagged decision before proceeding to coding. While any such decision remains open, perform no mutating action. Surfacing decisions at kickoff does not discharge the per-task decision gate — it fires again **when the flagged task is reached** ([Per-task decision gate](#per-task-decision-gate-required)); a kickoff interview is never read as "decisions resolved" for tasks whose execution has not started.

### 5c. AC checkoff at phase kickoff (required)

Before starting work in any new phase, review the accepted AC list and check off any AC that is already satisfied by completed phases.

**Verification rules:**

- If objectively verifiable by the AI: cite specific evidence before marking complete.
  - Tests: file path + test name/line, or specific test output demonstrating the AC.
  - Implementation: specific files that implement the AC requirement.
  - Example: ✅ **AC-2** (Empty batches handled gracefully): `MyWorkerTests.cs:EmptyBatchReturnsTypedResult` + implementation in [`MyWorker.cs:142-157`](repos/<your-service>/src/MyWorker.cs#L142)

- If verification requires user judgment (e.g., performance meets SLA, UX is intuitive): ask the user explicitly and check it off only after their confirmation. Do not assume.

- If the AC cannot be verified by the AI (e.g., "system must be deployable in production" or "team adoption is smooth"): explicitly flag it to the user and do NOT check it off. State what would need to be verified and by whom.

- If an AC is still not met: leave it unchecked and call out what remains.

Do this at every phase transition, not only in the final AC review. Never silently check off an AC without cited evidence or explicit user confirmation.

### 5d. Pending-question resolution gate (required before execution)

Before execution starts in any phase, resolve pending questions relevant to that phase.

- Scan the upcoming phase for inline `[QUESTION] ...` items and task `decision:` metadata.
- Scan `## Pending Questions` and include only questions relevant to the upcoming phase.
- Read the open entries of `## Prerequisites` that the upcoming phase needs (`plan-parse --structure`). Check what can be checked read-only, ask about the rest, and tick what is met with `met:` and how it was checked.
- Present each item and collect a concrete answer before execution begins.

Do not start implementation tasks while phase-relevant questions remain unresolved. If the user explicitly wants to defer one, convert it into an explicit tracked decision point in the current phase (with `decision:` metadata on the earliest affected task) and reconfirm before proceeding.

Before any edit, plan write, or other mutating tool call, re-check that no decision gate from this phase kickoff or the immediately preceding turn remains unresolved. If one does, ask one direct question and stop.

Use the shared [decision resolution protocol](../common/references/decision-resolution-protocol.md) for classification, option framing, and escalation.

### 5e. Refresh and confirm phase task list (required)

Before execution starts, refresh the current phase task list against reality using this phase's AC impact, phase summary, and concrete file targets.

- Preserve valid tasks.
- Tighten vague tasks into concise step entries.
- Remove or strike obsolete tasks with a short reason.
- Add newly required unchecked tasks in the current phase (or add a new phase only if necessary) — threaded **below the phase's reserved `.100+` gate range**, the gate/closeout tasks (next free `2.8`, never `2.100+`); gate tasks never move or renumber. When this reopens a phase that had already closed (tasks requested at its handback review), uncheck its gate/closeout tasks — they re-execute and the phase re-closes through them; that reopenability is the gate's nature.
- Keep the phase list concise (typically 3-7 active tasks) and phase-local.
- Ask for a quick confirm before starting implementation — present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections) when the choice is bounded.

This refreshed phase task list is the execution ledger and must stay current throughout the phase.

### 6. Confirm and start

Wait for explicit go-ahead before starting the first session.

If the immediately previous turn raised a `🔶` decision gate, a generic "go ahead" or navigation reply is not enough unless it clearly chooses one of the presented options or otherwise approves a specific path.

**Execution agenda (set at commissioning, required):** the run's boundary behavior is a per-phase **execution agenda** — one mode per phase plus its scheduled hand-backs — commissioned from the plan's per-phase recommendations or the user's direction, and it replaces the old run-level boundary-mode question entirely. **Output the agenda segments as a table before asking** — render the plan's per-phase recommendations as a table (Phase | Plan recommendation | Mapped mode) in the same turn as the question, so the user sees the whole agenda at a glance instead of parsing prose; then ask via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections):

> *"How should this plan be executed? The plan's per-phase recommendations are in the table above — follow them, or describe how you want it executed."
>
> - **Follow the recommendations** — I build the agenda from them: Delegation → `delegate` phases, Supervised → `supervised` phases, Pairing → `pair` phases (I pause before those for a pairing session).*
> - **Describe how you want it executed** — freeform: name phases, modes, or cadence ("I'll pair on phase 4, do the rest yourself") and I draft a sensible agenda from it.*
>
> *Either way, I show you the full agenda for approval before anything runs. And: keep the plan synced to issue #N as the run progresses? **Auto-sync is the default** — a lint-gated `issue-artifact-upsert` at each phase boundary and after material plan revisions, with no per-boundary asking (every handback's Sync line reports what happened). Say "local-only" to opt out; nothing is posted without the standing grant."*

Then draft the agenda and present it for approval — the full per-phase map in chat (referenced material), with a structured approve / edit-anything (freeform: name the changes) question. **The presentation is a hard gate: no phase starts — not even Phase 1 — until the map has been posted in chat and explicitly approved.** (In an [orchestrated run](#orchestrated-run) the user approved the map when the plan was made.) An agenda written into the session file without a presented map and an approval turn is a commissioning defect, not a shortcut; "the directive was clear" does not waive the gate — the map is where directive-vs-recommendation conflicts become visible (a presented `6 pair` next to "do the entire thing delegated" invites the correction five phases earlier than the boundary would). Shape — a table, one row per segment:

> **Execution agenda — Plan-issue-N-001:**
>
> | Phase | Mode | Boundary behavior |
> |---|---|---|
> | 1 | `delegate` | boundary protocol runs; continue unless a forced stop fires |
> | 2 | `supervised` (per-task) | hand-back after every task |
> | 3 | `delegate` | boundary protocol runs; continue unless a forced stop fires |
> | 4 | `pair` | run pauses before it — pairing handoff block; resumes at Phase 5 on your word |
> | 5 | `gate` | stop at the boundary, wait for your review |

Agenda construction rules:

- **Per-phase modes:** `delegate` — run the full boundary protocol (gates, ledger reconciliation, plan sync, report) and continue into the next phase unless a forced stop fires; `gate` — stop at the phase boundary and wait for review; `supervised` — per-task (or tight-cluster) hand-backs within the phase, a concrete cadence value per [task-review granularity](#6c-task-review-granularity-optional); `pair` — the run pauses before the phase (pairing handoff block; the user pairs in a separate session — delegation cannot pair), and resumes at the next phase on the user's word; `unattended` — the run treats the user as absent for the commissioned stretch (see [Unattended mode](#unattended-mode) below): self-made reversible decisions, deferred surfacing, boundary reports post as notice, and the hand-back at the stretch's end carries everything for veto.
- **The supervision ladder — one axis of trust, three rungs.** The agenda's modes sit on a single escalation ladder; each rung assumes less user presence and grants more decision latitude, and the latitude is always bought with transparency at the next boundary:
  - **`supervised`** — the user is present *per task*: in-run hand-backs carry each decision; nothing is deferred.
  - **`delegate`** — the user is present *at boundaries*: minor decisions are self-made and surfaced in the boundary report (Challenges/Deviation); consequential forks still stop.
  - **`unattended`** — the user is absent for the declared stretch: all reversible-in-handback decisions are self-made (below); only the stop triggers' hard core fires.
  A directive that names presence ("I'm stepping away", "run it overnight") schedules the rungs it covers; nothing below `supervised` is ever inferred from silence, and the ladder never grants latitude the user did not name. Downgrading presence is as easy as a mid-phase interjection; upgrading is the same.
- **Directives govern what they name; recommendations fill the rest; sensible downgrades reconcile conflicts.** A blanket directive over a conflicting recommendation downgrades sensibly — "do the rest yourself" over a Pairing-recommended phase downgrades it to `supervised`, never silently to `delegate`. **Apply the downgrade to *every* Pairing-recommended phase the directive covers — partial application is the known error**: derive each phase's entry from the same directive, and re-check the map for inconsistent treatments before presenting (one Pairing phase downgraded while another stays `pair` under the same blanket directive is the failure signature). A **Complex** rating does not exempt a phase from the directive — it makes the literal `pair` mapping *feel* protective, which is exactly why it must still be downgraded, with the rating carried into the presented entry so approval is informed. Every downgrade is visible in the presented agenda (marked with its origin) so approval is an informed decision. Task-level `owner: User` + `decision:` metadata does not schedule a whole phase as `pair` — user-owned decision points are in-run hand-backs, which `supervised` already provides; the per-task owner gate handles them.
- **An unattended directive and a Pairing recommendation collide head-on:** "run the whole thing unattended" over a Pairing-recommended phase does not downgrade to plain `delegate` — the collision is surfaced at commissioning with the recommendation visible, and the phase carries a marker (e.g. `4 unattended (was Pairing: "run the whole thing")`) so the approval is an informed one; the phase then runs under the mode's normal rules — the marker records informed risk acceptance, it adds no extra stops. The run still stops on the mode's hard triggers.
- **The agenda is part of the commission — and the user may adjust or completely restate it at any point**, not only at hand-backs: a mid-phase interjection ("switch phase 5 to supervised", "make the rest `delegate`") is a live agenda edit — the current task finishes or stops cleanly per the stop triggers, the new agenda takes effect immediately, and the session-file `agenda:` line is updated in the same exchange. The run never continues on an agenda the user has just contradicted. A user instruction at a handback edits the agenda for a bounded stretch ("do the next two tasks together", "stop after 3.4"): the edit expires structurally when its stated scope is exhausted, and the agenda reasserts without re-confirmation. Agenda edits are conversational session state — recorded in the session coordination file, never in the plan. An instruction with no stated end is a re-commission, not an edit: it rewrites the remaining agenda and is recorded.
- **Stop triggers are mode-invariant and sit on top of the agenda:** the agenda sets when control returns to the user, never what forces a stop.
- Auto-sync is the same kind of decision: **standing consent granted at commissioning, revocable at any handback.** It authorizes exactly one remote action — the plan's own upsert; it is never license for other unconfirmed provider writes. On `delegate` phases the boundary evaluation (below) is conservative; when torn between continuing and handing back, **hand back**. The user may adjust or restate the agenda at any point — mid-phase included — and that is a change in trust that needs no justification.

### 6a. Record the execution agenda (required)

Record the approved agenda in the session coordination file (`session-state-<plan-stem>.md`) immediately after approval — one `agenda:` line mapping every phase to its mode, e.g. `agenda: 1 delegate | 2 supervised (per-task) | 3 delegate | 4 pair → resume | 5 gate | 6 delegate` — supervised entries carry concrete cadence values (`per-task` or `every-N`; "supervised" alone resolves to `per-task`, or `every-2` when the user named a cluster), `pair` entries carry the pause→resume mark, `unattended` entries carry the stretch's time budget when one was commissioned (e.g. `3-5 unattended (budget 2h)`), and downgrades carry their origin (e.g. `2 supervised (downgraded from Pairing: "rest yourself")`). The sync answer sits next to it: `sync: auto | off` (default `auto` when an issue is associated). **Provenance is quotable or it is not recorded:** an agenda entry or history line that attributes a mode to a user freeform answer must be quotable to a real user turn — write the quote — and never invented to rationalize a choice the session made on its own; a directive from the invocation ("do the entire thing delegated") is attributed to the invocation, not to a freeform answer that never happened. **Consistency check before Phase 1:** the history line's mode attributions and the `agenda:` line must agree — reconcile any disagreement before the first task runs, not at the boundary where the mis-set entry finally executes. The session file is the durable home for engagement state: after compaction, the resume path re-reads skill + plan + session file and recovers the agenda and sync policy from there, and every boundary close re-checks them from the same line. An agenda edit at a handback — or a mid-phase restatement — updates the line in the same exchange; never rely on session context alone. Nothing about the agenda lands in the plan file — the plan is implementation-only (see the two-store rule in the intake section).

### Commits during the run

**When the run commits is a rule, not a question.** It commits as it goes when the plan has `commit:` points (`commit_alignment: commit-aligned`) and the branch is the ticket's own. In every other case, such as a plan without commit points, the default branch, or a protected branch like `channels/*`, it leaves the changes uncommitted, and `/devenv-commit` commits them afterwards. The user can say "do not commit during the run".

**With the agenda** say in one line which of the two applies, and show the planned commits from the plan's `## Commits` table (`markdown-plan-commit-table <plan> --print` when an older plan has none). A change the user makes there goes into the `commit:` bullet, and the tool writes the table again. The yes to the agenda covers committing them locally, and nothing else. Record it next to the sync answer: `commits: at the commit points` or `commits: after the run`.

**At a commit point,** that is, when the task with the `commit:` bullet and the tasks of its unit are done:

1. The tests of the unit pass, and no stop is open. In a `supervised` phase, wait until the user has let the run go on.
2. The index is empty. If something is staged, it is someone else's: leave it, do not commit, and report it.
3. Read the [commit rules](../common/references/commit-rules.md) once per run. Stage exactly the files that this run changed for this unit, compared with the [provenance baseline](#0-shared-orientation-canonical), and never a file or a hunk that it did not change itself.
4. Commit with the title of the point. Do not push.

**When the changes do not match the point,** follow the plan's intent, but only where the division is clear by those rules. Otherwise leave them uncommitted, go on if the next task allows it, and show the possible divisions at the end. A title is easy to change before the push; a division is not.

**A failing hook** is a failing test of the task: fix the cause, and never skip the hook.

**A later fix,** from a review or another task, goes into the commit it belongs to with `repo-commit --fix`, when it is clear which one that is. Never fold into the marker commit of an earlier review or a commit before it, because that changes the marker. Otherwise it becomes a commit of its own.

**At the end the user sees the titles once, before anything is pushed:**

| # | Title | Files |
| --- | --- | --- |
| 1 | `feat(export): write rows as CSV` | 4 |

Mark a title that is new or differs from the plan's `## Commits` table. Below the table stands what is still uncommitted and why, with the possible divisions. The user approves, or changes it by line number ("2: fix instead of feat"); reword with `repo-commit --reword`, and show the table again unless they approved it with the change. Then push with `repo-commit --push`:

- **In an orchestrated run** when the commission says so; the PR follows from there. Report the look as a `question`, as the [worker contract](../common/references/worker-contract.md#delegate-runs-that-commit) describes.
- **Without an orchestrator** only if the user wants it pushed.
- **"Commit without asking"** leaves out this look, but not the question about a division that is not clear.

While a blocker of a review is open, or the last hand-back is not answered, push nothing.

### Orchestrated run

Only when the session's first message is a launch brief with an `agenda` field. The user is not in the session; they approved the agenda earlier, possibly [in advance](../devenv-plan/SKILL.md#approval-in-advance), and `agent-start` checked that the approval still fits the plan.

1. **Check it again.** Read the last `## plan — approved` section in the plan's session file. Its `agenda:` line must be the one in the brief, and `plan-parse <plan> --approval --agenda '<line>'` must print the recorded fingerprint. If either differs, start nothing: report it as a `question` and end the turn.
2. **Take it as the approved agenda** and skip the questions of step 6. Record the agenda in the run's own section per 6a and name the approval as its source, with its timestamp. The approval covers this agenda and nothing else.
3. **Kickoff questions.** The scope is every phase the agenda names, the repo is the plan's target repo, and the suitability ratings were accepted with the agenda. Phases whose tasks are all ticked are done, for example a `pair` phase that another worker finished; start with the first open one. If an earlier delegate section for this plan ended at a planned stop, and the commission does not quote the user's release of it, report the release question as a `question` and end the turn. Do the kickoff checks that need no answer (orientation, provenance baseline, guard state, TODO markers, drift check, phase task list). Whatever would need an answer, such as missing acceptance criteria, two or more drift signals, uncommitted changes the user did not mention, or a `decision:` task without an answer, is a `question` report and the end of the turn.
4. **Prerequisites.** Check every entry of the plan's `## Prerequisites` again, also the ticked ones, before the first task: read-only, the way its `check:` says. What only the user can know, and what they have confirmed (`met:` names their word), counts as it stands. Tick what you found to be met, with `met:`; untick what is no longer met, and take its `met:` out. If anything is open, start nothing: report one `question` that names each entry and what it holds up. The exception is an entry for which the commission quotes the user that the run may start without it: go on, and check it again before the phase that needs it.
5. **Plan sync** follows the `sync:` segment of the agenda line. Without one it stays off, and the report says so. Whether the run commits follows the rule above, unless the commission quotes the user against it.
6. **Stops become reports**, per the contract's [table of modes](../common/references/worker-contract.md#delegate-runs-and-agenda-modes): a planned stop is a `handback` with the question that releases it, a forced stop is a `question`, the end of the last phase is `done`. If a review phase closed at its round cap, every later report carries what the [round cap rule](../common/references/plan-encoded-review.md#the-round-cap-under-unattended) asks for: open blockers first in `--result`, each also as a question ("discuss: blocker 3 is open: …"), then the other open findings and the yield of each round, and under "not checked" that the fixes of the last round were not reviewed. While a blocker is open, the end of the last phase is a `handback` too, because `done` takes no questions; report `done` once the user has decided on each. The report's decisions and "not checked" are those of the normal hand-back, and `--where` names the plan and the repo.
7. **Relayed answers.** `[user, relayed]` answers the question it belongs to, including the one that releases a planned stop. An `[orchestrator]` message never releases a stop. A relayed answer does not change the agenda or widen the scope; for that the user opens the session, and from then on this skill's normal rules apply.
8. **A changed agenda is a new approval.** When the user changes the mode, cadence or budget of a phase, or the plan sync, in the session, or the phase list changes with their approval, show the whole agenda and, on their yes, also write a new section `## plan — approved YYYY-MM-DDTHH:MMZ` with the full agenda line and the fingerprint that `plan-parse --approval` prints, per [recorded approval](../common/references/session-coordination.md#recorded-approval-for-an-orchestrated-delegate-run). Without it, the next delegate worker for this plan would start under the old agenda. An instruction for a bounded stretch needs no new section.

### 6b. Returning after a gap or status request

If the user returns after stepping away and asks for status (for example: "where are we?", "what finished?", "what's next?"), run a concise **Phase review pass** before proposing next actions.

This is delegation-specific review: phase acceptance and steering, not pair-programming turn-by-turn checkpointing. It answers status **for the current run only** — cross-plan or cross-issue roll-up questions ("how is the epic going?", "what's the progress across these issues?") route to `/devenv-board` (read-only Answer class; see [Sibling skills](#sibling-skills)).

### 6c. Task-review granularity (optional)

By default, the AI runs a full phase without per-task review and hands back at phase completion (see ["During a Phase"](#during-a-phase)) — no setup needed. (This is `delegate`'s boundary rhythm with the user present at the boundary — not `unattended` mode, which is a separate commissioned agenda entry; see [Unattended mode](#unattended-mode).) A user who wants closer supervision than that, but not full pairing, can request a finer handback grain at any time, recognized from phrasing like *"one task at a time,"* *"stop after each task,"* *"a couple at a time,"* *"smaller bits so I can review,"* or *"supervised"* / *"do it supervised."* "Supervised" is cadence vocabulary, not review temperature: it names the per-task (or tight-cluster) handback grain of the commissioned Supervised mode, and a phase-kickoff reply of "supervised" sets that phase's granularity — it is never read as merely "watch the boundary report closely."

This is the intra-phase half of the execution agenda: the agenda's per-phase mode sets the gap *between* phases; task-review granularity sets the gap *within* a phase. A phase scheduled `supervised` on the agenda carries a concrete cadence (`per-task` by default, or the user's stated cluster); `delegate` and `gate` phases default to phase-level granularity unless the user asks for finer. The mechanisms compose freely — a `delegate` phase with per-task hand-backs inside it is a valid combination.

**Supervised hand-backs are parkable — the mode's character, not just its cadence.** A supervised hand-back is a wait state with no clock: the run holds until the user's word, however long that takes, and the user is free to step away mid-wait — resolve the surfaced question elsewhere, do a little programming of their own (their own edits surface as attribution questions at the next boundary, which is the designed safety behavior), or simply pause the session — then return with an answer, a direction, or a skip-ahead ("skip 3.4, take 3.5 next") and resume from exactly where the run parked.

**Freeform commissioning answers govern what they name.** When a freeform answer accompanies a structured commissioning selection (agenda, suitability, scope) and refines or conflicts with it — \"follow the recommendations\" plus \"phases 2 and 4 I will do supervised\" — the freeform text is the governing override for exactly what it names: those phases run `supervised` while the rest follows the selection. The agenda presentation reconciles the two visibly (downgrades marked with their origin); if the reconciled cadence is not yet concrete, ask the one-shot clarifier (per-task or every-N; which phases) before the agenda is approved — a fork this consequential to the user's control is never resolved by assumption.

**Modes:**

- **Per-task** — hand back after every task.
- **Every-N** — hand back every N tasks. If the user says "smaller bits" / "a couple at a time" without a number, use **N=2**.

**Phase boundary always wins.** Never let a batch straddle a phase boundary to fill out N — if fewer than N tasks remain in the phase, hand back with whatever remains (folding into the normal phase-completion handback when it's the last one) rather than waiting to reach N.

**Scope of the request:** if the user doesn't say, ask once whether it applies to just the named phase or the rest of the run. For a run-level choice, record it in the session coordination file as an agenda edit (the `agenda:` line carries phase-scoped cadence values); a single-phase request is session-only and doesn't need recording.

**Mechanics when active:**

- Same driver, same decision gates, same stop/abort triggers, same per-task ticking — only the handback cadence changes.
- Always gate-like: wait for explicit go-ahead before the next task/batch. A generic "keep going" doesn't satisfy an open gate, same as anywhere else in this skill — there is no checkpoint-style auto-continue at this grain, since the entire point of asking for finer granularity is wanting a touchpoint.
- Each handback is a compact version of the phase completion handback (what just landed, any concern) — not the full report.
- **"Discuss / explain more" is always one of the hand-back options** — alongside the standard agenda-adaptive set (continue, request changes, stop and discuss before proceeding). Supervised mode's touchpoints exist precisely so the user can dig into the work; an option to ask the run to explain what it just did — a decision, a diff hunk, a test result, a challenge it worked through — rides every hand-back, never collapsed away because the report "looks complete". Choosing it opens a conversation at the park point; the run resumes from exactly there when the discussion resolves. A request to be walked through a decision, a diff hunk, or a phase's changes is a limited single-stop walkthrough per the [guided walkthrough protocol](../common/references/guided-walkthrough-protocol.md): link, short excerpt, an illustration where it helps, then the user's call.
- **"Park for pairing" is a standing hand-back option.** When a hand-back carries a question that needs extensive discussion or hand coding — or the user simply wants to move to a pairing session — the run parks per the shared [session coordination contract](../common/references/session-coordination.md): write the `question:` hand-off line, park the status line, and hand the user the pointer ("start `/devenv-pair` on this plan — it picks this up at kickoff"). The chat may stay open on the interview for a quick resume, or close entirely — persistence is the registry line, not the live session. On resume (either shape), re-read the registry and the plan: the question counts as answered only when the plan says so.
- The phase still closes with the normal [Phase-close cleanup pass](#phase-close-cleanup-pass) and Phase Completion Gate once its tasks are done; granular handbacks are checkpoints before that close, not a replacement for it.

**Revert:** the user can drop back to phase-level handback at any checkpoint by saying so — no ceremony required, same as any agenda edit.

### Unattended mode

`unattended` is a commissioned agenda mode, not a mood: the run treats the user as **absent for a declared stretch** — one phase, a phase range (2–4), or the whole plan — and the absence is the commission. It is entered exactly like the other modes: named in the invocation or chosen at the agenda interview, shown on the presented agenda table, approved before anything runs. It never arrives by drift — a run that merely stops hearing from the user is *parked*, never unattended.

**Declared stretch.** The agenda entry carries the stretch's bounds (e.g. `3-5 unattended`); the stretch's end is a **mandatory hand-back** — the run stops there no matter how clean the boundary evaluation is, because the whole mode's safety rests on the user being able to count on a reunion point. **A time budget may accompany the stretch** ("give it two hours", "an hour's worth, then hand back"): it is recorded in the session file's `agenda:` line (e.g. `3-5 unattended (budget 2h)`) and checked at every task checkpoint and boundary. When the budget is spent, the run hands back there instead of starting the next task — a task already in flight completes first (the clock never interrupts mid-task; runaway tasks are the normal stop triggers' job, not the clock's), and the hand-back's stop trigger names the budget. A stretch with both phase bounds and a budget hands back at whichever ends first. **A stretch cannot span a `pair` phase** — pairing needs the user present, which absence excludes: an agenda requesting an unattended stretch over a `pair` entry splits the stretch at the pause, and the run presents the split for approval (the phase after the pair resume needs its own commissioned stretch).

**Latitude — reversible pre-merge decisions.** While unattended, the run self-makes decisions whose undo costs only the run's own work *before merge*: internal implementation choices within plan intent, test structure, locally-scoped refactors, and fixes from review findings — including contract/public-surface work, which is reversible while unmerged on the execution branch. **Each self-made decision lands in the plan as it is made** — a current-state note on the task or phase (what, options considered, why this one), the same write the [recording-deviations rule](#mid-phase-stop-triggers) already sanctions for approved deviations; chat text is never the only home, because hand-back text does not survive compaction. The hand-back's **Decisions** line then aggregates them. The latitude is exactly this and nothing more — the stop triggers' hard core below is not softened by it.

**Forced stops regardless of absence:**

- Plan-intent ambiguity — the plan readable two consequential ways, or a fork that changes what the plan means.
- Workaround/hack/bridge code of any size (the permission gates are mode-invariant — permission cannot be granted to an absent user).
- A write target outside the confirmed repo-write set.
- `owner: User` and `Research:` tasks — not the executor's to take in any mode.
- Plan-invalidating findings from a review round (escalation thresholds are mode-invariant), and an open blocker when an interim review reaches its round cap.
- A true blocker — wall, environment failure, anything the bounded-tools rule would have surfaced to a present user.

Everything else that a present user would have been asked — minor decisions, `don't stop for` items, review-finding dispositions — is self-made and reported. **Plan-encoded review rounds under unattended self-dispose** per the mode-scoped exception in the shared [plan-encoded review protocol](../common/references/plan-encoded-review.md): evaluate each finding on its merits under this section's reversibility rule, apply the reversible fixes, skip with recorded reasons, park plan-invalidating ones as forced stops, and present every finding with its disposition at the hand-back for veto. The findings-visibility gate's presentation obligation is satisfied by the hand-back presentation itself, and **the convergence decision is self-decided within the 4-round cap** (below-bar → another round on the updated diff, at-bar → close and continue; cap reached → [close, report what is open, and continue](../common/references/plan-encoded-review.md#the-round-cap-under-unattended); a plan-invalidating finding → forced stop) — the yield history and every round's dispositions ride the stretch-end hand-back, where the user may veto any of them. Blockers that are still open stand first in that hand-back, and no commit is offered until the user has decided on each.

**Transparency debt.** Unattended converts ask-now questions into report-later answers. The report carries the conversion honestly: the **Decisions** line is the mode's centerpiece, the boundary evaluation is suspended for the stretch (every boundary posts as notice; **during the stretch this section's hard-core stop list is the operative one — the [delegate-mode boundary evaluation](#phase-boundary-evaluation-delegate-mode-phases) and its forced stops resume at the stretch-end hand-back, which presents what they would have surfaced**), and the stretch-end hand-back uses the full report shape plus Decisions. The user's return — mid-stretch interjection or stretch end — restores full gate authority immediately; a decision they veto is unmade through the normal handback window's fixing work.

**Fence.** Unattended latitude exists only inside the commissioned stretch. The same plan's other phases run their own agenda entries unchanged; a hand-back, a user return, or a forced stop ends the latitude at that boundary; and the next stretch needs its own commission. The mode never leaks into normal `delegate`/`gate`/`supervised` execution — their gates are untouched by this section.

### Phase-close cleanup pass

When a phase is ready to close, do one final cleanup sweep before marking it complete:

1. Re-read the phase's changed files and compare them with the phase tasks and ACs.
2. Tick off tasks that are clearly complete and remove or strike tasks that are now obsolete.
3. If an important task appears to be left undone, stop and surface it to the user with the concrete choice: complete it now, defer it, or add it as a new task / phase — present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections).
4. Run the shared [foreign-comment scan](../common/references/execution-gates.md#foreign-comment-scan-user-fixmetodo-sweep) over the phase's changed files — the user may have left `FIXME`/`TODO` review comments before or during the run; sweep, route, and report them per that protocol.
5. **Surface-docs check:** each change task that touched a documented surface carries a `Docs:` bullet (per [task-format.md](../devenv-plan/references/task-format.md)), or its deferral is noted in the plan per the [documentation doctrine](../devenv-plan/references/phase-rules.md#documentation-doctrine-surface-docs-ride-with-the-change) — a phase-close with first-time docs still owed on landed changes is incomplete.
6. Re-check the plan delta written this phase against the living-record rule before syncing: dated headings, run-scoped test/build/coverage counts, and per-run narration must be rewritten as current state (or moved to the handback) — the sanctioned shape and failure example are in the **Recording approved deviations in the plan** paragraph below. This check exists because the write itself was sanctioned; only its shape can drift.
7. Only when the ledger matches reality should the phase be considered closed and eligible for the phase-completion gate.

For cleanup tasks involving temporary scaffolding/escape-hatch artifacts, run these extra gates before closure:

1. **Intent gate**: confirm the task target is artifact cleanup (file/class/test/scaffold removal or migration), not only marker text removal.
2. **Evidence gate**: require at least one artifact-level diff showing the temporary artifact was removed or migrated.
3. **Closure parity gate**: if revision-note scope is narrower than task scope (for example marker removal noted but scaffold artifact remains), keep the task open.

Marker removal alone is insufficient for artifact-cleanup tasks.

The phase task list must always reflect what was actually done and what remains to be done now; phase close is the last chance to repair drift before the phase is marked complete.

## During a Phase

**External knowledge is an execution input (apply the [Knowledge & Engineering-Pattern Lookup Protocol](../common/references/knowledge-lookup-protocol.md) — apply intensity):** copilot knowledge directly shapes how tasks are implemented (wiring, idioms, conventions); consult it when a task touches unfamiliar org specifics, and cite what shaped non-obvious choices in the handback. Before the first code-writing phase, re-derive the plan's recorded knowledge conclusions from `orchestration.md` per the protocol's [re-derive rule](../common/references/knowledge-lookup-protocol.md#re-derive-never-inherit-apply-intensity) — a mismatch is surfaced, never silently inherited. Engineering standards **apply**: the run implements per the org's standards, including the Design-Principles library and its adherence levels (protocol's Design-Principles adherence section governs the REQUIRED/PREFERRED/ADVISORY gates and the link-before-ask rule).

By default — for `delegate`, `gate`, and `unattended` phases (a stretch's boundaries post as notice) — the AI runs through the phase's tasks without stopping for user review between each one. **A `supervised` phase overrides this default for its whole duration: the agenda entry's cadence value is the operative stop condition, and the run hands back after each task (or each tight cluster) and waits — see [Task-review granularity](#6c-task-review-granularity-optional).** Running a `supervised` phase whole with boundary-only hand-backs is the named anti-pattern, whatever other supervision machinery (kickoff decision interviews, status notes) ran during it. Task progress pings are brief indicators — not checkpoints (under task-review granularity, the periodic handback is the checkpoint instead). It should execute from the refreshed phase task list and AC intent, and keep that task list current in-place (tick completed work, remove obsolete tasks, add newly required tasks) — ticks happen at every task checkpoint, not only at handbacks. The same currency standard applies to confirmed discovery findings: anything that passes the reproduction test — what an agent redoing this work from scratch would need — lands in the plan's Phase Notes **at confirmation time**, never deferred to phase close; unwritten findings are exactly what context compaction or a long phase loses. If Phase 1 discovery exposes high-blast-radius assumptions, boundary risks, failure modes, or sequencing hazards, add explicit pressure-test tasks/checkpoints to the current or next appropriate phase. Do not add no-op plan edits that merely say discovery or execution "confirmed" text that was already accurate. Ask before major changes to phases, goals, or ACs.

### Review-phase tasks (plan-encoded review)

When the plan encodes a Review phase (see [`/devenv-plan`](../devenv-plan/SKILL.md) §4c), execute its round task per the shared [plan-encoded review protocol](../common/references/plan-encoded-review.md): dispatch the self-contained review subagent brief (fresh eyes — this session wrote much of the code under review), then run the fold-in interview, apply approved findings as tasks, compute the yield, and tick the round task — all under this skill's own rules and gates. Every round is a full review round: before any fold-in interview, present every finding in chat under the protocol's findings-visibility and disposition gates — this session proposes dispositions, it never self-approves them. No skill switch — do not invoke `/devenv-review`; **if the plan's Review phase records user-run execution mode, the protocol's user-run gate governs instead of dispatch: stop at the round task and refer the round to the user** (who may run it themselves, direct you to dispatch after all, or skip). Review findings that reveal the work is materially off-track route through the normal deviation/stop triggers. Ordinary mid-task review feedback (pings, hotspots, navigator-style comments on fresh code) stays exactly as it is — it is conversation, not a review round, and never triggers this protocol.

### Per-task decision gate (required)

Before starting each task, re-check whether that specific task has unresolved `decision:` metadata or unresolved inline `[QUESTION]` items that affect implementation shape.

- If yes: stop and ask the user to choose before starting that task.
- If no: proceed normally.

This per-task gate is mandatory even after phase kickoff decisions were reviewed. Do not assume prior "go-ahead" applies to unresolved task-level decisions.

**A fork discovered mid-task is made durable before it is presented.** When a decision gate fires on a fork that surfaces during a task (a contract-shape question, a conflict with a ratified AC, an unplanned obstacle), write the open question to the session coordination registry as a `question:` line in the run's own section — per the shared [session coordination contract](../common/references/session-coordination.md) (open mid-task questions) — *before* emitting the `🔶`. Chat alone is not a durable surface: a concurrent `/devenv-pair` session or a fresh invocation reads only the registry and the plan. The plan-side home is added once the user chooses (the decision lands in the task's `decision:` metadata or `[QUESTION]` line via the normal resolution path); the registry line is awareness only.

### Per-task owner / research gate (required)

The same pre-task check covers ownership. A task with `owner: User`, or a `Research: <question>` task (plans encode research with `owner: User`; see the plan skill's research-task shape), is not the executor's to take:

- Stop and hand it back to the user; do not attempt it inline and do not tick it. A research task runs in a **separate, user-supervised chat** (`/devenv-research` is empowered — destructive-class experiments, code changes with just-in-time permission); its findings return through `/devenv-refine-plan`.
- Continue with later tasks only if none `depends on` the handed-back task; otherwise end the run at that point with the hand-back as the stop trigger.
- `owner: AI`, or no `owner:` bullet, proceeds normally.

### Per-task guard-moment gate (required)

A task carrying a `guard:` bullet is a planned stop, not a surprise denial. `guard: grant` — before the task, ask the user for a grant of the named command and wait; do not attempt the command first to provoke the denial, and do not tick the task until it is done. `guard: user-run` — the task is the user's (it carries `owner: User`): hand over the exact command and wait. A grant exists only for a `prohibited`, grantable command: before asking for one, and whenever a plan's `guard:` mark looks off, resolve the command with `command-tier NAME -- ARGS`. A `restricted` answer is a skill license, not a guard denial, and no grant exists. If this skill is in the license, run the command without asking. If not, or if the answer names no skill (then none is licensed), never ask for a grant: name the command, form and licensed skill, and ask the user's permission to run it (or offer a handoff to the licensed skill); the permission covers that command and task only. Under `unattended`, that is a hard stop. A denial at any other point is handled as a denial: ask the user, or report the gap; never suggest turning the guard off. Under `unattended`, a guard moment is a hard stop like `owner: User`.

### Task progress pings

One line per task. No response required.

> "→ 2.1 — adding retry wrapper."
> "✅ 2.1 → 2.2."
> "✅ 2.2 → 2.3."

If the user interjects mid-phase, stop and respond. Then continue from where things left off.

### Mid-phase stop triggers

**Supervision bias:** delegation runs with materially less supervision than pair-programming. A decision a pair session would catch at the next touchpoint can compound here across an entire unattended run. When torn between proceeding and stopping, **stop** — a false stop costs one exchange; a bad assumption baked into an autonomous run costs a phase rework and review trust. Be paranoid about assumptions: if the plan's intent is readable two ways and the choice is consequential, that is ambiguity, not momentum.

Stop and surface to the user when hitting:

- A non-trivial implementation choice not specified in the plan where picking wrong would materially affect the phase outcome.
- Ambiguous acceptance criteria with meaningfully different interpretations.
- Ambiguity about a hard architectural requirement in the plan or contracts, including execution locus, boundary ownership, server-side vs client-side behavior, or whether a declarative path must stay materially distinct from a callback/runtime path.
- Multiple existing patterns where the choice is consequential and non-obvious.
- Anything that contradicts the plan in a significant way.
- An unexpected obstacle that may change scope or phase structure.
- **A step that would touch a live environment** (applying infrastructure, deploying, mutating cluster state, reading secrets) that the commissioned agenda did not route to `/devenv-operate` — stop and hand off; never self-made, including in `unattended` runs.
- **A pivot-class discovery** — a verified finding that supersedes the approach assumption behind the *remaining* phases while the goal survives (new library foundation, research result, user design decision, scope discovery). The shared [pivot protocol](../common/references/pivot-protocol.md) governs from here: classify on its gradient (torn → classify up), stabilize at a clean boundary (finish the current task only if its output survives the pivot; the phase still closes and commits), route decision mass through `/devenv-groom` before refining, record a marker-style escalation in the plan's `## Pending Questions`, hand back recommending `/devenv-refine-plan` (revision mode), and re-check the commissioned agenda on resumption — never grind superseded phases while refinement is pending.
- **Foreign working-tree changes.** Working-tree edits outside the run's own tracked changes — whoever wrote them: the user in an editor, another commissioned session, or anything else. The run's files are presumed exclusively its own relative to the kickoff provenance baseline while the user is away, so fresh foreign edits (especially near the plan's `Files:` sets) risk clobbering concurrent work. **Attribution before alarm:** check the candidate edits against the kickoff baseline, the run's own recent actions, and the [session coordination registry](../common/references/session-coordination.md) first — in that order. A run that just edited a file and re-reads it can misclassify its own change as foreign (recall failure, not a foreign writer); edits inside an active registry colleague's recorded territory are sanctioned work — note them and reconcile at the boundary, no alarm; edits with no registry explanation still surface. Uncertain attribution (an edit the run can neither claim, rule out, nor registry-explain) surfaces — but as a question, not a foreign-changes verdict. Pause and surface; a `delegate`-mode phase defers the surface to the next boundary unless the changes collide with files the run has already edited. **Plan-file edits the run didn't make are always this trigger** (single-writer rule, kickoff section, including its registry-aware downgrade). **Staging and commits are never this trigger:** the user may be reviewing in real time, and files moving into the index or into commits (including the run's own outputs) are normal review activity — note them in the handback's working-tree provenance line and continue.
- Any point where the next plausible move is workaround, placeholder, fallback, or other hack code whose real purpose is just to get unstuck.
- Any point where the "temporary" implementation would be more than a tiny compile/test unblock and would effectively become a substantial alternate implementation path.
- Any point where adding a compatibility shim/adapter/extension would bypass intended migration work without explicit user permission.

**Don't stop for:**

- Context budget pressure alone — run the [context pressure ladder](../_conventions.md#context-pressure-ladder-shared): economize, advise in one line, checkpoint durable state (notes-to-future-self into the session coordination file), keep going; only degradation beyond artifact recovery stops the run.
- Mechanical choices that match existing style or have clear codebase precedent.
- Minor decisions where the correct path is evident — handle them and note them in the phase completion handback instead.

When stopping mid-phase, state what the situation is, why it's a trigger, and what options exist. Wait for direction before continuing.

**Interview style for simple queries.** Any bounded decision moment — a mid-phase stop, a phase handback's accept/redirect/revise decision, or another gate whose choice fits a short option set — prefers the structured interview (`vscode_askQuestions`) over outputting prose and waiting for a typed response. Present the situation (or the handback report) briefly in chat first so the questions have context, then ask. Reserve prose-and-wait for moments that genuinely need discussion (trade-offs to talk through, walls needing explanation); the interview is for answers, not conversations. (Shared rule: [direct query style](../_conventions.md#direct-query-style-questions-and-selections).)

**Recording approved deviations in the plan:** if the user's direction approves a deviation from the plan — a different approach, a scope change, a structural change — update the plan file to record it in the same exchange, using current-state writing. The plan must not keep describing the superseded path while execution follows a new one; that gap is exactly how a plan stops being the as-built record. Minor decisions that did not trigger a stop stay in the phase handback (`Deviation`/`Challenges`) and do not require a plan edit.

**Sanctioned shape for plan writes (timeless, notes-bar-only).** Plan edits describe the target as it stands now — no verb tense, no execution narrative, no dated entries. The tick is the only completion record; the plan as a whole is the as-built record. A note is added only when it passes the notes bar: it carries what an agent redoing this work needs and cannot get from the diff, the commit, or the code. Per-task "as built" prose additions are eliminated; a phase note is the exception, written only in current state:

> - Reverse rule must register after the forward rule or mappings silently no-op.
> - LifecycleState is gone; status transitions validate via the enum guard on the entity.

A record log — the failure shape — looks like:

> - **As-built (Phase 4 remainder, 2026-10-20):** 226 green + 1 declared red. Coverage 98.14%.

Dated headings, run-scoped test/build/coverage counts, and per-run narration are history, not state: a redoing agent re-runs the suite rather than needing last run's numbers. Counts, dates, and run framing go in the phase handback, which is where the record log belongs.

If this stop includes a `🔶` decision gate, direction must be explicit and scope-matched before any further mutating action.

### Surfacing concerns

**Blocking concerns (surface immediately):** anything that would derail the phase outcome if not addressed — same class as the mid-phase stop triggers above. A shortcut is dubious when it avoids proper work rather than doing it: restoring a removed parameter to dodge test fixes, skipping a refactor the plan calls for, hardcoding a value instead of wiring it properly. When that impulse arises, name it and ask:

> *"The path of least resistance here is to restore `x` to avoid fixing the tests — but that feels like the wrong call. Want me to fix the tests properly instead?"*

If you hit a wall, stop on the first clear sign rather than writing workaround code to preserve momentum. A wall means the correct next move is unclear, repeated local attempts are not converging, or the only obvious move is hacky code. Ask for help with a concrete summary instead.

Temporary-work limit: genuinely temporary work is allowed only when it is a tiny unblock the declared verification gates can still verify — a line or two, or comparably small localized scaffold — and it must be marked with `FIXME:DEVENV[plan-key]: ...`. Do not treat a larger fallback implementation as acceptable temporary progress.

Compatibility note (strict): test-only shims/adapters/extensions that recreate old APIs to absorb refactor fallout are workaround code by default. Do not add them unilaterally. First present root cause, clean options, and risk/tradeoff, then request explicit permission. Follow [workaround decision policy](../common/references/workaround-decision-policy.md).

**Non-blocking concerns (note for handback):** something the reviewer should know but that doesn't change what the AI does. Collect these and surface them in the phase completion handback. Don't fragment the flow with minor asides.

**Challenges worked through (signal at handback — required):** situations that arose mid-task and were resolved *without* a stop — an assumption that held only after adjustment, an unexpected code structure absorbed into the approach, a near-equal choice made between competing options. Proceeding past such a challenge is fine when no stop trigger applies, but it must never be silently absorbed: record it as it happens and surface it in the phase completion handback so the user can veto with full information. The handback must make "nothing to report" explicit — an empty **Challenges** line is itself a signal.

### Mid-phase abort conditions

Stop the phase and reconvene with the user when **any** of these happen:

- More than ~3 blocking unknowns hit on a single task.
- A task turns out to be high-impact mid-implementation — suggest switching to `/devenv-pair` for the remainder, or pausing so the user can redirect.
- Tests start failing in unexpected ways (not just the test currently being worked on).
- A build or environment failure appears unrelated to the current changes — restore errors, version conflicts, missing dependencies in files not touched this phase.
- Scope creep detected — work expanding beyond the plan.
- **A write target outside the confirmed repo-write set appears** — a task's file path, build failure, or dependency fix reaches into a repository the commissioning confirmation never named. Stop and surface the new repository before writing there; extend the set only by explicit user confirmation of that repo, then baseline it before the first write.

Also abort and escalate if the delegation threshold in the shared [decision resolution protocol](../common/references/decision-resolution-protocol.md) is crossed.

When this condition is hit, confirm with the user before executing the escalation handoff: escalate now, defer, or continue with a bounded attempt — present via the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections).

When aborting, summarize what was completed so far in the same format as a phase completion handback.

Use an explicit blocker format when the phase stops because you hit a wall:

> *"🛑 I hit a wall in [path/to/file](path/to/file): [concrete blocker]. I checked [pattern/evidence], and the next obvious move would be [bad workaround], which I am not going to add just to get through the phase. How do you want to proceed?"*

## Between Phases: Phase review pass (canonical)

Use this canonical pass whenever you hand back a completed phase, abort a phase mid-way, or answer a return-after-gap status request.

1. **Verify current reality first.** Re-read changed files and compare against the plan tasks for the phase.
2. **Map execution to plan.** Identify what is complete, partial, off-plan, and untouched.
3. **Run gate status check.** State whether the [Phase Completion Gate](#phase-completion-gate) is clear, blocked, or not yet run.
4. **Run the issue-artifact sync step.** Execute the [issue artifact sync](#issue-artifact-sync) obligations for this boundary (phase-complete sync point, or first publication if the plan was never published) — confirm, lint gate, upsert — and record the outcome for the report's Sync line. This is mechanical boundary work in every mode; only the *wait* is mode-conditional, never the sync.
5. **Surface review hotspots, decisions, and challenges.** Include non-blocking concerns, notable trade-offs, decisions made, and challenges that were worked through without a stop.
6. **Close the boundary — the wait is agenda-conditional.** Present the prose report first (the default output shape below — the user must be able to read hotspots, deviations, and challenges). Then: an **agenda-scheduled hand-back** — a `gate` phase boundary, the last cadence hand-back of a `supervised` phase, the pause before a `pair` phase, the resume point after one — or any **forced stop** closes with the structured interview per the shared [direct query style](../_conventions.md#direct-query-style-questions-and-selections): options adapt to the agenda's next entry (e.g. *approve and continue to Phase 3 (`delegate`)* / *approve and continue to Phase 4 — pairing pause* / *request changes to this phase's work* / *revise the plan*), freeform allowed for specifics, and **\"Stop and discuss before proceeding\" is always one of the options** — never collapsed away. An unscheduled boundary on a `delegate` phase runs checkpoint-style: the boundary evaluation runs, and with no forced stop and all criteria negative the report posts as an interjectable notice and execution continues — it never asks. **Agenda hazard:** the two closes are exact inverses; before closing any boundary, re-check the session file's `agenda:` line for *this* run — the known failure path is carrying a prior phase's close reflex into a different mode. A scheduled hand-back is always the agenda-adaptive interview — never a yes/no — and a passed `delegate` boundary never asks.

Default output shape:

> **Done:** [tasks/files completed]
> **Stop trigger:** [why this handback exists — a defined value from the table below, not freeform prose]
> **Deviation:** [none or brief note]
> **Decisions:** [unattended stretches only: self-made reversible decisions with one-line rationale, or omit the line entirely when no unattended stretch is reporting]
> **Challenges:** [encountered-and-worked-through items, or "none"]
> **Hotspots:** [file:line items worth review]
> **Complexity warning:** [when the stopped-at or upcoming phase is rated Complex or Very Complex: one line saying so and that delegation risk is elevated - confirm unattended execution is intended; "none" otherwise]
> **Open questions:** [[QUESTION] items, unresolved choices, or "none"]
> **Working-tree provenance:** [files the run changed vs foreign/pre-existing edits observed — one line; "all changes are the run's" when nothing foreign]
> **Gate:** [clear/blocked/not yet run + reason]
> **Not checked:** [what this phase skipped or could not verify, and any risk the user must know — "nothing material" when true; see [change discipline](../common/references/change-discipline.md#the-closing-line)]
> **Sync:** [synced / offered (awaiting user) / declined by user / not applicable (no associated issue) — one line; a plan with an issue number but no published artifact reports "pending first publication" here, not "not applicable"]
> **Next:** [continue to next phase / rework item / plan revision]

**Stop trigger values** — cite this skill's own trigger vocabulary so the reason for stopping is checkable and scope-matched direction is possible:

| Value | Source |
|---|---|
| `agenda hand-back: <phase/mode> — awaiting review` | execution agenda ([Confirm and start](#6-confirm-and-start)) |
| `unattended stretch end: <phases> — mandatory hand-back` | [Unattended mode](#unattended-mode) |
| `unattended time budget spent — hand-back at the nearest checkpoint` | [Unattended mode](#unattended-mode) |
| `delegate-boundary continue (evaluation passed, no forced stop)` | [boundary evaluation](#phase-boundary-evaluation-delegate-mode-phases) |
| `checkpoint forced stop: <item>` | forced-stop list (boundary evaluation) |
| `mid-phase stop trigger: <specific bullet>` | [mid-phase stop triggers](#mid-phase-stop-triggers) |
| `abort: <condition>` | [mid-phase abort conditions](#mid-phase-abort-conditions) |
| `wall` | the 🛑 blocker format |

Every handback and abort names its trigger; a report without a **Stop trigger** line is malformed. When the trigger is a weak one (a criterion that fired on a technicality), say so explicitly — the user can waive the criterion and direct a continue.

Context-pressure ladder tiers are never stop-trigger values — a Tier-3 checkpoint is a write, not a wait: flush durable state mid-phase and **continue**; the boundary close remains agenda-scheduled ([context pressure ladder](../_conventions.md#context-pressure-ladder-shared)).

Keep this concise by default (5-8 lines). Expand only when drift is meaningful or the user asks for detail.

### Review signals: pointer lines and the tour offer

A delegated run makes judgment calls that appear only in handback text, and handback text does not survive compaction. Two small rules keep the signal findable and put it in front of the user at the end.  (Note that this does not weaken the rule that significant unexpected decisions must be surfaced immediately to the user.)

- **Pointer line.** At each handback that carried a deviation, a consequential call made without codebase precedent, or listed hotspots, append one past-tense history line to this run's registry section — counts only, for example `phase 4 handed back — 3 hotspots, 1 call without precedent, 1 deviation`. It never carries decisions, rationale, file names or task IDs; those stay in the handback text and the plan, per the registry's content fence.
- **Tour offer at the final handback.** The final handback offers a guided tour of the delegated work — a [`/devenv-chat`](../devenv-chat/SKILL.md) assurance tour of the plan against the diff — when any of these holds: a phase ran delegated though the plan recommended pairing or supervision (the commissioned agenda and the plan's recommendation both record it), a consequential call without codebase precedent was made, or hotspots were listed. The pointer lines are what make this computable after compaction. State the reason in the offer ("phase 4 was recommended for pairing and ran delegated; 3 hotspots"). When none of the signals holds, make no offer. The offer joins the next-step offer as an option and never replaces it. A user who says yes gets the [handback walk-through](#the-handback-walk-through) — the run parks and emits the chat handoff block.

**Signal-gated offers at intermediate hand-backs.** Beyond the final handback, any hand-back that carried the same signals (a Pairing- or Supervision-recommended phase ran delegated, a precedent-free call, listed hotspots, or a deviation) carries a one-line offer of the same tour: *"Want to walk through the changes stop by stop? I'd park and hand the diff to a `/devenv-chat` tour."* At most one offer per hand-back, none where the signals don't hold, and always available on plain request at any hand-back regardless of signals.

The offer follows the sending side of the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md): the user's own words, the plan and registry as artifact references, and this run's registry section — **parked when the tour is taken, marked exited at the walk-through's close after the ledger is consumed** (the run still owes the wrap-up after the tour; a bare exit at the offer strands that work). A chat tour is read-only, so switching here is the default recommendation.

### The handback walk-through

When the user wants to review a hand-back's changes interactively — walked through stop by stop, flagging as they go — the run hands the work to a `/devenv-chat` guided tour and parks, per the [handback walk-through lane](../common/references/guided-walkthrough-protocol.md#handback-walk-through-lane-pair-delegate) of the shared walkthrough protocol:

1. **Park the run** — registry section gets a `next:` line for the resume point (the `tour:` pointer is written at wake, when the ledger exists and can be named — a dormant run writes nothing; see the shared lane), status `parked — awaiting walk-through`. The run does nothing further until the user's word.
2. **Emit the copyable handoff** — a markdown block whose invocation line is the chat tour (`/devenv-chat walk me through the phase 3 changes against the plan at <plan path>`), carrying the user's words, the plan path, the diff source, and the owed obligation: *the run is parked and resumes on the user's word, consuming the tour ledger as input.* The user pastes it into a fork of this session or a fresh one — chat is read-only, so either works.
3. **Dormant during the tour.** The chat session runs the assurance tour (`plan × diff` itinerary), collecting the user's 🚩 flags in its tour ledger; this run stays dormant — it neither hosts the tour (that is chat's, persona and all) nor performs any fixing while parked.
4. **Wake and consume.** When the user says the tour is done (back in this session), re-read the registry, then consume the ledger per the [tour ledger handoff](../common/references/tour-ledger-handoff.md): verify each cited range against the live file, judge each flag on its merits, fold approved flags into tasks or the handback record per this skill's normal gates, and report the disposition. The flags are feedback to address in the handback window — this is supervised minor work, not scope expansion; larger feedback becomes plan edits via the hand-back's `Next` options.

The walk-through is available on request at any hand-back (signal-gated offers notwithstanding), composes with every agenda mode, and the parking session's stop-protocol obligations still run at the park boundary.

### The handback window is pair-like

Whenever control returns to the user — an agenda-scheduled hand-back, a mid-phase stop trigger (ambiguity, decision, obstacle, risk), an abort, a forced stop, or a return after a gap — the interaction temporarily resembles pair-programming: answer questions about what was done and why, discuss concerns and trade-offs, and handle small fixing work directly (the user is watching — this is supervised minor work, not scope expansion). Larger changes become plan edits via the handback's `Next` options. On a `delegate`-mode phase, a boundary whose evaluation passed does not open this window mid-run: the report is posted as notice and execution continues (the user can interject on it at any time). Do not restart autonomous execution on silence or the absence of further questions — after a genuine handback, execution resumes only at explicit direction: a new phase kickoff, or continuation of the current phase from where it stopped. Mid-window decision gates follow the same hard-stop rules as mid-phase ones.

### Phase-boundary evaluation (delegate-mode phases)

A phase boundary always runs its mechanical work regardless of agenda: the [Phase Completion Gate](#phase-completion-gate), ledger reconciliation, phase-close cleanup pass, plan sync, and a report. The only variable is whether the report **waits** for the user. **During an `unattended` stretch this evaluation is suspended — the [Unattended mode](#unattended-mode) hard-core stop list is the operative one, and this section's evaluation and forced stops resume at the stretch-end hand-back (which presents what they would have surfaced).** On a `delegate`-mode phase, after the mechanical work, evaluate:

- Did anything **materially deviate** from the plan, or was a consequential call made without clear codebase precedent? (Minor judgment calls handled under the stop triggers' "don't stop for" list and reported as Challenges do not count.)
- Is the **next phase different in character or risk** (new contracts/public surfaces, new repos, different failure modes) than the one just finished?
- Is the gate **fully clear** — no deferred items, no open `[QUESTION]`s bleeding into the next phase?
- Did the plan change **materially or structurally** during the phase (phase/task structure, acceptance criteria, sequencing, or significant divergence)? Routine task-list maintenance — ticks, tightening vague wording, small task additions or strikes under the standard refresh discipline — does not count; the skills-mandated task-list refresh is normal execution, not a boundary event.

Any yes hands back to the user with the report before continuing. When a criterion genuinely applies but its severity is unclear, the [supervision bias](#mid-phase-stop-triggers) applies to this evaluation itself: a false handback costs one exchange; a bad continue compounds silently across the phases that follow. With **all four criteria negative**, a `delegate` phase's default action is **continue** — state the pass and proceed with the report as notice. Doubt must be tied to a concrete criterion above; the absence of an explicit all-clear signal is not doubt, and only the forced-stop list below justifies waiting when the criteria are all negative.

**Forced stops regardless of agenda:**

- A recorded deviation from the plan in the completed phase.
- A judgment call made without codebase precedent.
- A blocked or not-yet-run gate.
- Contract, schema, or public-surface changes landed or upcoming in the next phase.
- A phase rated **Pairing** (`better-as-pair`) at kickoff — unless the approved agenda already records the user's informed downgrade for it (the downgrade was shown and approved), or the phase is scheduled `pair`.
- A phase rated **Complex** or **Very Complex** in the plan's Phase TOC (or by this run's independent rating) - complexity is a planning-time risk flag; the stop re-derives nothing, it surfaces the rating for an informed continue/redirect decision — satisfied in advance when the approved agenda shows the rating on the downgraded phase.

### issue artifact sync

If there is an **associated issue + plan artifact identity** (`<N>` + `<DOC_ID>` in session context), sync that artifact comment with `issue-artifact-upsert` using the local plan file as source of truth.

**First publication is the same obligation.** A plan with a known `<N>` but **no published artifact** (the planning-time publish offer was skipped or left unanswered) is a pending first publication, not a non-obligation — the freshness check at kickoff has nothing to compare and does not apply, but this section still does. Under `artifact_sync: auto` the first publish fires at kickoff; under `off` the plan stays local and the Sync line records the opt-out.

Required sync points:

1. **End of each completed phase (proactive):** run sync as part of the phase-complete handback flow; do not wait for the user to ask.
2. **Immediately after material/structural plan revisions (mid-phase exception):** if a confirmed plan edit changes phase/task structure, acceptance criteria, sequencing, or reflects significant divergence, sync right after the plan write is confirmed.

Sync procedure — policy-conditional per the commissioned `artifact_sync` key:

1. **`auto` (default): no per-sync confirm** — the commissioning grant covers it. Run the pre-upsert lint gate: `plan-parse <path> --lint --require-header` — errors block the sync until fixed (**the lint-gate bypass — publishing with errors as a documented deviation — always requires explicit user acceptance; standing auto-sync consent never covers it**); warnings surface for awareness. Then run `issue-artifact-upsert --issue <N> --body-file <path>` and report the outcome in the handback's Sync line.
2. **`off` (user opted out):** nothing fires; the Sync line reports `local-only (user opted out)`. A material plan revision under `off` is noted for the handback, not synced.
3. **No commissioned key (single-phase runs, pre-policy plans):** the legacy behavior applies — confirm with the user, lint gate, upsert.

**Pre-mutation tool check (all provider operations, not just sync):** all provider operations go through the workspace wrappers — `issue-*` exclusively for issue operations, `pr-*` / `project-*` / `pipelines-*` / inspection wrappers for the rest. There is no raw-CLI (`gh` for example) path for anything; an uncovered operation is surfaced as a tooling gap for the user to resolve. Precedent from earlier in a session does not override this; skill boundaries reset behavioral defaults.

Do not perform routine mid-phase syncs beyond the required material-revision exception above. If the session ends mid-phase, offer to sync the completed updates. **User-issued stops are not sync exemptions** — before honoring a stop, run the shared [stop protocol](../_conventions.md#stop-protocol-shared): tick done work, write pending plan deltas, update the run's session coordination registry section (one line: stopped, where it stands), and sync if the stop lands at a boundary or material revisions just landed; note the pending sync otherwise. At the final handback, mark the registry section exited before closing the engagement.

**Progress snapshot line (at every offered status comment):** whenever a status comment on the issue is drafted (phase handbacks that include one, return-after-gap status responses that get posted, or the end-of-engagement closeout below), include one stable, greppable line at the end of the draft:

```
Progress: <done>/<total> tasks (<pct>%), phase <n> of <N> — <YYYY-MM-DD>
```

Values come from `plan-parse <plan_file> --census` at draft time — never hand-counted. The ISO date suffix makes snapshot ordering body-derivable. The line rides in the existing confirm-then-post flow; no new gate. Purpose: durable trend anchors for `/devenv-board`, and human-scannable state in the issue thread.

**End-of-engagement closeout (required):** when the final in-scope phase is accepted, the plan file is now the as-built record. Before handing back:

1. **Verify plan currency.** Confirm every approved deviation, structural change, and added task from the run is reflected in the plan file — not just in phase handbacks. If anything is missing, write it in now (current-state prose).
2. **Flag the revised plan to the user.** State that the plan was updated during execution and now records the actual implementation.
3. **Offer the upsert.** If an associated issue artifact identity exists (`<N>` + `<DOC_ID>`), offer to sync the final as-built plan with `issue-artifact-upsert` for issue `<N>` — the last phase sync ran at that phase's handback and may not include closeout corrections. Follow the same confirm-then-run procedure as above; never upsert without explicit approval.
4. **File upstream-impact issues for architectural deviations.** When execution deviated from the plan in ways that indicate the upstream design artifacts are wrong (a blueprint component boundary didn't survive contact with the codebase, a specification item proved unmeasurable or wrong), offer to file an **upstream-impact issue** in the planning repo per the [upstream-impact filing recipe](../_shared/references/protocol-common.md#upstream-impact-filing). Ask the user before filing.
5. **Knowledge distillation (explicit request only).** Following the shared [knowledge distillation protocol](../common/references/knowledge-distillation-protocol.md): when the user explicitly asks to distill this session or calls out a specific point to add, scan for organization-specific knowledge (where things are wired in this org's repos, idioms of its libraries, its conventions and code standards — whether or not already written down — not procedural workflow rules), summarize the candidates in chat with their proposed target files, and let the user approve before anything is written to `repos/docs.copilot-knowledge`. The user reviews and commits. Never offer distillation unprompted. The same request also covers general knowledge discovered this session (emerging practices, engineering patterns that would hold at any organization) — those follow the [knowledge extraction protocol](../common/references/knowledge-extraction-protocol.md) into the `candidates/` area instead of the main body.

### Failure investigation is bounded by allowed tools

When a build or test failure is encountered, **surface it immediately** — even if it appears pre-existing or unrelated to the current changes. Do not self-assign an investigation task that requires a prohibited operation.

**Never use `git stash`, `git checkout`, `git reset`, or any mutating git command to isolate whether a failure pre-dates the current changes — not even to "just confirm before reporting."** The prohibition applies here exactly as everywhere else. The correct action is to surface the failure with the evidence already available: the error output, which files were changed this session, what commands were run.

**When read-only evidence is not enough.** If the AI genuinely needs information that would require a mutating git operation (e.g. a before/after baseline comparison to confirm whether failures are pre-existing), it must not run those commands itself. Instead:

1. State the objective clearly — what question needs answering and why read-only tools can't answer it.
2. Draft the exact sequence of commands the user should run.
3. Ask the user to run them and report back.

Example:

> *"🔴 I want to confirm these 90 test failures are pre-existing and not introduced by my changes. To get a clean baseline, please run:*
> *1. `git stash` — sets aside my current changes*
> *2. `dotnet test --filter Category=DeferredCommit 2>&1 | tail -5` — records the pre-change failure count*
> *3. `git stash pop` — restores my changes*
> *How many failures did the baseline show?"*

Example format for failure surfacing:

> *"🛑 Hit a build failure that appears pre-existing and unrelated to my changes: `NU1605` version conflict in `ChangeHistory.csproj` (I never touched this file). It cascades to the test build. Tasks 1.1–1.6 are complete but I can't verify the build with them in place until this is resolved. How would you like to handle it?"*

The user decides how to investigate. The AI provides evidence; the human directs.

> **Switching to pair-programming mid-session:** follow the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md) as the suitability note above applies it — both options, a new session recommended, the explicit yes naming the option, the frame-close line, and this run's registry section parked. Do not continue in delegation mode pretending to pair-program.

When escalation indicates the plan itself is no longer reliable, recommend `/devenv-refine-plan` before continuing implementation.

Before making that recommendation, write an escalation handoff record into the plan using existing sections:

- phase-level Watch Outs / Decisions
- task-level `decision:` metadata + inline `[QUESTION]` where relevant
- plan-level `## Pending Questions` only for truly plan-level unresolved items
- a concise current-state escalation note in the relevant phase/task/question sections summarizing attempted paths, unresolved blockers, and recommended next step

Follow the required structure and completeness checklist in [decision-resolution-protocol.md](../common/references/decision-resolution-protocol.md).

If the user independently decides to return to planning, treat that as authoritative and run the same escalation handoff flow immediately (without requiring threshold proof).

## Always Work From Current Files

The AI's in-context view of a file is a **cache** — invalidated the moment any edit is made. Re-read a file before making any claim about its current contents if any edits have occurred this session. See the shared [file-freshness rule](../common/references/file-freshness.md) for the full protocol.

## Forward Guidance Comments

Follow the shared [Forward Guidance Comments](../common/references/execution-gates.md#forward-guidance-comments) protocol — it applies identically here. Essentials: any comment referencing the plan or future work must use `FIXME:DEVENV[...]: ...` (plan-bounded, merge-blocking) or `TODO:DEVENV[...]: ... — remove when <condition>` (cross-plan, sanctioned to ship) markers (never plain TODO/FIXME, never permanent plan-referencing comments) — code comments in source files, `<!-- ... -->` annotations in documents; annotate AC-satisfying work with `[AC-N]`; at kickoff, run `devenv-marker-check --todo-report` in the working scope and surface existing hits as session constraints; remove FIXME markers when their work lands; after any mid-phase plan revision, run the DEVENV forward-comment audit. Marker-form examples and the `<plan-key>` rule are in the canonical section.

## AC Review Gate

Run after all implementation phases, before Cleanup, exactly as defined in the shared [AC Review Gate](../common/references/execution-gates.md#ac-review-gate): scan `[AC-` comments, tick objectively-verifiable ACs with cited evidence, present judgment ACs to the user, and surface ACs with no matching comment. All ACs must be `[x]` or explicitly deferred/retired before Cleanup. Full protocol: [phase-gates.md](../devenv-pair/references/phase-gates.md).

## Phase Completion Gate

Before declaring a phase complete and handing back, run the committability checklist as defined in the shared [Phase Completion Gate](../common/references/execution-gates.md#phase-completion-gate): run the plan's **declared verification gates** — for code-declared plans (the default; also the assumption for plans with no `**Verification**` line) that is all tests pass, coverage not regressed, new tests assert observable behavior, no blocking TODOs, no remaining `FIXME:DEVENV[...]:` markers, no condition-less `TODO:DEVENV[...]:` markers, and no unresolved foreign FIXME comments ([foreign-comment scan](../common/references/execution-gates.md#foreign-comment-scan-user-fixmetodo-sweep)); for non-code declarations, run what the plan declares instead (the test/coverage items do not apply) and treat failures identically. Under `code (milestone-green)`, expected-red tests in the plan's red-test register do not fail intermediate non-milestone phases (build compiles, non-registered tests pass, reds registered); milestone phases run the full checklist, and red-past-closure or unregistered reds are blockers. Coverage drops are blockers. In the final implementation phase, no AC may remain unchecked — every AC `[x]` or explicitly deferred/retired. Full coverage-drop protocol and override options: [phase-gates.md](../devenv-pair/references/phase-gates.md).

## Next-step offer

Per the shared [next-step offer](../common/references/execution-gates.md#next-step-offer-wrap-up-convention) convention, wrap-up ends with one structured offer: the accepted as-built plan usually hands off to `/devenv-open-pr` ("open a PR"), or `/devenv-refine-plan` if the run exposed plan-level drift.

## Anti-patterns

- Starting work without an explicit plan.
- Skipping the suitability analysis.
- Flagging a high-impact phase and then ignoring the user's decision to proceed — accept it or escalate clearly, not both.
- Stopping mid-phase for minor decisions that should be handled and noted in the handback.
- Batching **blocking** concerns instead of surfacing them immediately mid-phase.
- Taking a dubious shortcut (restoring reverted code, skipping a required step, papering over a failure, adding workaround code just to get unstuck) instead of stopping and asking for help.
- Continuing after a wall by introducing placeholder, fallback, or other hack logic whose main purpose is to avoid asking the user for direction.
- Adding bridge code (even approved) without its `FIXME:DEVENV[...]:` marker and a plan item for its removal — unmarked bridges slip into pull requests.
- Writing a hack to satisfy conflicting constraints (plan vs. conventions vs. user directives) without stopping to surface the collision first — and, if the user approves it, leaving it undocumented instead of marking it with a `// HACK:` comment.
- Treating unattended execution as legitimate without an explicit `/devenv-delegate` commission — this skill's rules apply only because the user invoked it; they do not transfer to sessions running under other skills. A launch brief with a matching recorded approval is a commission; a brief without one, or a relayed "go ahead", is not.
- Accepting an in-context task list (pasted or carried from pair) as the execution ledger directly — ad-hoc lists are input only and must pass the viability audit and be materialized into a plan file before any execution.
- Injecting dated-amendment markers ("Amended <date>", "(decision <date>)") into plan prose instead of rewriting sections as current state — even when existing plan text carries dated precedent; history belongs in the handback.
- Silently absorbing a challenge that was worked through — proceeding past it is acceptable when no stop trigger applies, but the handback must say what happened; an explicitly empty **Challenges** line is required, not an omitted one.
- Accepting a user-approved deviation verbally but never writing it into the plan — approval without a plan write leaves the plan describing a superseded path, breaking the as-built record.
- Ending the engagement with plan updates unflagged and the final as-built plan unsynced — closeout must verify plan currency, tell the user the plan changed, and offer the upsert.
- Ending the engagement with architectural deviations unreported upstream — closeout files (or offers to file) upstream-impact issues so the specs/blueprint queue stays fed.
- Writing to `repos/docs.copilot-knowledge` without explicit user approval of the specific additions — knowledge suggestions are surfaced in chat first; the user reviews and commits (see the [knowledge distillation protocol](../common/references/knowledge-distillation-protocol.md)).
- Mining the conversation for extra knowledge candidates after the user explicitly called out a specific point to add — use their point alone.
- Weakening/removing failing behavior assertions to get green status instead of fixing the defect.
- Attempting a mutating git operation as a repair — unstaging, resetting to the last commit, restoring files from HEAD after corrupting them — instead of stopping immediately and handing the recovery to the user — including under guard-shaped framing (an `echo` chained after the command with `;` does not gate it).
- A phase handback without **review hotspots** when hotspot-worthy work was done.
- Auto-proceeding past a gate-mode boundary without user review and approval — or, the mirror defect: stopping and asking for approval at a checkpoint-mode boundary whose evaluation passed, silently reverting the user's commissioned trust grant to gate behavior.
- Self-granting autonomy beyond the approved agenda or escalating it mid-run — the execution agenda is commissioned and approved before the run, and changed only by the user, at any point.
- Writing the agenda into the session file without presenting the map for approval (or, in an [orchestrated run](#orchestrated-run), without a recorded approval that matches the plan) — "the directive was clear" does not waive the presentation gate; the map is where a `pair` entry that contradicts the user's blanket directive becomes visible *at commissioning* instead of five phases later at the boundary. The same defect family: applying the blanket-directive downgrade to some Pairing phases but not all (a Complex rating is not an exemption), and recording mode attributions to user freeform answers that were never said — provenance is quotable or it is not recorded.
- Reading a freeform supervision answer ("I will do supervised") as review temperature rather than cadence — subordinating it to the structured boundary-mode selection, then running the phase whole with boundary-only handbacks; "supervised" names the handback grain.
- Running scope past micro under a micro-commission minimal ledger without stopping to convert — the minimal ledger covers one concern, one sitting; growth without conversion is silent scope drift under a commission that was never sized for it.
- Treating a `delegate`-mode phase as license to skip the boundary's mechanical work — gates, ledger reconciliation, and the report run in every mode; only the wait is conditional.
- Running unattended without a commissioned `unattended` agenda entry — the mode is a commission, not an inference from silence; a quiet user is a parked run, never an absent one.
- Letting unattended latitude leak past the declared stretch or past its hard stop triggers — permission gates, `owner: User`/`Research:` tasks, hack/workaround code, plan-invalidating forks, and repo-write-set boundaries are mode-invariant.
- Continuing past a spent time budget because the boundary evaluation is clean — the budget is a commissioned reunion point, not a suggestion; hand back and name it in the stop trigger.
- Self-disposing review findings outside `unattended` mode — the disposition gate's user-approval requirement is intact for every other mode.
- Hosting a feedback-bearing walk-through inside the run instead of parking for the chat tour — the executor's voice and the ledger boundary both depend on the hand-off.
- Treating between-phase requests as out-of-scope — minor work should just be done; larger work should be offered as a plan edit.
- Silently expanding scope beyond what was delegated.
- Emitting file links that haven't been confirmed to exist (guessed paths).
- Closing cleanup tasks after marker-only removal while temporary scaffold artifacts still exist.

## Sibling skills

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
