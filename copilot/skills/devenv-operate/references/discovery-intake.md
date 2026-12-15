# Discovery intake — memory, operating facts, and the toolbox

The operate skill holds principles, never org or tool facts. The tools,
manifests, memory location, and the way this org deploys, targets, checks
and diagnoses all resolve at runtime. The intake starts at the memory
repo, which leads to everything else.

## The [ops] config anchor

`devenv.config` carries the `[ops]` section (read via `config-read`,
fork-customization surface):

```ini
[ops]
memory_repo=<owner/repo>    # the agent repo: the database (agent/ root)
tool_repos=<owner/repo>[,<owner/repo>...]
```

The skill never hardcodes either value. `config-read ops memory_repo`
and `config-read ops tool_repos` resolve them. An association in
`tool_repos` is deliberate — adding a tool there is a reviewed act.

## The dedicated tool repo

The skill has its **own** tool repo among the associated `tool_repos`
— its bespoke-tools home. Tooling the skill needs that no one else
ships (a wrapper the diagnosis playbook wants, a scanner the
exploration lane wants) gets built there through the normal
commissioning lanes (`[tooling-gaps]` → research handoff or plan →
implementation), never as improvised scripts scattered across sessions.
The repo is discoverable by convention: the hub repo in `tool_repos`
whose manifest purpose matches the operate domain — its manifest
declares what it ships, like every tool repo. When a session proposes
a new tool, it proposes it *for that repo*; when it files a tooling-gap
issue, the issue's natural home is a build against that repo.
Graduation is the reverse direction: a tool that grows heavy enough to
warrant its own repo becomes a new spoke in `tool_repos` (a reviewed
association change).

## Operating facts the memory repo provides

The memory repo is the hub, and its presence is invariant: if the clone
is missing, stop (🛑) and ask the user to clone it. Its
`Agent-Instructions.md` says where each fact below is recorded and its
`INDEX.md` links the entries. An entry states the fact briefly and points
to the owning repo's recipe or reference doc; follow the pointer before
acting.

| Fact | What it must answer | While it is missing |
|---|---|---|
| **Targets and classes** | how a target is named; which reviewed declarations give its class, kube context and API server | every target is undeclared: discovery only, no cluster call, no mutation |
| **Server check** | the command that proves a context reaches the declared server, what counts as passing, and what it does not check | no `kube-*` or `kubectl` call |
| **Deploy path** | how desired state is changed, previewed, applied and rolled back; where the outcome is read; what else (config, infrastructure) is delivered separately | no lower or upper mutation |
| **Manual-action gates** | how the deploy path declares them, where their instructions are, how one is acknowledged | a refused deploy goes to the user; nothing is acknowledged |
| **Diagnosis order** | where the deploy system reports status, where its logs are, then the workload and observability surfaces | diagnose from the `kube-*` inventory and report the gap |
| **Drift** | how out-of-band changes show, whether anything reverts them, how they are resolved or adopted | assume nothing reverts them; report, and do not correct without approval |
| **Toolbox** | which tool serves which job, including any orientation accelerator and sanctioned substitutes | the manual protocol below |

A missing, stale or contradicted fact fails closed: verify it against the
owning repo's docs, or treat it as missing. Surface the gap and propose
the entry (the memory write rules apply). Never fill a gap from general
knowledge of some tool, or from what another org does.

## Reading the toolbox

1. `config-read ops memory_repo` / `config-read ops tool_repos`
2. Read the memory repo's `INDEX.md` and `Agent-Instructions.md`, then
   the operating-fact entries they lead to
3. For each repo in `tool_repos`: read `repos/<repo>/.devenv/manifest.yaml`
   (name, purpose, doc, executables with tiers)
4. The caution vocabulary is available without any repo: the builtin and
   curated descriptor files + `command-tier` are workspace-native

If the toolbox fact names an orientation accelerator that emits this map,
run it in place of step 3 once its tier resolves. If it is absent, the
manual steps produce the same knowledge; do not stop.

## What the intake feeds

- **Session orientation**: what tools exist, what they do, what caution
  each carries, and how this org operates.
- **Memory reconciliation**: memory's accumulated tool knowledge
  (behaviors, quirks, gaps) is cross-checked against the scan; a
  disagreement is the contradiction trigger — refresh memory from
  the scan, flag the drift, never silently trust either side.
- **Gap handling**: a tool on PATH resolving unknown through the tier
  oracle is a census-gap signal (see
  [caution-vocabulary.md](./caution-vocabulary.md)).

## The memory home

The memory repo (the `[ops] memory_repo` target) is the agent's own
**dedicated repo** — an `agent.*`-class repository, per org, carrying
the database under `agent/`. The memory repo holds no environment
configuration and no tool reads it to decide what to do: class, context
and server come from the declarations themselves (below). See
[memory.md](./memory.md) for the taxonomy and the write rules.

## Deployment declarations (env classes)

The targets fact says where the declarations live and how they are laid
out. The declarations are the authoritative class source — never
eyeballed, never assumed from cluster-name heuristics, never taken from a
memory note. A target they do not declare is unknown: nothing mutates
until it is declared (see [env-classes.md](./env-classes.md)).

## The target and the guard (intake outputs)

- **Target.** The app and environment (or cluster, for platform work) as
  the targets fact names them. The session coordination file records the
  target and the declarations it resolved from, and every targeting call
  passes it explicitly (see
  [env-classes.md](./env-classes.md#the-target-app-environment-context)).
  Several candidates and no stated target: ask which one, never pick.
- **Guard state.** The 🧠 bootup states whether the command guard is
  installed (the rule and its file checks live in
  [env-classes.md](./env-classes.md#preconditions)), asks the user to
  confirm the session started after the install before the first
  lower/upper mutation, and tells the user to run `devenv-guard-doctor` for the
  full check. The guard is on by default, so "not installed" means setup
  has not run or a gate failed: the bootup says `guard: off` and names
  `setup claude-guard` / `setup copilot-guard` as the user's repair.
