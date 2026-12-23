# Provider Protocol — Common (provider-neutral wrapper contract)

> This file is the provider-neutral half of the skill-layer protocol: the
> wrapper conventions, repo targeting chain, prohibitions, and
> canonical recipes. It holds no call shapes: a tool's own `--help` is the
> source for those. It is identical for every fork. Provider-specific
> transport facts (credentials, provider env vars, provider-visible
> behavior) live in `provider-protocols/<provider>.md`, where
> `<provider>` is the `[provider] name` value from `devenv.config` —
> agents resolve that filename from the active provider; never assume
> `github.md`.

All external operations go through the workspace wrapper commands below —
**never the raw provider CLI**. Operations no wrapper covers are surfaced
as tooling gaps, not worked around with raw CLI calls.

## Repository targeting

Resolution order for repo-targeted wrappers: explicit repo argument (where a
wrapper takes one) → `DEVENV_REPO` env (`owner/repo`; the only repo-targeting
env var) → provider-specific repo env (if the provider defines one) → org
identity + current repo basename → cwd git context.

A target is always a spec — `owner/repo` (GitHub) or `project/repo` (Azure
DevOps) — never a URL or a `git@host:path` remote: such an explicit argument,
`DEVENV_REPO`, or provider repo env is refused before any provider request is
made.

**Skill sessions must not rely on the lower legs.** Every repo-targeted call
carries an explicit target: `DEVENV_REPO=<owner>/<repo>` env-prefixed on the
call — per call, or once per command block when the whole block targets one
repo (re-stated at every new target). Env-prefix is the standard because it
is scoped, visible in the command line, and works from any cwd; cwd fallback
is the resolver's last resort for ad-hoc human use, never something a skill
session relies on by silence — an unset `DEVENV_REPO` has caused actions on
unrelated repos (colliding issue numbers across same-org repos).
`cd` into a repo root positions the terminal for file work; it is not a
targeting mechanism. The devenv-repo safety gate rejects devenv-repo
mutations without a repo target.
Resolution lives in `providerRepoTarget` (`tools/lib/providers/provider-core.ts`);
wrapper code never re-implements the chain.

---

## Identity accessors (sanctioned path)

Org and user identity resolve through provider-core accessors:

- `provider_org_get` — config `[organization] org` → seed
  `.setup/provider_org.txt` → config-guided error.
- `provider_user_get` — config `[organization] user` → seed
  `.setup/provider_user.txt` → config-guided error.

Accessors read RAW config values (no template expansion) so config-reader's
`${GH_ORG}`/`${GH_USER}` template expansion can safely resolve through them
without recursion. All scripts and non-provider libs MUST use these
accessors (directly or via `policy_org`, which delegates) — direct
`GH_ORG`/`GH_USER`/`GH_REPO`/`GITHUB_ORG` reads outside the provider layer
fail the residue gate in `tools/tests/ts/provider-routing-lock.test.ts`.

No devenv env var overrides identity — org and user resolve through the
accessor chain (config → seed) only; bootstrap never produces GH_* exports.

---

## URL / host seam

All provider-host URL work lives in the active provider's `urls.bash`
(`tools/lib/providers/<name>/urls.bash`): `provider_git_transport_url`,
`provider_git_remote_base`, `provider_web_url`, `provider_extract_url`,
`provider_remote_to_web`. Generic scripts never hard-code the host literal.

---

## Finding a tool and its call shape

- **Which tool does the job?** `command-tier --list` prints every tool with a one-line summary
  of what it is for (fifth column of the builtin rows); `command-tier NAME` prints one tool's
  tier, route and summary. The descriptors in `tools/config/builtin-command-descriptors.yaml`
  hold the same data.
- **How is it called?** `<tool> --help` prints the complete call shape (usage, options,
  arguments, environment variables read). It is tested side-effect free for every tool
  (`tools/tests/ts/tool-help.test.ts`) and auto-approved in the editor terminal.
- **Never run a tool bare to see what it does.** A tool called with no arguments prints usage,
  except the few whose descriptor says `bare-call: mutating`, which do their real work.
- A skill keeps a flag in its own text only when the skill requires that flag for
  determinism (for example `--no-template` on a grooming issue create). Everything else is
  looked up with `--help`, never copied.

---

## Wrapper conventions

### Markdown body input (shared contract)

