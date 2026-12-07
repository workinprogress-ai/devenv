# Copilot instructions

The organization's library and service repos (owned by the org configured in `devenv.config` `[organization]`) are cloned into the `repos/` folder of this workspace. When a task requires reading or editing one of these repos, look there first (e.g. `repos/lib.cs.services.bulk-sync/`).

The `docs.copilot-knowledge` repo exists in this workspace in two distinct roles:

- **`copilot/knowledge/` — canonical, accepted knowledge.** Bootstrap clones it from the `[copilot] knowledge_repo` key in `devenv.config`, and `~/.copilot/knowledge` is symlinked to it, so skills read it through that link. It is machine-managed: **never edit it directly and never open branches there** — bootstrap and container-start pulls run `--ff-only` and will overwrite or discard local state.
- **`copilot/engineering/` — canonical, ratified engineering standards.** Same machine-managed import model: bootstrap clones it from `[copilot] engineering_repo` and `~/.copilot/engineering` is symlinked to it. **Never edit it directly and never open branches there** — modifications happen in `repos/docs.engineering/` (branches + PRs); changes go live for skills after merge and the next canonical refresh.
- **`repos/docs.copilot-knowledge/` — the official place for modifications**: proposals, branches, and PRs. Changes here never affect what skills see until merged upstream and the canonical copy is refreshed (container start/rebuild).

Some workspace paths are the same content reachable through multiple routes; authoring and verifying against the wrong route produces broken links that look mysterious.

- **`docs/` is canonical** for the workspace docs it contains (Skills.md, Workflow.md, …). `copilot/skills/_shared/docs` is a git-tracked **symlink** to `../../../docs` — a view for skill-relative citation paths, not a separate copy. `~/.copilot/skills` and `~/.copilot/knowledge` are machine-local convenience symlinks into the workspace; never reference them from repo files.

The `tools/` folder contains workspace-specific wrappers around common CLIs (`gh`, `git`, `dotnet`, `kubectl`, MongoDB, etc.) — they are the workspace's abstraction layer over those backends. All tools are on `PATH`, so invoke them by bare name from any working directory.

**`DEVENV_REPO` is the repo-targeting environment variable** (`owner/repo` format). It is the only one — no aliases exist. Repo-targeted wrapper calls (`issue-*`, `pr-*`, `project-*`, `pipelines-*`, artifact tools) must carry an explicit target: `DEVENV_REPO=<owner>/<repo>` env-prefixed on the call (or per single-target command block, re-stated at every new target). Without it the tool resolves from the terminal's location — which has caused actions on unrelated repos; never rely on that fallback. A `cd` lasts one call, so use absolute paths; it never targets a repo.

Tool coverage by domain:

- **Issue management — `issue-*` tools exclusively** (see the rule above): reads, writes, search, artifacts, grooming.
- **PR operations — `pr-*` wrappers**: `pr-get`, `pr-list`, `pr-diff`, `pr-comment`, `pr-review-comment`, `pr-threads-get`, `pr-thread-reply`, `pr-thread-resolve`, `pr-create`, `pr-create-for-review`, `pr-merge`, `pr-cleanup-review-branches`, `pr-get-review-link`, `pr-get-merge-link`. Use them for every PR operation they cover.
- **Project boards — `project-*` wrappers**: `project-add-issue`, `project-update-issue`, `project-list-for-issue`.
- **CI pipelines — `pipelines-*` wrappers**: status, list, run, rerun, watch, artifacts (route through the provider `actions` domain).
- **Repository inspection — `release-list`, `policy-export`, `issue-types`, `artifacts-list`**: releases, repository policies, configured issue types, org packages.
- **Lifecycle signals — `workflow-signal`**: fire skill event signals (`_on_*` begin/end pairs) manually or interactively; normally fired by skills at approved boundaries.

A tool's call shape comes from `<tool> --help` (side-effect free); never run a tool bare to see what it does. Conventions live in the [protocol reference](copilot/skills/_shared/references/protocol-common.md); provider transport in `copilot/skills/_shared/references/provider-protocols/<provider>.md`; neutral tooling in [`copilot/skills/_tools-reference.md`](copilot/skills/_tools-reference.md).

The depth-1 `tools/` entry is the fork customization point: a fork or a user swaps the executor there without touching anything that invokes it, by placing a same-named script in `tools/fork/` (committed in the fork) or `tools/custom/` (gitignored, machine-local); the stub is generated from the winning file, custom over fork over provided (`tools/ts/`), and `.devcontainer/entry-stubs-sync.sh` re-run after a change picks it up. (The provided implementations live in `tools/ts/`.) **Carve-out — event-signal scripts:** lifecycle event handlers (`_on_<event>`, e.g. `_on_begin_review`) have no depth-1 entry by design; they live in `tools/internal/` as `_on_<event>.sh` shims (the `.sh` is part of the name) and are fired through `workflow-signal _on_<event> <issue-number>` (on PATH) — or, if a path is required, `bash tools/internal/_on_<event>.sh` relative to the workspace root, never a guessed absolute root; they are exempt from this rule. **Carve-out — stub sync:** `entry-stubs-sync` also has no depth-1 entry; it lives at `.devcontainer/entry-stubs-sync.sh` and is invoked by that explicit path.

When writing temporary comments into code during implementation sessions, use the `DEVENV` marker format so they are unambiguously identifiable and removable. The marker form is chosen by **scope** — one objective question: *does this obligation discharge when this plan's PR merges?*

