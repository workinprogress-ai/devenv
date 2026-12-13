# Exploration lane — building the ops knowledge base

The intake's other half: the intake *reads* what is known; exploration
*writes* it. A mode within this skill, invoked when the knowledge base
needs building or updating — the bootstrap flow ("I know nothing about
this org") and the update session ("what changed since last time").

**Triggers:** "explore the environments", "build the ops knowledge
base", "update the ops knowledge", "explore this environment", "what's
changed in the environments", or a target no declaration covers
yet, whose discovery would benefit from full context. Exploration is
also how missing [operating facts](./discovery-intake.md#operating-facts-the-memory-repo-provides)
get found and recorded.

## The contract

- **Timeboxed, like research and hunt**: a declared budget (the user
  sets it or accepts a default — 30–60 minutes), checkpointed in the
  session ledger as it is consumed, hand-back at expiry with the
  coverage ledger. Expiry is a hand-back with state, never a cliff.
- **Read-only free run**: everything non-mutating is fair game without
  per-call approval — the `kube-*` read family, the raw `kubectl`
  read grammar, `terraform-plan`, repo archaeology (`git log/show`,
  pipeline status and history), file reads across every cloned repo,
  the toolbox's read-only orientation and check tools (every targeting
  call names its target, see
  [env-classes](./env-classes.md#the-target-app-environment-context)), web lookups for upstream documentation. The mutation matrix's read-only row: direct, in bulk.
- **Write latitude (the exploration ruling)**: database writes are
  un-gated during exploration — memory writes, INDEX updates,
  worklog appends. The user
  reviews at the persist gate: the closeout asks the one final
  question and the `local-repo-persist-changes` engine turns the
  writes into a reviewable PR — the human reviews memory the same
  way they review code. Extensive powers, deliberately: building the
  database is the mode's job. **Mutations of live environments stay
  matrix-governed** — the latitude covers knowledge, never state.
- **Interview cadence**: the user is the oracle for org facts no repo
  carries (why staging exists, who owns what, which quirks are load-
  bearing). Batch questions at natural checkpoints — the end of a
  repo sweep, the end of a cluster inventory — never an interrogation
  per unknown. Park un-asked questions in the coverage ledger's open
  questions; answer them at the next checkpoint.
- **Research handoffs**: a question that needs deep investigation
  (a service's history, a pipeline's failure pattern, a dependency's
  behavior) hands off to `/devenv-research` — exploration stays in
  mode, research runs and returns its findings, the findings land in
  the database. Larger needs (a whole tool missing, a structural gap)
  are *commissioned* out: surfaced for the user to route to
  `/devenv-plan`.

## The database being built

The taxonomy is fixed (see [memory.md](./memory.md)); exploration
writes into it:

- **`INDEX.md`** — the entry point a cold session reads first. One
  line per subject: staleness flag, link, one-phrase summary.
  Exploration keeps it current as subjects are touched; the durable
  breadcrumb layer (this session's trail lives in the session ledger).
- **`environments/<app>/<env>.md`** — per-environment facts: class, backend,
  services, quirks, the interview answers. Plus the worklog (append-
  only entries) when the session *does* things, not just learns them.
- **`topology.md` / `tools/<tool>.md` / `pipelines.md`** — the cross-
  environment picture: what runs where and depends on what; per-tool
  behaviors and quirks; the CI/CD surface (workflows, triggers,
  deploy paths).
- **`tooling-gaps.md`** — the tooling-awareness thread below.

Every write thinks about the future self: file names that say what
they contain, headings that scan, staleness flags that say when
knowledge was last verified. The database's whole point is making the
*next* session fast.

## The coverage ledger

The mode's progress record and its hand-back artifact — where the
session ledger carries it (see [memory.md](./memory.md) for the
landing place):

| Area | Status | Confidence | Notes |
|------|--------|-----------|-------|
| repos swept / which | explored / partial / unexplored | high / medium / low | what was found |
| clusters inventoried / which | … | … | … |
| infrastructure code | … | … | … |
| pipelines | … | … | … |
| interviews held | … | … | open questions parked |

Unexplored areas at budget expiry are not failures — they are the
next session's map. The hand-back reports the ledger verbatim.

## Tooling awareness

Exploration notices what it lacks, and the follow-through is part of
the mode:

- **During exploration**: tooling needs land in `tooling-gaps.md`
  (the living record) and the coverage ledger's gap section.
  Investigation happens via research handoffs (in-lane); larger needs
  are commissioned out for the user to route.
- **During normal activity**: the census-gap stop (an unknown command)
  extends with the issue lane — on explicit user authorization,
  `issue-create` files the tooling gap as a tracked issue: it becomes
  backlog a future session picks up. Never silent, never un-gated; the
  filing follows the [issue lane](./issue-lane.md).
- The improvement loop: exploring an *existing* database compares
  documented facts against how live work actually went (worklogs +
  current state) — mismatches become improvement proposals in the
  findings: memory corrections, runbook gaps, taxonomy restructuring
  (new subjects). **Proposed, never self-applied** — the user approves
  and the session executes. The database's structure changes through
  the same review gate as everything else.

## Re-invocation

The mode is designed for re-runs: the existing INDEX.md is
the starting state, the coverage ledger starts from staleness flags
(low-confidence subjects first), and the run is shorter — drift
detection, not bootstrap. The contradiction trigger (scan
disagrees with memory) is the standing *signal* that suggests a
re-run; the user invokes it.

## Distinction: exploration vs. the update lane

Exploration is **undirected** — the agent sweeps what exists and
builds the database. The **update lane** is **directed**: the user
instructs a specific change to the agent's managed protocols or
memory ("switch from tool X to tool Y", "clear worklogs before Jan 1 —
do not touch events", "get current on tool X's new call patterns",
"review this article for protocol updates"). It asks questions and
does limited exploration *around the instruction* — never a free-run.
Scope discipline: change what was instructed, nothing more; proposals
that exceed the instruction surface as proposals. Informational
questions under normal conditions ("component X received an update —
evaluate it") are answered in-lane and may *lead* to either session
type — the answer routes; it does not silently become one.
