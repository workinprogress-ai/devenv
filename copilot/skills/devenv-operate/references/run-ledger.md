# Run ledger — the execution-plan lane's action log

The run ledger is the execution-plan lane's durable state: the framed
plan, the approved dangerous actions, and the append-only action→result
log. It follows the hunt-ledger rules (deterministic name, appended
throughout, reacquirable after a crash) with one addition: its state
block is machine-read by the `tier-gate` CLI, so the grammar below is
enforced by a parser, not just convention.

**Run-scoped, never memory.** The ledger guides one operational run.
It is not a memory subject, never lands in the memory repo, and never
becomes an INDEX entry; durable findings flow into the memory homes per
the existing taxonomy at closeout. It is not itself a `/devenv-plan` artifact
and is never published to issues; when the run follows a plan, the plan
stays a separate file and the ledger only points at it (see
[Following a plan](#following-a-plan)).

## Home and name

- **Location:** the run's anchor repo — the repo whose state the run
  operates on (the infra repo for an infra run, the gitops repo for a
  deploy run) — under its `.local-artifacts/`. When no single anchor
  repo is identifiable, the workspace root's `.local-artifacts/` is the
  fallback. The anchor is stated in the ledger header.
- **Name:** `run-ledger-<area>.md` — `<area>` is a stable slug for the
  environment or subsystem (the hunt-ledger convention).

## Format

The file title and each run's header:

```markdown
# Run ledger — <area>

## Run <run-id> — <created ISO-8601>
<!-- run-ledger:v1 -->
status: <free-form status line — kept current in place>
env-class: local | lower | upper | (empty = unset)
approved: <key1> | <key2> | ...
<!-- /run-ledger -->

## Framing

<objective, target environment (class from the infra declaration), issue ref if any>

## Plan

<the current step plan — reordered/edited freely as the run learns;
concrete commands where known>

## Log

- <ISO ts> | <step> | <action> | <result> | <evidence pointer>
- ...
```

- **The state block** (`<!-- run-ledger:v1 -->` … `<!-- /run-ledger -->`)
  is maintained in place: `status` and `approved` are updated as the run
  progresses (the session-coordination pattern — the one legal in-place
  edit). Everything else in the file is append-only: log rows are never
  rewritten, reordered, or deleted.
- **Approved keys** are the tier-gate action keys of the approved gated
  actions — command plus args joined by single spaces, ` | `-separated
  in the field. The key is one canonical form: the string `tier-gate
  check` prints is byte-identical to the string recorded here and to
  the string `tier-gate delta` matches against (the approval round
  trip — copy the printed key into the field, never re-type it).
  Args containing `|` or tab characters are rejected at the gate
  (the key grammar has no escaping). Approvals are per-action:
  removals never revoke them; changed args on a gated command produce
  a different key and re-gate.
- **Multi-run append:** a new run in the same area appends its header +
  state block below the previous run's content. The active run is the
  last run header; `tier-gate state` reads it.
- **Malformed input is an honest failure** — the parser errors, never
  guesses.

## Protocol

- **Create at framing** — before any action executes, so the ledger
  exists before there is anything to lose.
- **Gate before execution:** `tier-gate check` over the plan's concrete
  actions; the gated set (destructive / restricted / prohibited) is the
  approval-presentation input. Approval records by appending the
  approved keys to the state block's `approved` field.
- **One row per executed action** — appended as the result lands, never
  batched to the end: the log is the compaction-survivable record, and
  its value is being current.
- **Re-gate on mutation:** `tier-gate delta --ledger <path>` plus the
  proposed actions prints exactly the newly gated actions; re-request
  approval for those before executing them.
- **Reacquire after crash/compaction:** re-read the skill, then
  `tier-gate state --ledger <path>` — status, env class, approved set.
  The session never re-derives run state from thread memory.
- **Licensed `--yes` invocations record their approval quote:** when a
  guarded mutating wrapper runs with `--yes` (the licensed-agent
  channel), the ledger's row for that action records the user's
  approval quote — the conversation line that approved it — alongside
  the wrapper's confirmation line. Ask-then-invoke only: the quote
  precedes the invocation in the transcript; a `--yes` that failed
  first and was re-run after asking is NOT a sanctioned sequence.
- **Retire at run close** via the anchor repo's normal artifact
  cleanup; a ledger for a finished run is stale by definition.

## Following a plan

A run may execute a `/devenv-plan` plan — the whole plan or the phases handed to operate (see the [live-environment routing protocol](../../common/references/live-env-routing.md)). The plan is the spec and the task record; operate runs it under its own rulebook.

- **Two records, two jobs.** The plan owns task state: checkboxes, acceptance criteria, phase progress — the same ledger pair and delegate keep. The run ledger owns what operate adds: the approved gated set and the action→result log. Neither duplicates the other; the ledger's Framing section carries the plan path (or issue reference) and the phases in scope.
- **Intake before framing.** Read the plan and the phases handed over; read the memory INDEX and the environment subjects they touch; resolve each target environment's class from the infra declaration — a class the plan asserts is a claim, not a fact — and run a passing `env-scan <env> --infra <path>` (exit 0 and no `STRICTER` class warning) for each target before the first `kube-*` call (see [env-classes](./env-classes.md#the-target-app-environment-context)). A phase that is not devops-shaped, or whose objective no longer matches reality, is surfaced to the user rather than run.
- **Plan steps are intent, not approval.** Concrete commands in the plan are drafted actions: they go through `command-tier` and `tier-gate check` like any other, and the gated set is presented for approval before execution. The user having approved the plan does not approve its dangerous actions.
- **The matrix still governs execution form.** A plan that says "apply to production" does not override the ladder; class × risk decides direct, approve, or ladder.
- **Per phase:** frame the phase in the ledger (a new run header per phase, or one run across contiguous phases — say which), gate, execute, log each action as it lands, then tick the phase's tasks in the plan as they are verified. Ticking tasks and adding progress notes is the whole of operate's plan edit; scope changes and re-sequencing go through `/devenv-refine-plan` with the user's agreement.
- **Deviation is a stop.** A step that cannot run as written, or work the plan did not anticipate that touches the environment, is surfaced and agreed — never silently improvised. Benign reordering within the run is free; new dangerous actions re-gate per the protocol above.
- **Handback at each phase boundary** states what changed in the environment, what was logged, which tasks were ticked, and what memory was written. When the plan was handed over by another skill, the originating skill resumes at the next phase.
- **Closeout** flows durable findings into the memory homes per the taxonomy; the ledger stays run-scoped and is retired as above. The plan is not retired by operate.