Body-taking wrappers (`issue-comment`, `issue-comment-update`,
`issue-create`, `issue-update`, `pr-comment`, `pr-thread-reply`,
`issue-artifact-upsert`) accept body text in one uniform way: `--body TEXT`,
`--body-file FILE` (`-` reads stdin), or piped stdin with no flag. When stdin is
a TTY and no flag is given, only `issue-artifact-upsert` offers an interactive
`fzf` picker (over `.local-artifacts/*.md` resolved from the git repo root;
`tmp*.md` excluded unless `--all`; an empty directory errors) — the other
wrappers error with "a comment source is required" (`issue-create` instead opens
the editor unless `--no-interactive`). Prefer `--body-file` over shell-quoted
`--body` for multi-line text.

### Artifact identity and headers

An issue-comment artifact (research, design, plan, grooming, roadmap, ...) is found by a
deterministic `doc_id` and carries a `DEVENV_ARTIFACT_V1` header block in its body; the
convention itself is in [`_conventions.md`](../../_conventions.md).

- **doc_id** is `dv1:<owner>/<repo>:issue-<N>:<type>:<slug>`, generated by
  `issue-artifact-doc-id` from the issue, the artifact type and a slug (never hand-built).
  Types: `research`, `redesign`, `design`, `blueprint`, `requirements`, `specifications`,
  `grooming`, `roadmap`, `plan`, `solution-proposal`. `plan` is the only value a new plan
  artifact may carry; `implementation-plan` is a read-side alias that is never written.
- **Publishing** is `issue-artifact-upsert`: it reads the `doc_id` line from the header
  block, stamps `updated_at_utc` to now (unless told not to) and creates or updates the one
  comment with that `doc_id`. The body must contain the header with a `doc_id:` line.
  Before publishing a plan artifact, `plan-parse --lint --require-header` is the gate: errors
  block, and only the user's explicit acceptance of a documented deviation bypasses it.
- **Reading** is `issue-artifact-get` by `doc_id`. When the body will be diffed, edited or
  materialized, write it to a file with `--write-body` rather than unescaping JSON by hand.
  `issue-artifact-select` resolves exactly one artifact: `--doc-id` is deterministic, a
  single match is taken automatically, several matches need `--latest` or return an
  ambiguity payload and a non-zero exit. `issue-artifact-list` lists what an issue holds.
