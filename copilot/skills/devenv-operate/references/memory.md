# Memory — the knowledge base and its two homes

Memory is the skill's knowledge base: what it knows about the org's
environments, tools, topology, and pipelines, plus the record of what
it *does*. Two homes, split by class — plus the session ledger. All
locations resolve at runtime; nothing here names the org's repos.

## The rule: memory exists to be used

Every session **reads the INDEX before working** — the kickoff's
Observe step opens it (the team home's INDEX.md, and the local home's
when working local-class) — **and Agent-Instructions.md right after
it**: the org's operating contract (taxonomy, entry formats,
directives), deferred to on every structure question (see the
dedicated section below). The database's whole value is a cold session
starting warm: environment facts, tool quirks, worklog history — what
prior sessions already paid for. A session that skips the INDEX
re-learns from zero; that is the failure mode this structure exists to
prevent. Diagnosis consults the environment's subject file for known
quirks before forming a hypothesis; mutation consults the worklog for
how prior changes actually went. Write with the reader in mind: the
future self is the audience.

## The split (which memory goes where)

| Content | Class | Home |
|---|---|---|
| Deployed-environment work history (staging/production) | lower / upper | the **team home** — the agent repo's `agent/` (resolved from `[ops] memory_repo`) |
| Cross-environment durable knowledge (topology, tools, pipelines, events, tooling gaps) | all | the **team home** (agent-owned, human-reviewed) |
| Local-environment work memory | local | the **local home** — `<DEVENV_ROOT>/.local-memory/skills/devenv-operate/envs/<app>/local/` (never pushed; gitignored) |

The split's point: local-class learnings (scratch clusters, dev
experiments, throwaway state) never pollute team memory, while
deployed-class work history — exactly what the team asks about ("what's
been done to staging lately") — lands where the team sees it. **The
team home is the agent's own dedicated repo** (an `agent.*`-class repo,
materialized per org from `template.agent`, resolved from `[ops]`
memory_repo — one pointer resolves the database and the event stream;
never named in this file). It is memory only: it holds no environment
configuration, and no tool reads it — an environment's class, context and
server are declared in the repos that own them. The user commits it through
the PR lane; the local home is the skill's private scratchpad by
design.

The **local home's structure is workspace DNA** (documented in the
devenv's Bootstrap-Customization): `.local-memory/skills/<skill-name>/`
— skill-namespaced so future skills slot in without collision.
Operate's local memory lives at
`.local-memory/skills/devenv-operate/envs/<app>/local/`.

## Keying memory by app and environment (advice)

Memory that describes a deployment is easiest to find again when it is
keyed by the **app** and the **environment** it is about: the same
environment name under two apps is two different deployments, and a
cold session starts from "which app, which environment". Practical
shape: tag worklog and event rows with the environment (as the formats
already do), name per-environment subjects by app and environment, and
keep anything that holds for every app in the cross-environment
subjects. This is advice, not a requirement — the org's
Agent-Instructions.md owns the structure, and the skill follows it when
it says otherwise. The same advice applies to the local home's
`envs/<app>/local/` directory.

## The org's operating contract (Agent-Instructions.md)

The memory repo carries **Agent-Instructions.md** at its root — the
org's customization surface: the taxonomy it wants, entry formats,
and standing directives. **Every session reads it on start, right
after the INDEX, and defers to it on every structure question.**
Customization flows repo-ward: the org edits that file (a repo it
owns, fork-stable); the skill never forks for org variation. The
skill carries the invariants (two homes, append-only streams, the
oracle law, the closeout gate); the repo carries the structure.
When the file and the skill disagree, the invariants win and the
conflict is surfaced to the user — structure defers, safety never.

## The taxonomy (the database)

```
<agent repo>/                         ← [ops] memory_repo resolves here
  Agent-Instructions.md               ← the org's operating contract
                                      (read on start; defer on structure)
  agent/                              ← the root of ALL agent memory
    INDEX.md                          the entry point — one line per
                                      subject: staleness flag, link
    worklog.md                        GENERAL, sequential, append-only
                                      (timestamp, environment|shared,
                                      action, class, outcome, evidence)
    events/<yyyy-mm>.md               the event stream — append-only
                                      (timestamp, environment|shared,
                                      kind, source, summary, evidence)
    environments/<app>/<env>.md       per-env facts, quirks, deep history
    decisions.md + decisions/         the durable why-log — index
                                      rows always (id, date, ruling,
                                      rationale, status);
                                      decisions/<id>.md when depth,
                                      chains, or upstream references
                                      warrant — the row defers;
                                      superseded is marked, never deleted
    recipes/                          discovered how-to — one file per
                                      recipe, flat; INDEX.md mirrors the
                                      root shape; symptom lines inside
                                      recipes make failures grep-findable
    reference/                        distilled research — one file per
                                      entry, flat; INDEX.md; source +
                                      retrieved + trust (verified-here |
                                      unverified); never verbatim excerpts,
                                      never secrets
    topology.md / tools/ /            the cross-environment subjects
      pipelines.md / tooling-gaps.md
    issues.md                         the issue-status ledger — one row
                                      per issue operate filed or adopted
                                      (see the issue lane)

<local home>/.local-memory/skills/devenv-operate/
  envs/<app>/local/                   the local env's worklog + learnings
  INDEX.md                            the local mirror's entry point
```

- **Worklogs are general and sequential**, NOT confined to environments:
  shared-infrastructure and cross-cutting work appends to the same
  chronological log, tagged `shared`. Never rewrite entries; new
  outcomes append. The per-environment deep view lives in
  `environments/<app>/<env>.md`.
