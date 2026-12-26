# Workflow Guide

This document describes the delivery methodology used in this workspace.

The workflow stands on its own regardless of who is doing the work: a human engineer, an AI assistant, or a mix of both. The Devenv skills are one way to carry out this workflow consistently, but they are not the workflow itself.

Use this guide when you want the end-to-end methodology rather than a tool catalog.

## Principles

- **Top-down delivery** — start with the highest-level artifact that makes sense for the work, then flow downward through the stack of increasingly specific artifacts.
- **Execution mode by risk and collaboration needs** — choose the right execution mode (collaborative vs delegated) based on the work's impact, novelty, and need for human involvement
- **Responsibility and Accountability** — the **engineer** is **always** the **responsible** party for the work, even when AI-assisted; the AI provides support but does not own outcomes.  "The AI did it" is not an acceptable explanation for a shipped change.  
- **Plans follow the engineer** — plans are current-state execution artifacts, not prescriptive contracts. The engineer drives; the plan is continuously reconciled to what actually happened. When reality diverges from the plan, update the plan (with confirmation whenever intent is ambiguous) so it reflects truth rather than forcing behavior.
- **A plan starts theoretical and ends as-built** — at creation a plan is the *theoretical* way to implement; during and after execution it is kept current so that at completion it records the *actual* way the work was *really* implemented. A completed plan is therefore a trustworthy as-built record for upstream artifacts (grooming documents, blueprints) to reconcile against.
- **Three homes for three questions** — living documents (specifications, blueprints, roadmaps) carry the target state (*what it is*) — blueprints and roadmaps including the rationale for their current shape — ADRs carry the rationale (*why*) behind specification decisions and live only in the planning repo, git and issue-edit history carry the chronology (*when*). No artifact carries another home's content.
- **Attribution is human-only** — artifact authorship and revision entries attribute work to the current user/engineer (or team/repo context), never to the AI or a specific model. Historical notes describe changes, not model actors. Commit messages and posted issue/PR text are checked by tools, not left to this rule: see [Attribution](./Commit-Conventions.md#attribution).
- **Organic comprehension** - Take the danger of comprehension deficit seriously.  Understand what you are doing and be able to explain it. Do not treat the AI as a black box or a magic wand.  If you don't understand something, ask questions, seek clarification, and do not proceed until you have a clear mental model.
- **AI is a tool, not a teammate** — use the AI for what it's good at (drafting, summarizing, suggesting) but do not treat it as a human collaborator with agency or ownership. Always maintain human control and oversight.
- **Decision gates are hard stops** — when execution raises a decision that must be resolved before continuing, no mutating action happens until the engineer explicitly approves the path. Silence or generic "go ahead" navigation is not approval.
- **Durable artifacts use durable names** — long-lived repository artifacts (files, classes, methods, tests, docs) must be named for stable domain concepts or behavior families, not transient execution labels (phase, step, milestone, task). If a transiently named scaffold is unavoidable, mark it with DEVENV and schedule explicit cleanup before completion.
- **Do the hard thing** - resist the temptation to skip steps or take shortcuts.  If you don't understand something, work at it until you do.  Choose to do work you are tempted to delegate when there is a good reason to do so.
- **Think deeply** - don't just ask "what should I do?" but also "why am I doing this? What is the goal? What are the trade-offs? What could go wrong? What would a good outcome look like?"  What patterns can be applied?
- **Move slow to move fast** - take the time to do things right, especially in the early stages of understanding and planning.  This will pay off in faster execution and better outcomes later on.

## Core idea

The workflow moves downward through a stack of increasingly specific artifacts:

```text
Idea / request
  -> Specifications
  -> Blueprint
  -> Grooming
  -> Plan
  -> Execution
  -> Review / merge
```

Each layer answers a different question:

- Specifications: what should the system do?
- Blueprint: how should the system be structured at the system level?
- Grooming: what is the component-level design direction, and what is the issue attack plan (Feature/Fix/Task by repo, independently shippable slices)?
- Plan: what are the executable phases and tasks for one selected issue slice?
- Execution: build and validate the work.

Durable issue-backed artifact note:

- Grooming artifacts and plans may be persisted as deterministic issue comment artifacts rather than issue-body text.
- When an issue holds multiple plans, each plan is a separate artifact selected by `doc_id`.
- The issue description remains general context; it is not the canonical storage location for plans.

The important rule is that you do not skip to a lower layer when the uncertainty still belongs to an upper layer.

Progress note: progress at any layer is a **derived view** over ground truth (task checkboxes, issue state, PRs, labels, git) — never stored. See [Progress Reporting](./Progress-Reporting.md) for the roll-up model, the `Progress:` snapshot-line convention, and `/devenv-board`.

## Command guard

Which commands an AI session may run — and how the user grants or refuses more — is the
[Command Guard](./Command-Guard.md) contract; the guard acts on every AI shell call, so no
step of this workflow bypasses it.

## Merge policy

Org repos merge by **rebase** — every feature-branch commit lands on master as its
own unit, linearized in order. The full contract (master-relative commit types,
breaking-change handling, WIP rules) is [Commit Conventions](./Commit-Conventions.md);
the delivery-flow consequences live here. Day-to-day judgment — commit shaping,
worked scenarios, cost mitigations — is the [Rebase Commit Guide](./Rebase-Commit-Guide.md).

**Benefits of rebase over squash:**

- **Durable history** — every commit is a first-class deliverable on master; bugs
  trace to the commit that introduced them, and `git revert` works per commit
  (squash made single-commit revert impossible).
- **Progressive partial merges** — a ready prefix of a branch can merge while work
  continues (`pr-create --at`), instead of waiting for the whole branch.
- **Honest types** — commit types declare their relation to master, so history
  reads as what actually happened, not as one averaged blob.

**Consequences you must plan for:**

- **No squash fallback for mid-stack conflicts.** If a middle commit conflicts on
  rebase, the fix is to rebase — never a squash around it. Recovery:
  1. `git fetch origin`
  2. `git rebase origin/master` — stop at the conflicting commit
  3. Resolve, `git add`, `git rebase --continue` (repeat per commit)
  4. If the branch becomes unrecoverable mid-rebase, `git rebase --abort` returns
     it to the pre-rebase state; then restructure locally before retrying.
  The AI never runs these — the user does (no-mutating-git rule); skills surface
  the exact commands.
- **Every commit must stand alone.** Introduce-then-reverse breaking pairs get
  restructured *before* merge; a commit that only patches its sibling gets squashed
  into it locally first. `/devenv-commit` assesses this when it divides the changes.
- **You approve the titles, once.** `/devenv-commit` shows a table of the commits it
  will make, takes your changes by line number, and after your approval makes all of
  them, and pushes if you asked for it. When it is not clear how to divide the changes,
  it shows the possible layouts and lets you choose. Say "commit without asking" to
  skip the look. `/devenv-delegate` commits at the commit points of its plan while it runs
  on a ticket branch, and shows you the titles once before anything is pushed. The title carries the message; the details belong in the PR.
- **"Open a PR" opens it.** `/devenv-open-pr` pushes what is unpushed, opens the PR and
  shows the link with the points it decided itself. Ask to see the draft first if you
  want to. The PR documents the change: what, why, the decisions, and how it was tested.
- **`WIP:` commits never reach master.** The merge tooling hard-rejects WIP-bearing
  ranges; `git-unwip` soft-resets past them. The `git wip` escape hatch stays
  available for mid-work saves — it just cannot ride a PR in.

## Default delivery flow

This is the normal happy path. The artifacts flow through skills; in parallel, the issues carrying them advance through the status column — TBD, To-Groom, Ready, Implementing, Review, Merged, Staging, Production — driven by the signals those same skills and tools fire. The card mechanics (what moves a status, how parents track children) are defined in [Issue Workflow](./Issue-Workflow.md); this page covers the artifact flow.

```text
Raw idea / request
   |
   v
Specifications
   |
   v
Blueprint
   |
   v
Grooming
   |
   v
Plan
   |
   +--> Execution: collaborative / high-impact mode
   |
   +--> Execution: delegated / mechanical mode
           |
           v
      Review / merge / follow-up feedback
```

In Devenv, the usual skill mapping is:

- Specifications -> `/devenv-write-specifications`
- Blueprint -> `/devenv-create-blueprint`
- Grooming -> `/devenv-groom`
- Plan -> `/devenv-plan`
- Collaborative execution -> `/devenv-pair`
- Delegated execution -> `/devenv-delegate`
- Review / merge -> `/devenv-commit`, `/devenv-open-pr`, `/devenv-address-pr-comments`; complex plans may also encode a Review **phase inside execution** — see the [plan-encoded review protocol](../copilot/skills/common/references/plan-encoded-review.md)

Supporting view: the same happy path with Devenv skill support looks like this:

```text
Raw idea / request
  |
  v
Specifications
  |   supported by: /devenv-write-specifications
  v
Blueprint
  |   supported by: /devenv-create-blueprint
  v
Grooming
  |   supported by: /devenv-groom
  v
Plan
  |   supported by: /devenv-plan
  v
Execution
  |   supported by: /devenv-pair
  |              or /devenv-delegate
  v
Review / merge / follow-up feedback
      supported by: /devenv-commit
                 -> /devenv-open-pr
                 -> /devenv-address-pr-comments
   (complex plans: the plan's own Review phase runs inside execution —
    adversarial rounds whose approved findings fold back into the plan;
    see the [plan-encoded review protocol](../copilot/skills/common/references/plan-encoded-review.md))
```

Read this as tool support layered onto the workflow, not as a replacement for the workflow itself.

## The two-session pattern (partner / reviewer)

Recommended for work where pre-commit review matters: run **two chat sessions** side by side.

- **Partner session** — `/devenv-pair` or `/devenv-delegate` doing the implementation. It never reviews its own work deeply. `/devenv-pair` never commits. `/devenv-delegate` commits at the commit points of its plan when it runs on a ticket branch; say "do not commit during the run" if you want the reviewer session to do it.
- **Reviewer session** — `/devenv-review` and `/devenv-commit` in a **tick/tock cycle**: tick = the partner finishes a chunk; tock = the reviewer runs `"review uncommitted"` (targets staged + working-tree changes vs HEAD), the user works the findings, then `/devenv-commit` lands the approved state. Reviewing can even happen while the partner starts the next chunk.

The point is **separation of concerns**: the reviewer session stays unpolluted from partner bias — a session that wrote the code reviewing it itself is adversarially weak. Deep review lives in the reviewer session; the commit skill stays slim (a look at the changes + marker gate only). Within a single pairing conversation, ordinary quick looks at each other's changes remain exactly that — conversation, not formal review rounds.

### Context pollution (why the separation works)

**Everything fed to an agent shapes its subsequent output.** A session that has seen the implementer's reasoning, dead ends, and justifications can no longer judge the result neutrally — it is anchored on *what was done* instead of *what should be*. The separation above is the working cure: the reviewer never drinks the implementer's context.

This generalizes beyond partner/reviewer. Sessions fall into categories by what they do and how much pollution they can tolerate:

| Category | Skills | Pollutes itself? | Pollution sensitivity |
|---|---|---|---|
| **Implement** (partner) | pair, delegate | yes, heavily | medium — execution tolerates residue better than judgment |
| **Review** (critique) | review, commit | — | **highest** — bias here silently corrupts the safety net |
| **Plan / design** | plan, groom, design, write-specifications | yes | high — decisions inherit polluted framing |
| **Explore** (read-only) | chat, load, research, board | disposable by design | none — these run as read-only forks and are thrown away |
| **Maintain** (meta) | skill-maintenance, document, audit | self-contained | low-medium |

Two rules fall out of the table:

- **Scope the reviewer's inputs.** Hand the reviewer session the plan and the diff — not the partner chat transcript. A reviewer that has read the implementer's reasoning acquires the same bias the subagent brief avoids by scoping its inputs.
- **Watch for reviewer drift-into-fixing.** If the reviewer session starts *fixing* findings, it becomes a second implementer — and the next tick's review is self-review again. Findings go back to the partner session to work; the reviewer critiques, it does not repair.

Automated review solves the bias structurally — the plan-encoded review dispatches a self-contained **subagent** with fresh eyes precisely because the session may have written the code under review. A human splitting partner/reviewer tabs is applying the same principle by hand.

## Session discipline (one session, one concern)

The two-session pattern generalizes: keep sessions separated **by concern**, not just partner-vs-reviewer. Skill instructions do not unload — a skill invoked mid-session leaves its procedure (and any commission it opened) cohabiting with whatever runs next, and that cohabitation is where jurisdiction mistakes happen (a repository edit made under no clearly named frame; a read-only skill's rules silently bent). The discipline:

1. **Fork when context is valuable.** Need something a *different* skill does best while a commission is open? Fork the session — the new session inherits the valuable context but carries **no live commission**. Do the other work there; close the fork when done. Returning to the original commission is explicit: go back to the original session and say "continue".
2. **Fresh session + `/devenv-load` when context shouldn't travel.** When the prior session's residue would pollute the new work (drastically different skill, different concern, emotionally loaded history like a failed attempt), open clean and let `/devenv-load` rebuild repo context cheaply.
3. **Keep skill changes clean.** Within one session, switch skills only when the new skill's frame is unambiguous and no open commission claims the action — and when a repository mutation happens under *any* skill, the governing frame gets named in one line (see the `name-the-frame` rule in `copilot/copilot-rules.md`).

**The one rule under all of it: one session = one live frame that may mutate the repository or the tracker.** Read-only forks (chat, review, load) are disposable — no bookkeeping needed. Only sessions holding an open commission (pair engagement, delegate commission, an execution skill paused at a boundary) count against your attention.

**The commission never forks.** Forking carries *context*; it never carries *authority*. Two sessions must never run the same plan — delegate's single-writer-per-plan rule is the existing enforcement; this discipline is how you avoid ever testing it.

**Return is explicit.** A paused commission does not resume because you came back to its tab — it resumes when you tell it to ("continue", "proceed to phase 5"). This is the same gate delegation already requires; the discipline just makes it easy instead of requiring willpower against a cohabiting skill frame.

### Worked example — the jurisdiction incident this rule prevents

> 1. Delegate commission (phases 4–6) pauses at a checkpoint boundary in session A.
> 2. User wants a scoped question answered → old habit: invoke `/devenv-chat` in session A. The commission's handback window and chat's read-only rule now cohabit; neither knows the other is there.
> 3. User then asks for a code edit (a TODO marker). Which frame governs? The AI must silently pick — and whichever it picks, the user cannot audit it. **This exact ambiguity produced a real diagnostic report.**
>
> Under session discipline: at step 2, **fork** — session B answers the chat question read-only, carrying all the useful context from A but zero authority to mutate. A code-edit request in B gets one of two clean answers: "that's the commission's work — session A, handback window" (return to A) or an explicit named-frame fix under B's own rules. At no point does an unauditable mutation happen.

### Choosing the move

| Situation | Move |
|---|---|
| Different skill, same context would help, commission open | **Fork** — do the side work in the fork, return to the original explicitly |
| New task, prior session's frame/history would pollute it | **Fresh session** — optionally warmed by `/devenv-load` |
| Same concern continues, no commission conflict | Stay in-session; follow the [Skill Handoff Protocol](../copilot/skills/common/references/skill-handoff-protocol.md) — the old skill's frame closes, its conclusions and consent do not carry over, and starting a new session instead is always your choice |
| Quick question mid-commission, read-only | Either: ask in the commission session (handback windows allow Q&A), or fork if you want the commission tab untouched |
| Two sessions would touch the same plan | **Never** — the commission never forks; one writer per plan |

### Fork or restore: sizing the tangent

Forks carry context forward; **restores rewind it away**. Chat sessions in VS Code can be restored to an earlier request (checkpoint restore) — the turns after the checkpoint are discarded from that session. Sizing rule — what matters is how *valuable* the current context is and how *large* the tangent is:

- **Valuable context + large new direction → fork.** The fork inherits everything valuable; the new direction becomes the fork's line (or the fork *becomes* the main line, and the original pauses). A reliable signal that you have crossed into this case: **you invoke a different skill.**
- **Valuable context + small, short tangent → restore.** Take the tangent in the same session, then **restore to the checkpoint before the tangent** — the tangent's turns are discarded and the main line's context stays as if it never happened.
- **Couldn't tell until mid-tangent → fork from before.** Fork the session back to the checkpoint *preceding* the tangent. That fork — clean of the tangent — becomes the place to resume the original effort; the tangent continues in the original session (or a fresh one) if it is still worth finishing.

Worked example — **the explanation rabbit hole** (the most common tangent of this kind): the user asks for an explanation of something; a simple explanation turns into a long discussion; the valuable pre-discussion context is now buried under a pile of tangential turns. The move: fork from *before* the explanation began, resume the main work on the fork. (Scope note: the `explain-simply` rule in `copilot/copilot-rules.md` governs the explanation's *output register* — that ends when work resumes. Session discipline governs its *context* — the tangent's turns still pollute even after the simple-register posture ends. Forking is how the second problem gets solved.)

### Context hygiene

- **State lives in files, so forks and restores are cheap.** The plan, `session-state-*.md` (the pair/delegate coordination registry), and session memory hold the durable context; the chat transcript is disposable. Never let durable context live only in the chat — that is what makes a fork reconstruct in seconds instead of being a loss.
- **Pollution is asymmetric.** Judgment surfaces (review, planning decisions) are corrupted by residue far more easily than execution is; that is why the table above rates sensitivity, not just exposure.
- **Compaction is a pollution event too.** Long sessions auto-compact lossy; a single tab ridden across days of mixed work degrades quietly. If a session has been through several compactions or a context restore, prefer starting fresh with `/devenv-load` over trusting the surviving summary.
- **Agent mistakes from missing knowledge are posterity issues.** When an agent errs because it *didn't know* what it should do (an org convention, a wiring fact), that is fixable for every future agent: file the gap as an issue in `repos/docs.copilot-knowledge` — never edit `copilot/knowledge/` directly (two-clone model). Mistakes from *wrong or missing instructions* are devenv issues instead. Diagnose which kind before filing.

### Managing multiple sessions (human attention advice)

Running two or more agent sessions at once is normal — these rules keep it from turning into churn:

- **One session, one thing at a time.** Session discipline already pushes this way; keep it true on the human side too. A session that is halfway between concerns is the one that produces jurisdiction mistakes.
- **Budget demanding sessions, not open tabs.** The right number depends on what is in flight — a long-running delegate in the background is free until it hands back. What actually costs attention is **switching**, so aim to keep at most **two sessions actively trading the ball with you**; three is the yellow zone where things start slipping. Two background delegations can legitimately coexist with two pairing sessions — as long as the delegations are running, not paused.
- **Follow each handback through.** When a session pauses and hands back to you, stay with *it* until the ball is back in the agent's court and it will be busy for a while. Rapid-switching between sessions that are all waiting on you is how every session gets half-answers.
- **Prefer sessions within the same project.** Cross-project sessions work, but every switch pays a context-reload tax twice — once per project. Same-project sessions share the mental model, and the tab labels stay meaningful.
- **Match commission modes to your attention budget.** Commissioning is attention scheduling: a checkpoint-mode delegate that stops at every boundary is a queue of interruptions. If you are about to go heads-down in a pairing session, commission background work in a mode whose stopping rhythm matches the attention you actually have.
- **Pausing is free — use it.** A paused session loses nothing: the plan and state file hold its context, nothing decays while it waits. Drain one handback to completion before touching the next; the others can wait as long as they need. Feeling obligated to answer three waiting sessions "in parallel" produces three half-answers.
- **Route inter-session information through artifacts, not through your head.** If you find yourself relaying findings from session B into session C, that is human-as-message-bus — expensive and lossy. Hand state over as a plan, an issue comment, or a state file; if it cannot be an artifact, the work probably belongs in one session.
- **Name your tabs by frame.** "pair auth-2.4", "reviewer — uncommitted", "delegate #72". The *which tab was the reviewer?* mixup is exactly the confusion the pollution doctrine warns about; a label kills it cheaply.
- **Park deliberately at boundaries.** End of day or a context switch: wrap up or state-file-park each open session rather than leaving several half-open overnight. Stale half-open sessions are both a resume cost and a compaction-pollution risk.
- **Same repo, multiple sessions: same plan or clear boundaries.** Two sessions in one working tree with no declared relationship is provenance chaos. The legitimate shape is sessions that **relate to the same plan** — delegating one phase while noodling through a later task, for example — where the plan is the shared boundary and the single-writer rule tells you who owns what. The **session coordination registry** (`session-state-<plan-stem>.md` in the repo's `.local-artifacts/`) is what makes this shape work without you as the message bus: each active pair or delegate session records its presence, mode, claimed coarse area, and local-only notes in its own section, and reads the others' before touching files — so sessions stay out of each other's way and recognize each other's edits instead of alarming on them. The registry is awareness only: the plan alone remains the record another person or agent needs to pick the work up. Sessions share one coordination file when they share mutation territory (the [membership rule](../copilot/skills/common/references/session-coordination.md#what-this-file-is--and-is-not)); read-only producers are not members. When sessions drift apart in scope or touch overlapping areas without registry territory, harden the boundary: declared territories (pair's parallel mode) or separate clones.

### Running a supervised delegation alongside a pair session

A supervised delegation and a pairing session are designed to run at the same time — in two chats, against the same repo. The pattern leans on supervised's parkable character: the delegate run parks at every hand-back (a wait state with no clock), and while it waits you drive `/devenv-pair` in another session. When the pair session reaches a natural stop, you carry the answer, direction, or skip-ahead back to the parked run, and it resumes from exactly where it stopped.

The back-and-forth rhythm:

1. **Commission supervised.** The delegate run starts; its first hand-back arrives quickly (kickoff decisions, per-task review — whichever cadence you commissioned).
2. **Park and switch.** Leave the hand-back unanswered when the pair session can inform it. The run loses nothing while parked — the plan and state file hold its context.
3. **Pair.** Work the pair session on what deserves two minds — usually the high-impact tasks the delegate agenda deliberately scheduled as `pair` or deferred.
4. **Return with the ball.** Answer the parked hand-back with what the pair session produced — a decision, a correction, "skip 3.4, take 3.5 next" — and the run continues.

What keeps it safe:

- **The session coordination registry is the handshake.** Both sessions open a section in `.local-artifacts/session-state-<plan-stem>.md` — status line, mode, claimed territory — and read the other's before touching files. This is what lets the pair session's edits be recognized instead of alarmed on ("foreign working-tree changes") when the delegate resumes.
- **Same plan, related territories.** The sanctioned shape is both sessions relating to the same plan with clear territory separation — the delegate executes its phase list while the pair session works a deferred or later task. Two *delegate* runs on one plan are prohibited outright; pair + delegate on one plan is the sanctioned mixed shape, and the registry is what makes it legible to both sides.
- **Follow each handback through.** The attention advice above applies doubly here: drain the delegate's hand-back before diving deep into pair work, or you accumulate half-answered parks.

### Running several tickets from one session (preview)

`/devenv-orchestrate` takes the opening of sessions and the watching of them off you. The decisions stay with you.

Not sure how to run a large goal? Ask `/devenv-orchestrate` how to run it. It recommends the steps and starts nothing.

1. **Prepare.** `/devenv-groom` and `/devenv-create-roadmap` write a wave table: which tickets can go at the same time, and what each one waits for. Without one, the orchestrator proposes it.
2. **Agree the run-sheet.** You see every ticket with its skill, kind, model and effort, change what you like, and say yes. It is kept on the root ticket.
3. **Answer.** Workers run in the background and report. Quick questions are answered in the orchestrating session. You approve documents and the titles of commits there too, or in the control panel. For discussions you open the worker's own session.
4. **Land the work.** Only one worker at a time changes code in a repo, and the repo stays with its ticket until the PR is open. When the run-sheet includes commits and PRs, you see the titles of a ticket's commits once; then they are made and pushed, and the PR is opened. The orchestrator creates the branch of each ticket, merges a PR when you say so, and then goes back to the default branch. Commit finished work early: it lets the next ticket start.

An unattended worker executes only a plan whose agenda you approved, at the end of `/devenv-plan` or in a later session on that plan. The approval ends when the plan's repos, its list of phases or the agenda change. Editing a task does not end it, so ask for a new approval, or withdraw the old one, if you rewrite what a phase does.

**One session, one concern still holds:** each worker has one ticket, and the orchestrating session does no ticket work itself. More workers do not give you more attention. If questions pile up, lower the limit rather than answering faster.

### Unattended runs and walk-through reviews

**Unattended mode** is the clock-shaped background option: when you will genuinely be away — overnight, a long stretch of focused other work — commission the delegated run `unattended` for a declared stretch (phases 2–4, the whole plan). The run makes reversible pre-merge decisions itself (including review-finding fixes), records each one, and stops only for the hard triggers (plan-intent ambiguity, hack code, user-owned tasks, true blockers). The stretch's end is a mandatory hand-back that surfaces every self-made decision for your veto — and the stretch may carry a **time budget** ("give it two hours"), in which case the run hands back at the first checkpoint after the budget is spent. It is commissioned exactly like any other agenda mode — never inferred from your silence — and it never softens the gates of the run's other phases.

**Walk-through reviews at hand-backs** close the loop for judgment-call-heavy work: any hand-back can be walked through stop by stop. The run parks, hands the diff to a `/devenv-chat` guided tour in a forked or fresh session, and stays dormant while you flag stops in the tour; when you say the tour is complete, the run wakes and addresses the flags from the tour ledger. Offered proactively when a hand-back carried the signals (a pairing-recommended phase ran delegated, a precedent-free call, hotspots, a deviation); available on request at any hand-back. This is the recommended review path when a plan recommended pairing but the phase ran delegated anyway.

## Alternative delivery flows

There are a few variations on the default flow that are still valid but less common. Some examples:

### A design discussion is needed to resolve one bounded blocker during grooming

```text
[ upstream steps ] 
       |
       v
   Blueprint
       |
       v
**Design discussion**
       |
       v
   Grooming
       |
       v
[ downstream steps ]
```

Or ...

```text
                      [ upstream steps ] 
                              |
                              v
**Design discussion(s)** -> Blueprint
                              |
                              v
**Design discussion(s)** -> Grooming
                              |
                              v
                      [ downstream steps ]
```

### One or more research tasks are needed to understand something that will go into grooming

```text
            [ upstream steps ]
                   |
                   v
                Blueprint
                    |
                    v
**Research** -> Grooming
                    |
                    v
            [ downstream steps ]
```

### A bug or isolated feature leads directly to grooming

Usually fed by research (see the section above); when the research answered everything, this is a short stop:

```text
**Research** -> Grooming
                    |
                    v
            [ downstream steps ]
```

### A bug or *small* feature directly leads to a plan

Optionally with or without research or a design discussion:

```text
**Research** -> Plan
                    |
                    v
            [ Implementation ]
```

### Working without a plan

In cases of *very small* and very well understood work, it's possible to execute directly without a plan.  This should be done with caution.  A plan helps both the implementation and also to later understand the work that was done.

## Choose the execution mode

Once a plan exists, execution branches by risk and collaboration needs.

```text
Plan exists?
  |
  +-- no  --> Create or refine the plan first
  |
  +-- yes --> Is the work high-impact, novel, or strongly collaborative?
                |
                +-- yes --> Collaborative execution
                |
                +-- no  --> Delegated / mechanical execution
```

Methodologically:

- Use collaborative execution when the human should stay tightly involved in decisions.
- Use delegated execution when the work is mostly mechanical and review can happen at larger checkpoints.

In Devenv, that usually maps to `/devenv-pair` vs `/devenv-delegate`.

Planning guardrail:

- If plan creation discovers scope/risk too large for one issue, route back to grooming for redivision into smaller independently shippable issues, then resume planning on one selected slice.

Supporting view with skill selection:

```text
Plan exists?
  |
  +-- no  --> /devenv-plan
  |
  +-- yes --> Is the work high-impact, novel, or strongly collaborative?
                |
                +-- yes --> /devenv-pair
                |
                +-- no  --> /devenv-delegate
```

### Scenario: delegated what should have been paired

A plan recommended pairing on its contracts phase, but the whole plan ran as a delegated commission. Nothing failed, yet the human never saw the judgment calls the run made.

```text
Delegated run finishes
  |
  +-- any phase ran delegated though the plan recommended pairing or supervision?
  +-- any consequential call without codebase precedent?
  +-- any hotspots listed?
        |
        +-- yes --> final handback offers a /devenv-chat guided tour
        |             (plan x diff, assurance mode: every stop gets your mark)
        |             --> findings go to /devenv-review fold-in or /devenv-pair
        |
        +-- no  --> no offer
```

The offer names its reason, and the delegated run leaves counts-only pointer lines in its registry section so the signal survives compaction. See the [guided tour](../copilot/skills/devenv-chat/references/guided-tour.md) for what a tour does and the [tour ledger handoff](../copilot/skills/common/references/tour-ledger-handoff.md) for how its findings are picked up.

## Plan problems during execution

When execution reveals that the plan or design is wrong, route by problem size and blast radius.

```text
Execution discovers a problem
  |
  +-- Small local problem / question
  |      |
  |      +--> Resolve locally
  |      +--> Update the plan in place
  |      +--> Continue execution
  |
  +-- Single large blocker / design question
  |      |
  |      +--> Focused design discussion
  |      +--> Update the plan
  |      +--> Continue execution
  |
  +-- Accumulated questions / architectural drift
  |      |
  |      +--> Return to grooming
  |      +--> Re-settle the design direction
  |      +--> Refresh the plan
  |      +--> Continue execution
  |
  +-- Upstream architecture artifact is wrong
         |
         +--> File an upstream-impact issue in the planning repo
         +--> Refine specs/blueprint in cascade mode (refine skill)
         +--> Then flow back down through grooming and plan refresh
```

Rule of thumb:

- One bounded blocker that should change only a limited slice of the plan: use a focused design discussion.
- Multiple entangled questions, broader design drift, or likely sweeping plan redesign: return to grooming.
- If architecture is already settled and only tasks/phases need to change: refresh the plan.

In Devenv, the usual mapping is:

- Small local issue -> stay in `/devenv-pair` or `/devenv-delegate`
- Focused design discussion -> `/devenv-design`, then `/devenv-refine-plan`
- Broader reshaping -> `/devenv-groom`, then `/devenv-refine-plan`
- Upstream architecture change -> file an upstream-impact issue, then `/devenv-refine-blueprint` (or `/devenv-refine-specifications`) in cascade mode, then grooming and plan refresh

Supporting view with skill mapping:

```text
/devenv-pair or /devenv-delegate
  |
  v
Problem discovered in the plan or design
  |
  +-- Small local problem / question
  |      -> stay in the execution skill
  |
  +-- Single large blocker / design question
  |      -> /devenv-design
  |      -> /devenv-refine-plan
  |      -> back to execution
  |
  +-- Accumulated questions / architectural drift
  |      -> /devenv-groom
  |      -> /devenv-refine-plan
  |      -> back to execution
  |
  +-- Upstream architecture artifact is wrong
         -> file an upstream-impact issue (any skill can discover)
         -> /devenv-refine-blueprint or /devenv-refine-specifications (cascade mode)
         -> /devenv-groom
         -> /devenv-refine-plan
         -> back to execution
```

### Pivot rule: bounded blocker becomes broader redesign

Sometimes a problem looks like one bounded blocker but turns out to expose a broader design fault.

```text
Focused design discussion starts
  |
  +-- stays bounded
  |      -> finish the discussion
  |      -> update the plan
  |      -> resume execution
  |
  +-- reveals broader design drift
         -> stop treating it as a one-question discussion
         -> return to grooming
         -> re-settle the broader design
         -> refresh the plan
         -> resume execution
```

Do not force a broad redesign through the narrow “single blocker” path just because that was the original entry point.

Supporting view with skill pivot:

```text
/devenv-design starts on a bounded blocker
  |
  +-- stays bounded
  |      -> /devenv-refine-plan
  |      -> resume execution
  |
  +-- reveals broader design drift
         -> /devenv-groom
         -> /devenv-refine-plan
         -> resume execution
```

## Upstream changes cascade downstream

Changes can flow back upward, but once an upstream artifact changes, downstream artifacts must be revisited. There are two distinct coupling tiers:

- **Tier 1 — specifications ↔ blueprint (symmetric).** These are two views of one system truth: specifications say *what* the system does, the blueprint says *how* it is shaped. A real decision often lands in both at once. They are co-maintained **in one session** (cascade mode): whichever refine skill is entered from drives the edits to both documents under the [cross-artifact cascade protocol](../copilot/skills/common/references/cross-artifact-cascade.md), with significant decisions recorded as ADRs.
- **Tier 2 — grooming ↔ plans (directional).** Downstream artifacts are revisited by their own skills at their own pace, driven by staleness checks — not edited from the cascade session.

```text
Specifications and/or blueprint changed (initiated change)
  -> refine in cascade mode (one session, both documents)
  -> downstream artifacts are NOT edited here;
     they pick the change up via staleness checks at their next start

Discovered change (execution/grooming/research finds upstream is wrong)
  -> file an upstream-impact issue (label: upstream-impact) in the planning repo
  -> refine skills consume the queue in cascade mode
  -> reply + close the issue from the refine session

Component design changed
  -> grooming or focused design discussion
  -> refresh plan
  -> resume execution
```

The key idea is that downstream artifacts are not independent, but the cascade does not reach into them. If the upstream design changed materially, the plan should be refreshed (its own skill, its own session) rather than quietly carried forward.

**Discoverer/executor separation.** Many skills can *discover* that an upstream artifact is wrong (grooming at its artifact gate, execution skills at closeout, research, plan refinement); none of them edit specifications or blueprints directly. They file `upstream-impact` issues in the planning repo instead. Only the refine skills — `/devenv-refine-specifications` and `/devenv-refine-blueprint`, in cascade mode — execute those changes and drain the queue. This keeps repo access, change approval, and session scope in one place.

Supporting view with common skill mapping:

```text
Specifications changed
  -> /devenv-refine-specifications (cascade mode covers blueprint edits too;
     enter /devenv-refine-blueprint instead when blueprint is the natural home)

Blueprint changed
  -> /devenv-refine-blueprint (cascade mode covers specifications edits too)

Upstream found wrong during execution/grooming/research
  -> file upstream-impact issue (any discoverer skill)
  -> /devenv-refine-specifications or /devenv-refine-blueprint
     (issue intake -> cascade mode -> reply + close issue)

Component design changed
  -> /devenv-groom or /devenv-design
  -> /devenv-refine-plan
  -> execution
```

## Workflow diagrams

Mermaid renderings of the flows described above. The ASCII diagrams elsewhere in this document remain the normative workflow-first/supporting-view forms; these diagrams are a visual companion.

### Normal delivery flow

The happy path from raw idea to merged work:

```mermaid
flowchart TD
    A[Raw idea / request] --> B[Specifications]
    B --> C[Blueprint]
    C --> D[Grooming]
    C -.->|"larger multi-component effort"| R[Roadmap artifact on epic]
    R -.-> D
    D --> E[Plan]
    E --> F{{"Execution mode"}}
    F -->|high-impact / collaborative| G[Pair programming]
    F -->|mechanical, commissioned| H[Delegation]
    G --> I[Review / merge]
    H --> I
```

### Normal document flow

How the living documents relate at rest — what feeds what, and where the homes are:

```mermaid
flowchart LR
    SPEC[Specifications<br/>what the system does] <-->|"cascade mode<br/>one session edits both"| BP[Blueprint<br/>how the system is shaped]
    BP --> GR[Grooming<br/>component-level design]
    BP -.->|"optional: larger efforts"| RM[Roadmap artifact<br/>on parent epic]
    SPEC -.-> RM
    RM -.->|"issue slices"| GR
    GR --> PLAN[Plan<br/>phases and tasks]
    ADR[(ADRs<br/>the why)] -.-> SPEC
```

Specifications and blueprints are co-maintained in cascade mode; grooming draws directly from them. A roadmap artifact is **optional** — added only when a larger effort needs delivery coordination across multiple components, usually associated with an epic; when present it is downstream of specifications/blueprint and upstream of grooming. ADRs record significant specification decisions; blueprints and roadmaps state their rationale inline.

### Backporting changes (upstream cascade)

When execution discovers the upstream design is wrong — discovered change flows up through the queue, then back down:

```mermaid
flowchart TD
    EX[Execution / grooming / research<br/>discovers upstream is wrong] --> FILE[File upstream-impact issue<br/>label: upstream-impact]
    FILE --> QUEUE[(Upstream-impact queue<br/>planning repo)]
    QUEUE --> REF["Refine session<br/>/devenv-refine-specifications or /devenv-refine-blueprint<br/>issue intake, cascade mode"]
    REF -->|reply + close| QUEUE
    REF -->|"spec decisions: ADRs record the why"| ADR[(planning repo docs/Decisions)]
    REF -.->|"downstream picks up via<br/>staleness checks, not edited here"| DOWN[Grooming / plans / roadmap artifact]
```

The discoverer/executor split: any skill can *discover* and file; only the refine skills *execute* and drain the queue. Downstream artifacts refresh themselves at their next start.

### Exceptional flows

Problem-size routing during execution, and the pivot rule:

```mermaid
flowchart TD
    P[Problem discovered during execution] --> S{{"How big is it?"}}
    S -->|"small, local"| FIX[Resolve locally<br/>update plan in place]
    FIX --> C1[Continue execution]
    S -->|"one bounded blocker"| DD[Design discussion]
    DD --> PIVOT{{"Stays bounded?"}}
    PIVOT -->|yes| U1[Update plan] --> C1
    PIVOT -->|"no — broader drift"| GR2[Grooming] --> U2[Refresh plan] --> C1
    S -->|"accumulated questions<br/>architectural drift"| GR2
    S -->|"upstream artifact is wrong"| UI[File upstream-impact issue] --> RS[Refine specs/blueprint<br/>cascade mode] --> GR2
```

Working without a plan (small, low-risk work only):

```mermaid
flowchart LR
    T[Small task, low risk] --> ADHOC[Direct execution<br/>with discipline] --> V[Review / merge]
    T -->|"anything larger"| STOP[Stop — plan first] --> CP[Create plan]
```

For a new feature in an existing component, the path depends on whether the approach is already known.

```text
Existing-component feature request
  |
  +-- Approach already chosen
  |      |
  |      +--> Create or refresh the plan
  |      +--> Execute
  |
  +-- Approach unclear
         |
         +--> Groom the work
                |
                +--> If one bounded blocker needs deep option-weighing,
                |    run a focused design discussion
                |
                +--> Settle the component design direction
                +--> Create or refresh the plan
                +--> Execute
```

In Devenv, that usually maps to grooming first, with /devenv-design used only when the real need is one focused design question.

### Session discipline scenarios

Visual companions to the [Session discipline](#session-discipline-one-session-one-concern) rules — how the three moves play out in the common situations.

**Scenario 1 — side request while a commission is open (fork).** A delegate commission pauses at a checkpoint; a question comes up that chat answers best. Fork, answer read-only in the fork, return to the commission explicitly:

```mermaid
flowchart TD
    A["Session A<br/>delegate commission<br/>(paused at checkpoint)"] -->|"question<br/>best for chat"| F{{"Fork"}}
    F --> B["Session B (fork)<br/>/devenv-chat<br/>read-only answer"]
    B -->|"side request:<br/>code edit?"| J{{"Which frame governs?"}}
    J -->|"commission's work"| RET["Return to Session A<br/>'continue' — handback window<br/>sanctions the minor fix"]
    J -->|"truly standalone"| NF["Name the frame in one line<br/>then edit under B's own rules"]
    A -->|"explicit 'continue'"| RES[Commission resumes<br/>phase 5]
```

The fork carries **context, never authority**: session B has everything useful from A except the commission — so no unauditable mutation is possible, and the "which frame governs?" branch always has a clean answer.

**Scenario 2 — fresh start when context shouldn't travel (new session + load).** The prior session's frame or history would pollute the new work:

```mermaid
flowchart LR
    OLD["Old session<br/>concern X done<br/>(or failed / wrong frame)"] -->|"new concern Y"| NS["New session<br/>empty window"]
    NS --> L["/devenv-load<br/>repo context warm-up<br/>(read-only, writes nothing)"]
    L --> W["Invoke the work skill<br/>warm, unpolluted start"]
```

**Scenario 3 — the never-case (two commissions on one plan).** The commission never forks — this is the one move the discipline forbids outright:

```mermaid
flowchart TD
    A["Session A<br/>delegate commission<br/>plan P, paused"] -->|"new work item<br/>touches plan P"| FORK{{"Fork?"}}
    FORK -->|"NO — never"| FIX["Route instead:<br/>return to A and let the<br/>commission's handback window<br/>take the work,<br/>or re-commission explicitly"]
    FORK -.->|"attempting it anyway"| X["❌ Two writers on plan P<br/>colliding ticks, lost deviations<br/>(delegate single-writer rule<br/>stops this — don't test it)"]
```

Companion rule of thumb: **read-only forks are disposable** (chat, review, load — open, use, close, no bookkeeping); only sessions holding an open commission count against your attention.

**Scenario 4 — session categories and their pollution stakes.** Why the reviewer tab stays innocent: each category of session both generates and tolerates context pollution differently. The dashed edges are the flows that must not happen.

```mermaid
flowchart LR
    subgraph LANES["Session categories"]
        direction TB
        IMPL["Implement<br/>pair · delegate<br/>pollutes itself heavily"]
        PLAN["Plan / design<br/>plan · groom · design<br/>decisions inherit framing"]
        REV["Review<br/>review · commit<br/>highest sensitivity"]
        EXPL["Explore<br/>chat · load · research · board<br/>read-only, disposable"]
        MNT["Maintain<br/>skill-maintenance · document · audit<br/>self-contained"]
    end
    IMPL -->|"plan + diff only<br/>never the transcript"| REV
    IMPL -->|"as-built state"| PLAN
    PLAN -->|"goal + ACs"| IMPL
    REV -.->|"❌ findings go back<br/>to the partner —<br/>reviewer never fixes"| IMPL
    EXPL -.->|"❌ exploration context<br/>never feeds judgment lanes"| REV
    MNT -.->|own lane| MNT
```

Reading the diagram: solid arrows are sanctioned hand-offs (artifacts travel, chat transcripts don't); dashed edges mark the two pollution traps — a reviewer that fixes its own findings becomes a second implementer, and exploration residue in a judgment lane is how bias sneaks past the two-tab discipline.

**Scenario 5 — supervised parked, pair driving.** The sanctioned concurrency pattern from [Running a supervised delegation alongside a pair session](#running-a-supervised-delegation-alongside-a-pair-session): the delegate run parks at each hand-back while the pair session works; the registry keeps both sides legible:

```mermaid
flowchart TD
    A["Session A<br/>delegate commission<br/>supervised — parks at hand-backs"] -->|"hand-back:<br/>decision needed"| U{{"You"}}
    U -->|"while A is parked"| B["Session B<br/>/devenv-pair<br/>high-impact task"]
    B -->|"findings land as<br/>plan edits / issue comments"| U
    U -->|"answer · direction ·<br/>skip-ahead"| A
    REG["session-state registry<br/>.local-artifacts/"]
    A -.->|"status + territory<br/>before touching files"| REG
    B -.->|"status + territory<br/>before touching files"| REG
```

Reading the diagram: the park is explicit — session A holds nothing but its wait; the ball lives with you between the two solid round-trips, and the dashed registry edges fire at each session's *next* file touch, not continuously.

## Upstream artifact routing

/devenv-design and research artifacts should normally flow through grooming before planning.

```text
Design discussion or research artifact
  -> Grooming (capture design delta + produce issue attack plan)
  -> Plan for one selected issue slice
  -> Execution
```

For straightforward cases, grooming can be brief and mostly copy key context from the upstream artifact.

Direct-plan exception:

- A user may intentionally create a plan with no grooming artifact (for example from thin-air context, mixed pasted text, or unclassified artifacts).
- Side-stream inputs may be provided whether or not grooming exists; they provide additional information but do not direct plan scope.
- When a grooming artifact exists, grooming is the directing source for scope, slice boundaries, and plan-coordination context.
- When plans are stored as issue artifacts, one issue may hold more than one plan artifact. In that case, each plan is selected and updated by `doc_id`, not by replacing the issue body.

## Multi-repo vs single-repo placement

```text
Is work one repo and small/medium?
  |
  +-- yes --> one issue may hold grooming + one or more plan artifacts
  |
  +-- no  --> grooming should live at epic/planning issue level
             and coordinate multiple plan issues
```

Practical artifact placement rules:

- A single issue may legitimately hold both the grooming artifact and multiple plan artifacts.
- Each plan artifact should correspond to one selected issue slice or execution track.
- Multiple plans on the same issue are safe only when selection/update uses deterministic `doc_id` targeting.
- If the work spans multiple repos or independent deliverables, prefer separate plan issues instead of overloading one issue with unrelated plans.

Supporting view with skill mapping:

```text
Existing-component feature request
  |
  +-- Approach already chosen
  |      -> /devenv-plan
  |         or /devenv-refine-plan
  |      -> /devenv-pair or /devenv-delegate
  |
  +-- Approach unclear
      -> /devenv-groom
      -> /devenv-design   (only for one bounded blocker)
      -> /devenv-plan
        or /devenv-refine-plan
      -> /devenv-pair or /devenv-delegate
```

## Artifact roles in the workflow

The core artifacts are:

- Specifications doc: functional intent
- Blueprint: system architecture
- Grooming artifact: component-level design decisions and deltas
- Plan: executable phases and tasks
- Solution proposal: focused answer to one design question; canonical as a file, optionally published elsewhere for context

Do not treat these as interchangeable. Each exists to answer a different question.

**Specifications are living documents.** A specifications doc is not a point-in-time snapshot signed off and archived — it is the system's current functional truth, expected to evolve as understanding deepens and implementation reveals gaps. When reality changes, the specifications are refined to match (current-state prose, stable IDs, superseded items deleted clean); a specifications document that no longer matches reality is a defect in the document. The other planning artifacts share this living quality — blueprints via `/devenv-refine-blueprint`, plans via the as-built principle — but specifications carry it most directly: they are kept true, not gathered once.

**Living documents carry target state only (the three-home rule).** Specifications, blueprints, and roadmaps are living documents: each describes what the system *is*, never what changed. History has two dedicated homes, and only those homes:

1. **Living documents** — target state. No change logs, no Revision History sections, no strikethrough, no tombstones. Superseded content is **deleted clean**; IDs never reflow, so gaps in numbering are expected and harmless.
2. **ADRs** (`docs/Decisions/ADR-NNN-<slug>.md` in the planning repo) — the *why* behind specification decisions. Every significant specification decision (one a future implementer would ask about) gets an Architecture Decision Record: context, decision, alternatives, consequences. ADRs are append-mostly; superseding an ADR writes a new one, it does not edit the old. ADRs exist for specifications only: blueprints and roadmaps state the rationale for their current shape inline, as current-state text, and code repos never hold ADRs.
3. **Git** — the *when*. Who changed what, when. That is what it is for. (For artifact roadmaps, the issue comment's edit history plays this role.)

Grooming documents and plans are not in this tier — grooming keeps its own revision-history convention, and plans are current-state execution artifacts with their own rules. Neither produces ADRs: a plan records its decisions and pivots in itself.

**Roadmaps are optional coordination documents, hosted as issue artifacts.** A roadmap is added only when a larger effort needs delivery coordination across multiple components — usually associated with an epic — and lives as a doc_id-addressed artifact comment on that parent epic in the planning repo (same pattern as plan artifacts); no long-lived local copy is kept and nothing is committed. When one exists it is a **change-bound artifact**: maintained while the change is in flight (structural edits via `/devenv-refine-roadmap`, status sync via `/devenv-update-roadmap`), and done when the change ships and the parent epic closes — unlike specifications, which are perpetual living documents. The roadmap is downstream of the specifications and blueprint, and upstream of grooming: it receives changes arriving from upstream (spec/blueprint refinement) or pushed back from downstream (execution discoveries), but it is never itself an entry point for changes — changes enter through the refine skills and the upstream-impact queue.

Ephemeral markdown (bug descriptions to paste into an issue, feature requests for a backing library, scratch summaries that exist only for immediate use) is **not** a workflow artifact. Write it to `.local-artifacts/tmpN.md` in the active repo (incrementing `N`, next free number; never assume an existing tmp file's contents). A session that works on one ticket next to others in the same repo names it `tmp-<ticket number>-N.md`, so the files stay apart. `.local-artifacts/` is the gitignored standard folder for all local, never-committed markdown — ephemeral scratch, session memory, and working copies of issue-published artifacts. These files are expected to be deleted quickly and carry no artifact metadata.

## How to use this guide with the tooling

This guide is the methodology. The skills catalog is the tooling map.

- Use [Skills Catalog](./Skills.md) when you need to choose one skill quickly.
- Use this guide when you want to understand how the work should flow even outside of Copilot-assisted execution.
- Use `/devenv-help` when you want help mapping a real situation onto the workflow — or any question about the devenv's tooling, docs, or conventions.

The ASCII diagrams in this document come in two forms:

- workflow-first diagrams: the methodology with no tool assumption
- supporting diagrams: how Devenv/Copilot skills can support that same workflow in practice

Keep the distinction intact. If the tooling changes, the workflow should still make sense.