**Plan-bounded markers** — use `FIXME:DEVENV[<plan-key>]:` when the obligation discharges with this plan. The work is temporary within the plan's lifetime: a stub a later task replaces, a bridge a cleanup task removes, an AC annotation awaiting verification. FIXME is a merge-blocker: these must be gone from the PR (removed, or converted to the TODO form with a discharge condition) before the work ships.

| Language | Example |
|----------|---------|
| C# / TypeScript / Go | `// FIXME:DEVENV[Implementation_plan-issue-42-001]: temporary stub — replaced by task 3.2` |
| Python / Bash | `# FIXME:DEVENV[Implementation_plan-issue-42-001]: temporary scaffold — removed in cleanup` |
| SQL | `-- FIXME:DEVENV[Implementation_plan-issue-42-001]: revisit when schema settles` |
| HTML / XML | `<!-- FIXME:DEVENV[Implementation_plan-issue-42-001]: placeholder -->` |

**Cross-plan markers** — use `TODO:DEVENV[<plan-key>]: <what> — remove when <condition>` when the obligation is deliberately longer-lived than this plan. TODOs are agent-to-agent messages: they survive the PR and later sessions must honor them. Every TODO must state its **discharge condition** so a future session can evaluate it and eventually delete it; a TODO without a condition is a defect. TODOs are never merge-blockers.

| Language | Example |
|----------|---------|
| C# / TypeScript / Go | `// TODO:DEVENV[Implementation_plan-issue-42-001]: swap in the real provider once #40 lands — remove when #40 is merged` |
| Python / Bash | `# TODO:DEVENV[Implementation_plan-issue-42-001]: replace scratch harness with CI job — remove when the pipeline exists` |
| SQL | `-- TODO:DEVENV[Implementation_plan-issue-42-001]: drop shim column after v2 migration — remove when v2 rollout completes` |
| HTML / XML | `<!-- TODO:DEVENV[Implementation_plan-issue-42-001]: remove banner after launch — remove when launch week ends -->` |

**Accepted-limit markers** — a limit that ships on purpose and has no plan gets `AGENT(shortcut): <the limit> — upgrade when <trigger>` in a comment (`//`, `#`, `--` or `<!-- -->`); the trigger says when it stops being acceptable. A marked shortcut is a decision, not a defect, unless the real load already crosses its limit. `devenv-marker-check --agent-report` lists them.

**Review-feedback markers** — when reviewing AI-written code, drop `// FIXME:REVIEW: <feedback>` at the relevant line (same per-language comment forms as the tables above) to make review comments machine-findable: every execution skill's foreign-comment scan already greps for `FIXME`, and this form routes as structured review feedback instead of a fix demand. Each item is classified like any review feedback — clear agreement is fixed now; the user's uncertainty is resolved and answered; discussion items come back with discussion points, never auto-fixed on inference; praise is noted for reuse (and offered to copilot knowledge when it generalizes); anything unclear is asked about. Addressing an item always ends the marker one of two ways: converted to a plan `FIXME:DEVENV[...]` when the work is plan-bound, or removed once discussed and resolved — a `FIXME:REVIEW:` marker never survives its own disposition, so a later review round sees only genuinely open items. Routing details: the shared [foreign-comment scan](copilot/skills/common/references/execution-gates.md) protocol.

**User-note markers** — `// FIXME:USER: <note>` marks the user's own comment that the AI must not act on: never fix, rewrite, or remove it, and never block on it. It is the user's signal to themselves (and any human reviewer) that something there is deliberate or awaits the user's own attention. At each phase close and at plan close, surface a one-line advisory that it remains — the user may have forgotten it — and nothing more; the user removes it when done. Routing details: the shared [foreign-comment scan](copilot/skills/common/references/execution-gates.md) protocol.

**Discovery rule (what makes TODOs real).** At kickoff or orientation in any execution session, run `devenv-marker-check --todo-report` over the working scope (or grep `TODO:DEVENV` where the tool is unavailable) and surface existing hits as session constraints — a TODO in a file this plan touches is a prior session's message; honor it or explicitly resolve it with the user. Plain `TODO:`/`FIXME:` comments (without the DEVENV key) remain governed by the ordinary human convention: TODO is sanctioned long-range intent, FIXME means resolve before merge. The typed forms are the exceptions to the ordinary convention: `FIXME:REVIEW:` routes as structured review feedback and `FIXME:USER:` is the user's own note, advisory-only at closes — neither is treated as a fix demand; both route per the foreign-comment scan.

**Keep comments descriptive, not structural.** Write what will happen (*"Phase 2 adds the retry wrapper here"*), not where in the plan it appears (*"see task 2.4"*). Descriptive comments survive plan renumbering; structural references go stale silently.

`<plan-key>` is the plan filename stem without extension (e.g. `Implementation_plan-issue-42-001`), or a short label if there is no plan file. The key is mandatory in both forms.

**Grep to find all markers (including unscoped `DEVENV[` forms):** `grep -rn "DEVENV\\[" .` — or run the tool in audit mode: `devenv-marker-check --all .`

**All plan-bounded FIXME markers must be removed before the work ships.** If a plan introduced FIXME markers, its Cleanup phase must include an explicit task to remove them all (or convert justified survivors to the TODO form with a discharge condition). A FIXME marker left in merged code is a defect; a TODO whose condition is not satisfied is also a defect.