- **Local files** carry the same header; `artifact-header` parses, verifies, stamps and sets
  its keys (including `planning_repo`, the planning-repo back-link of governed work; see the
  [repo-targeting guard](../../_conventions.md#repo-targeting-guard-required-for-issueartifact-calls)).

### Required wrappers and their policies

- **Issue creation** goes through `issue-create` (or `issue-create-batch` for several): never
  the raw provider CLI. The wrappers enforce native types, labels and the repo target. There is
  no `--repo` flag; the target comes from `DEVENV_REPO`. `--type` is required for a
  deterministic run, and types come from `tools/config/issues-config.yml`. Epic is for
  long-lived work coordinating several repos or efforts; a single deliverable is a Feature or
  a Task. No template is used unless asked for. The recipes below are the mandated forms.
- **Batch creation** is preview-first: `issue-create-batch` previews unless `--create` is
  given. Use exactly one input mode per call, and every issue must resolve a type.
- **Labels:** list the existing ones with `issue-label-list` before suggesting any, so only
  labels that exist are proposed.
- **Pull requests:** `pr-create` opens the ordinary feature-branch PR. `pr-create-for-review`
  is a different tool: it opens a draft `REVIEW:` PR comparing two commits and is never used
  for a standard PR.
- **Review threads:** `pr-threads-get` prints each thread and its comments. The thread
  reference goes to `pr-thread-resolve`, and the comment reference goes to `pr-thread-reply`,
  each exactly as `pr-threads-get` prints it. A thread reference is not a PR number.
  `pr-comment` is the top-level conversation comment; `pr-review-comment` starts a new inline
  thread.
- **Hierarchy:** a parent link is made at creation with `issue-create --parent` or later with
  `issue-graph-link`; `owner/repo#N` references a parent in another repo.
- **Roadmaps and projects:** `roadmap-parse` passes each step's Status line through unchanged;
  reconciling status with issue and PR state is `/devenv-update-roadmap`'s job.
  `project-list-for-issue` is the read side (linkage audits, status-drift checks) of
  `project-add-issue` and `project-update-issue`.
- **Pipelines:** the `pipelines-*` tools are provider-neutral and route through the
  `pipelines` provider domain. Log output depends on the provider: treat it as text.
- **Releases:** repos that use plain git tags without releases return an empty `release-list`.
- **Commit batching:** `repo-batch-draft` drafts a manifest from a plan's file claims, and
  `repo-stage` stages exactly what a reviewed manifest or an explicit path list names; the
  commit itself belongs to `/devenv-commit`.

### Deterministic tools instead of hand work

| Instead of... | Use |
|---|---|
| hand-counting a next filename suffix or ID | `next-id` (`--filename` prints a bare name: join the directory yourself) |
| hand-parsing or editing a metadata header | `artifact-header` |
| grepping for DEVENV markers or AC comments | `devenv-marker-check` |
| hand-scanning a plan's phases, checkboxes, `Files:` bullets or progress | `plan-parse` (exactly one mode flag per call) |
| ticking plan checkboxes by hand | `markdown-plan-complete-task`, `markdown-plan-complete-ac` |
| checking specification dependency graphs and ID links | `spec-dependency-check` |
| `rm` lists when retiring local artifacts | `artifact-clean` |
| `jq` pipelines over issue JSON | the tool's own `--format` option where it has one |

### `_on_<event>` (skill event signals)

Skill lifecycle event signals — a tooling class, not CRUD wrappers. Each event
has a thin exec shim in `tools/internal/` (begin/end pairs per lifecycle
phase, plus `_on_triage_complete`, `_on_merge`, `_on_staging_deploy`,
`_on_production_deploy`) that delegates to the TypeScript dispatcher
(`tools/internal/_on_event_dispatch.ts`), which reads
`tools/config/skill-events.yml` and fans the Status transition out through
`project-update-issue --all-projects --safe`.

Underscore-prefixed scripts are internal: no depth-1 `tools/` entries and no
PATH presence — the bare event name is not a command. Fire events through
`workflow-signal` (on PATH, root-independent); the shim path is the
workspace-relative `.sh` file, never a guessed absolute root.

```bash
workflow-signal _on_begin_grooming 43             # preferred: PATH tool
bash tools/internal/_on_begin_grooming.sh 43      # shim -> TS dispatcher (note the .sh)
```

Key facts:

- Best-effort: always exit 0 for skill flows; failures warn, never block. Idempotent — re-signaling repairs drift.
- Skills know only the event name + issue number. Never read the config, never name projects, never contain Status vocabulary (see [_conventions.md](../../_conventions.md#skill-event-signals)).
- Trigger points: skill lifecycle boundaries (wired per skill) and local PR tooling (`_on_begin_review` on PR open via `pr-create`, `_on_merge` on merge via the merge wrappers). Manual/interactive firing: `workflow-signal` (batching + deploy events). Full model: the repo's `docs/Issue-Workflow.md`.

---

## Prohibitions

- **Never run the raw provider CLI** (`gh` for example) — wrappers only; uncovered
  operations are tooling gaps to surface, not to bypass.
- **Never use GitKraken MCP tools** (`mcp_gitkraken_*`) — the workspace does
  not use GitKraken.
- **Never embed tokens** in remote URLs, env exports, or command arguments.

---

## Canonical recipes

Provider-specific calling requirements (identifier scoping, repo-target
needs, credentials) are not encoded here — run `provider-explain <family>`
for the active provider's own statement, and see
`provider-protocols/<provider>.md` for the provider's deep page.

### Deterministic issue creation

```bash
DEVENV_REPO=<owner>/<repo> issue-create --no-template --no-interactive \
    --title "..." --body-file .local-artifacts/tmpN.md --type Task|Bug|Feature|Epic
```

- `DEVENV_REPO` prefix resolves the target through the wrapper's own git-context gate (it exempts the devenv-repo refusal). Whether the recipe needs a repo target at all is provider-specific — `provider-explain issues` states it for the active provider, and `provider-protocols/<provider>.md` carries the deep page.
- Types come from `tools/config/issues-config.yml` (Bug/Feature/Task/Epic);
  `--type` must match configured names.
- Without `--no-interactive` the wrapper opens an editor and blocks. No template
  is used by default; `--no-template` is accepted as a no-op.

### Upstream-impact filing

```bash
DEVENV_REPO=<owner>/<repo> issue-create --type Task --label upstream-impact \
    --no-template --title "..." --body-file .local-artifacts/tmpN.md
```

Used when execution reveals an upstream design artifact is wrong; body covers
what was discovered, why it matters, and the affected upstream sections.
