# Live-environment routing protocol

Shared boundary between `/devenv-operate` and the planning/execution skills (`/devenv-plan`, `/devenv-pair`, `/devenv-delegate`). Live environments have a dedicated skill with a rulebook the others do not carry — the class-aware mutation matrix, the escalation ladder, the caution-vocabulary tier oracle, and the ops memory. Work that touches them goes where that rulebook lives. The routing is a recommendation; the user's word is final in either direction.

## Routing factors

Route (or recommend routing) work to `/devenv-operate` when any of these holds:

- **(a) Infrastructure or live environments.** The actions touch infrastructure or live environment state — applying infrastructure changes, deploying, mutating cluster resources, reading secrets, diagnosing a running system.
- **(b) DevOps knowledge, tools, or memory.** The actions need devops knowledge, the ops toolbox, or what operate's memory already knows about the environments.
- **(c) Worth remembering.** The actions should be remembered by operate — they belong in its worklog, events, or environment facts so a later session starts warm.

The factors are signals, not a formula: one strong signal is enough to raise the question; none of them overrides the user. Editing infrastructure *source* (terraform files, manifests) with no live action is ordinary code work for any execution skill — the factors fire when the work reaches the environment, needs ops knowledge, or should be remembered.

## Two invocation modes

| Mode | Who invokes | What operate may do |
|---|---|---|
| **Consult** (read-only) | `/devenv-plan` asks the user to run it (like a research or design session) while a plan is being shaped | Diagnosis lane and read-only recommendations only — the matrix's read-only row, no mutation, no gated runs, no exploration sweep. Findings land in a file under `.local-artifacts/` and return to the plan via `/devenv-refine-plan` |
| **Executing** (write-enabled) | The user, handing off a plan or phase from `/devenv-plan`, `/devenv-pair`, or `/devenv-delegate` | Everything operate's rulebook allows — mutation under the matrix, the execution-plan lane, memory writes — following the plan per the [plan lane](../../devenv-operate/references/run-ledger.md#following-a-plan) |

Consult is advisory: it never changes environment state and never ticks plan tasks. Execution is the only write-enabled mode, and it runs under operate's full gates regardless of how the plan words its steps.

## Per-skill obligations

- **`/devenv-plan`** — stays environment-aware while planning: when the work touches live environments or infrastructure problems, offer a consult handoff (see the plan's live-environment consult encoding) and name `/devenv-operate` in the implementer recommendation for phases that meet the factors.
- **`/devenv-pair` and `/devenv-delegate`** — default to deferring: a task or phase that touches live environment state is not executed in-session. Surface it (at suitability analysis for delegate, at the task for pair), recommend operate, and hand off when the user agrees. Infrastructure source edits with no live action stay in-session.
- **`/devenv-operate`** — runs a handed-off plan under its own rulebook; the plan never relaxes it.

## Handoff shape

A handoff follows the [Skill Handoff Protocol](./skill-handoff-protocol.md): facts and artifact references, never conclusions or consent. The new-session block carries:

- **Plan:** path or issue reference, and the phase(s) or task ids handed over
- **Objective:** the user's words for what the handed-over work must achieve
- **Target environment:** the name as the plan states it — operate resolves the class from the infra repo's cluster declaration and never trusts a class the plan asserts
- **Mode:** consult or executing
- **Return route:** consult → findings file back through `/devenv-refine-plan`; executing → operate ticks its phase tasks in the plan and hands back, and the originating skill resumes at the next phase
- **Owed obligations:** what the originating skill's protocol still requires, or "none"

The receiving skill runs its own intake and gates in full.