- **Events carry an environment field with a `shared` category** for
  non-environment events (org-level deploys, shared-infra incidents).
  Kind: deploy / incident / drift / mutation /
  discovery. The stream is the diagnosis accelerator ("what changed
  before it broke") and the update session's drift input.
- **INDEX.md is the future-self accelerator**: the only file a cold
  session must read. One line per subject with staleness flag + link.
  Keep it current when touching a subject; a cold session that reads a
  stale INDEX re-verifies before trusting.
- **Subject organization is the reviewed structure**: new subjects are
  proposed through the improvements flow (below), never silently
  invented — the taxonomy stays logical because changes get reviewed.

## The write rules

- Working-tree file writes are free in both homes, but the latitude is
  mode-bounded: daily activity holds a degree of freedom (append what the
  session learned, update staleness flags); **exploration mode** is the
  wider lane (the user-gated free sweep per the exploration ruling); the
  persist gate (the pr-changes closeout) is what carries either home's
  writes into review. Writes are never a license to rewrite history: the
  taxonomy and INDEX are append-and-flag, not silently restructured.
- **Commits land through the PR lane** via the agent repo's own tool,
  `local-repo-persist-changes` — the closeout asks one final interview
  question ("save the session data to the repo?"); an affirmative
  answer runs it and returns the clickable PR link. The tool's rules:
  it ships in the agent repo (inherited from `template.agent`, under
  `tools/`), it is **path-invoked only** (never on PATH — it is
  repo-local tooling, and same-named tools across agent repos must
  never collide on the shared pickup surface — `tools/`, a directory
  the devenv rc never probes (not `.devenv/bin`, not `scripts/`, which
  the rc's legacy-layout probe would pick up), it works **only on the
  repo it lives in** (self-locating; no cross-repo runs, `--repo`
  refused), and it is self-contained (no devenv dependencies — it
  runs wherever the repo runs, pipelines included). It is
  self-executable — invoke from the agent repo's root as
  `./tools/local-repo-persist-changes.mjs` (the `node tools/...`
  form is equivalent). Its shape is an **engine/rules split**: the
  engine is generic closeout mechanics (branch, commit, push, PR,
  link — identical across repos); the per-repo grammar (branch
  prefix, commit-title classification, PR body, base branch) lives
  in `tools/persist-rules.mjs` next to it — each repo's own
  convention, edited freely; the engine requires the rules file
  (absent rules = no convention = the tool refuses with exit 2).
  Its header comment carries the human-local
  caution descriptor; the manifest is the machine channel — keep them
  in agreement.
  Never a direct unseen commit; never un-gated.
- **Fresh master before knowledge changes**: the session runs the
  agent repo's `./tools/sync-master.mjs` before editing memory
  subjects (fetch → on master → ff-only up-to-date; safe-by-refusal —
  never rebase, never force, never discard; diverged or ahead-unpushed
  masters are refused for the human to resolve). The persist engine
  enforces the same preflight at closeout — it refuses to cut its
  branch from an off-master or stale master and returns the session
  to master when the save is done. Knowledge edits pile up on a
  known-good base, and the closeout branch never diffs against a
  ghost.
- During **exploration** the latitude is wider still: the exploration
  ruling — database writes un-gated, extensive powers, the user
  reviews at commit (see [exploration-lane.md](./exploration-lane.md)).
- Durable facts that outlive environments get *offered* into canonical
  docs — destination resolved at runtime from the org's own
  configuration, never named here — offered, never unilaterally edited.
- The **session coordination file** (the workspace's session-record
  convention, under the repo's `.local-artifacts/`) carries the live
  session state: the intake's toolbox map, the diagnosis evidence
  chain, the exploration **coverage ledger**, and any active bypass
  records. It survives context compaction; the transcript does not.
  Memory holds durable knowledge; the session file holds this
  session's working state.

## The improvements flow

Exploring an *existing* database compares documented facts against how
live work actually went (worklogs + current scan). Mismatches become
improvement **proposals** in the findings: memory corrections, runbook
gaps, taxonomy restructuring (new subjects, reorganizations).
Proposals are surfaced for user approval; the session executes on
approval. **Never self-applied** — the database's structure changes
through the same review gate as everything else. The skill's own
rules (SKILL.md, references) go through the skill-maintenance lane:
one-writer doctrine, merged by PR.

## The contradiction trigger

When the discovery scan and memory disagree — a tool's behavior
changed, a manifest shifted, an environment drifted — that is the
trigger: refresh memory from the scan, surface the drift in chat, and
never silently trust either side. Memory is accumulated judgment; the
scan is current state; the skill reconciles. Drift is also the
standing signal that suggests an exploration update session; the user
invokes it.

## Tooling awareness (the durable thread)

The skill notices what it lacks and follows through: during
exploration, tooling needs land in `tooling-gaps.md` and the coverage
ledger (investigation via research handoffs; larger needs commissioned
out for the user to route). During normal activity, the census-gap
stop (an unknown command) extends with the issue lane — on explicit
user authorization, `issue-create` files the tooling gap as tracked
backlog a future session picks up. Never silent, never un-gated.
Every issue operate files — tooling gap or finding — and every issue it
adopts is recorded in `issues.md` and linked from the subject it came
from, so a later session knows its status; see the
[issue lane](./issue-lane.md).

## Self-evolution boundary (the meta lane)

The skill proposes its own improvements through the normal skill
maintenance lane (`/devenv-skill-maintenance`, improvement reports,
issues) — it never rewrites its own SKILL.md mid-session, never
self-applies rule changes.
