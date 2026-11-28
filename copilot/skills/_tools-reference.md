# Tools Reference

Quick reference for devenv's **provider-neutral** CLI tools used by the skill suite. **Invoke tools by bare name** (`plan-parse`, `next-id`, …) — all wrappers are on `PATH` from any working directory.

**GitHub transport detail (wrapper signatures for `issue-*`, `pr-*`, `project-*`,
`pipelines-*`, repository-inspection tools; env-var semantics; config paths;
prohibitions; canonical recipes) lives in the
[wrapper protocol reference](./_shared/references/protocol-common.md); provider transport in `./_shared/references/provider-protocols/<provider>.md`.
This file keeps only provider-neutral tooling and the shared contracts below.**

**The AI never runs the raw provider CLI (`gh` for example) directly — for any provider domain.** All
provider operations go through the workspace wrappers (see the protocol reference for the
roster). If an operation is not covered by any wrapper, surface it as a tooling
gap — the raw CLI is not a fallback. Wrappers are the workspace's abstraction layer;
the backing CLI is an implementation detail that may change.

**Common flags (most tools — check a tool's `--help` for its exact set; known exceptions: `issue-list` defines `-n` as `--limit`, and `plan-parse` has no dry-run):**

- `-n, --dry-run` — show what would happen without executing
- `-V, --verbose` — enable debug output
- `--devenv` — safety override to run against the devenv repo itself; **reserved
  for work that is genuinely about the devenv repo** — never as a shortcut past
  the devenv-repo refusal. Exception: a devenv clone nested below a `repos/`
  directory (e.g. `repos/devenv` in the workspace) is auto-allowed without the
  flag — cd'ing into it is the deliberate devenv-target signal. When a wrapper
  refuses because the cwd is the canonical devenv root, target the actual project
  repo instead (see the [repo-targeting
  guard](./_conventions.md#repo-targeting-guard-required-for-issueartifact-calls))
- Repo targeting for issue/artifact wrappers — env-prefix or cwd resolution;
  see the protocol reference for the resolution order.

Tools that ingest a markdown body (`issue-artifact-upsert`, `issue-comment`, `issue-comment-update`, `issue-create`, `issue-update`, `pr-comment`, `pr-thread-reply`) resolve their body through ONE shared implementation: `resolveBodySource` in `tools/lib/core/body-source.ts`:

- **Source flags:** `--body TEXT` or `--body-file FILE` — exactly one. Giving both is an error.
- **stdin via `-`:** `--body-file -` reads the body from stdin (decision: a literal file named `-` is unreachable through this flag; use `--body` for such content).
- **Auto-stdin:** when no source flag is given and stdin is **not** a TTY (piped/redirected), the body is read from stdin automatically. Empty, whitespace-only, or closed stdin is a hard error ("refusing empty stdin body") — never a silent no-op and never a hang.
- **Interactive fallback:** when no source flag is given and stdin **is** a TTY, tools with an interactive picker (currently `issue-artifact-upsert` over `.local-artifacts/`) present it; tools without one error with "a body source is required" — never a hang.
- **Never pipe nothing:** `tool < /dev/null` on an interactive tool yields the same as `--body ""`-class errors — deterministic, no blocking.

Per-tool entries below reference this section instead of restating the semantics.

## Repository inspection & plan tooling (provider-neutral)

### Git history & branch utilities (user-facing family)

- `git-graph [git-log-args…]` — decorated one-line graphical commit history (`git log --decorate --oneline --graph` + pass-through args).
- `git-graph-all [git-log-args…]` — same view across **all** branches and remotes.
- `git-prune-branches [--force]` — delete local branches whose upstream is gone (run after `git fetch -p`); `--force` skips confirmation.
- `git-merge-into <target> [<source>]` — fast-forward `<target>` to `<source>` without checking out `<target>` (source defaults to the current branch); FF-only — a diverged target is refused, and a missing target needs `--create`.
- `git-merge-into <target> [<source>]` — fast-forward `<target>` to `<source>` without checking out `<target>` (source defaults to the current branch); FF-only — a diverged target is refused, and a missing target needs `--create`.
- `git-repo` (`repo-get` shape) — `--select` lists the org's uncloned repos, `--all` clones everything missing, a name/URL clones that repo into `repos/`.

### Kubernetes pod utilities (user-facing family)

Interactive-first kubectl wrappers; every selector auto-picks a single match and offers a menu on several:

- `kube-set-context [FILTER]` — switch context (case-insensitive filter).
- `kube-list-pods [-n NS] [FILTER]` — pod names, one per line.
- `kube-pod-select [-n NS] [FILTER] [HEADER]` — pick a pod; prints its name.
- `kube-deployment-select [FILTER] [HEADER] [-n NS]` — pick a deployment; prints its name.
- `kube-pod-exec <pod-name-part> [-n NS] <command>…` — run a command inside the matching pod (args forwarded verbatim).
- `kube-pod-console <pod-name-part> [-n NS] [command…]` — interactive shell (default `/bin/bash`) on the first matching pod.

### Versioning & test runner

- `repo-bump-version <patch|minor|major> [repos…]` — forces an empty commit per named repo to trigger semantic-release version bumps.
- `repo-calc-version` — prints the repo's next calculated version.
- `run-devenv-tests [--jobs N] [--sequential]` — the workspace test suite runner (the vitest lane); default parallelism `nproc` capped at 8.

### Network

- `tunnel-ports [-p <ssh port>] [-i <key>] <user@target> <port:destination>…` — open SSH port forwards (repeatable port:destination pairs).

### lint-skills

Deterministic contract checker for the `copilot/skills` tree. Checks (named `SK001`–`SK012`): frontmatter validity (`name:`/`description:`/`user-invocable:`), frontmatter-name/directory match, description length (`SK003`: fail > 1024 characters on the YAML-parsed value — the Copilot skill loader's limit), YAML validity (`SK011`: the frontmatter must parse as YAML, so a description containing a colon followed by a space must be single-quoted; approximates the Copilot loader, whose log is the ground truth), registry ↔ filesystem bidirectional match (ghosts and orphans), catalog presence, relative-link resolution, retired-name reintroduction, and stale backticked path references (a `(docs|copilot|tools|setup)/…` path present in the repo's git history but missing from the working tree — renamed/moved without a reference sweep; paths never present in history are unverifiable and skipped); cross-file markdown anchors (`SK008`: a `file.md#anchor` link must match a heading slug in the target — same-file anchors and fenced examples are skipped); orphaned references (`SK009`: every file under a `references/` folder must be mentioned by file name somewhere else in the skill tree or `docs/`); and catalog parity (`SK010`: each skill's frontmatter `USE WHEN` trigger phrases and `DO-NOT-USE-FOR` sibling mentions must be findable — normalized, not byte-equal — in both its registry table row and its `docs/Skills.md` entry; single-quoted YAML apostrophe escaping is unescaped before matching, and registry rows for fork-added skills with no `SKILL.md` twin are exempt by construction since parity only constrains real skills); and the receiving-side handoff line (`SK012`: every `SKILL.md` except `/devenv-load`'s must carry the canonical `> **Skill handoff:**` line, with exactly the canonical wording, immediately after its `> **Skill feedback:**` blockquote — whether its relative link resolves is the general link check's job). The "catalog presence" check now verifies `docs/Skills.md` lists every skill (the catalog file is a pointer). Accepts a repo root or a direct skills directory; defaults to its own repo.

```
lint-skills [<repo-root-or-skills-dir>]
```

Exit 0 = clean (warnings allowed); exit 1 = any failure. `/devenv-skill-maintenance` requires a clean run before and after every repair.

---

### skill-orient

Shared read-only orientation stanza for skills. Emits compact JSON: active plan (path + done/total/open census), scoped TODO markers in the requested scope, staged/unstaged/untracked counts, and a provenance hint.

```
skill-orient [--scope <paths...>] [--plan <plan-file>]
```

Read-only; one git-status parse, one marker scan, one plan-parse census — no exploration, no network. Canonical orientation step for pair, delegate, and commit kickoffs.

---

### repo-cache-update

Refresh the C# repository cache and dependency index, then print the cache directory path on stdout.

```
repo-cache-update [--no-refresh]
```

Examples:

```bash
repo-cache-update
repo-cache-update --no-refresh
```

---

### repo-cache-deepen

Fetch-only deepening of one cached repository for branch-level git signals (progress reporting). Never checks out — the cache working copy stays on the default branch; branches land as remote refs (`refs/remotes/origin/<b>`). Idempotent and additive; safe to re-run. `repo-cache-update` does not undo deepening (fetch/deepen are additive by nature), though its `gc --prune=all` may drop unreachable objects.

```
repo-cache-deepen --repo <name> [--depth N] [--branch <b>]...
```

Key flags:

- `--repo <name>` — repository name in the cache (required)
- `--depth N` — deepen history by N commits via `git fetch --deepen=<N>` (default 200)
- `--branch <b>` — repeatable; fetch branch into `refs/remotes/origin/<b>` (forced ref update)

Examples:

```bash
repo-cache-deepen --repo <your-library>
repo-cache-deepen --repo service.reqord.identity --depth 500 --branch issue-42-query-progress
```

---

### markdown-plan-complete-task

Mark one or more plan task checkboxes complete or incomplete.

```
markdown-plan-complete-task [--uncomplete] TASK_NUMBER... [PLAN_FILE]
```

When `PLAN_FILE` is omitted, auto-detects the first `Plan-*.md` (or `Implementation_plan-*.md`) in `.local-artifacts/`, then the current directory.

Examples:

```bash
markdown-plan-complete-task 2.3
markdown-plan-complete-task 1.1 1.2 /path/to/Plan-001.md
markdown-plan-complete-task --uncomplete 2.3 2.4
```

---

### markdown-plan-complete-ac

Mark one or more acceptance-criteria checkboxes complete or incomplete.

```
markdown-plan-complete-ac [--uncomplete] AC_NUMBER... [FILE]
```

When `FILE` is omitted, auto-detects the first `Plan-*.md` (or `Implementation_plan-*.md`) in `.local-artifacts/`, then the current directory. Other files (e.g. `Specifications-*.md`) are updated only when named explicitly.

Examples:

```bash
markdown-plan-complete-ac AC-3
markdown-plan-complete-ac AC-1 AC-2 /path/to/Plan-001.md
markdown-plan-complete-ac --uncomplete AC-3 AC-4
```
