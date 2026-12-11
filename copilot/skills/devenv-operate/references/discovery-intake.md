# Discovery intake — ops-orient and the manual floor

The operate skill never holds tool facts. Every tool, manifest, and
memory location resolves at runtime. The intake has one accelerator
and one floor.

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

## The accelerator: ops-orient

`ops-orient` reads `[ops]` + every associated repo's `.devenv/manifest.yaml`
and emits the toolbox map: JSON + human summary table. The map annotates
the full caution answer per entry — tier, provenance/layer (org | builtin |
curated | repo name), license, route, egress — plus purpose, doc pointer,
and association state.

If `ops-orient` is absent (not built, not on PATH), fall back to the
manual protocol — do not stop.

## The floor: manual protocol

1. `config-read ops memory_repo` / `config-read ops tool_repos`
2. For each repo in `tool_repos`: read `repos/<repo>/.devenv/manifest.yaml`
   (name, purpose, doc, executables with tiers)
3. The caution vocabulary is available without any repo: the builtin and
   curated descriptor files + `command-tier` are workspace-native

The floor produces the same knowledge the accelerator emits — slower,
never stale.

## What the intake feeds

- **Session orientation**: what tools exist, what they do, what caution
  each carries — the map is the toolbox state.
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
the database (`agent/` — INDEX, environments, worklogs, events,
tools, topology, pipelines, tooling-gaps). The intake resolves the
memory repo once and reads its INDEX. The memory repo holds no
environment configuration and no tool reads it: class and context come
from the app's infra repo (below). See [memory.md](./memory.md) for the
taxonomy and the write rules.

## Infra declarations (env classes)

Environment classes resolve from the app's infra repo — `envs/<env>/instance.yaml`
names the cluster and `clusters/<name>.yaml` declares its class, kube
context and API server — the authoritative class source, never eyeballed,
never assumed from cluster-name heuristics, never read from the memory
repo. A deployment with no declaration is unknown: nothing mutates until
the declaration is added to the infra repo (see
[env-classes.md](./env-classes.md)).

## The target and the guard (intake outputs)

- **App and environment.** `ops-orient` lists the apps the cloned repos
  declare (each infra repo's `app.yaml`); on the manual floor, read each
  cloned infra repo's `app.yaml` yourself. The session coordination file
  records the app, the environment, and the infra repo path, and every
  app-targeting call passes `--infra <path>` (see
  [env-classes.md](./env-classes.md#the-target-app-environment-context)).
  Several apps and no stated target: ask which one, never pick.
- **Guard state.** The 🧠 bootup states whether the command guard is
  installed (the rule and its file checks live in
  [env-classes.md](./env-classes.md#preconditions)), asks the user to
  confirm the session started after the install before the first
  lower/upper mutation, and tells the user to run `guard-doctor` for the
  full check.
