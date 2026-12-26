# Tooling Standards Guide

How to write, structure, and test tools in this repo's `tools/` suite. These
standards are enforced by review and (where noted) by the type gate, eslint,
shellcheck (`lint-scripts`), and the test suites. Every new tool is TypeScript
and starts from `tools/templates/script-template.ts` (via
`tooling-create-script <name>`), which embodies this guide. The small bash
that remains is the container bootstrap layer, described under
[The bash that remains](#the-bash-that-remains).

Related docs: [Function Naming Conventions](Function-Naming-Conventions.md),
[Additional Tooling](Additional-Tooling.md).

Note that CI enforces both halves of docs quality: changed markdown is run
through `markdownlint-cli2` **and** `markdown-link-check` in the
`lint-markdown` job — a PR with broken links or lint failures will not pass.

## The golden rules

1. **Parse arguments through `toolCli`** (`tools/lib/core/cli.ts`) — it
   supplies the house flags (`-h`, `-v`, `-V`, `-n`, `--devenv`), strict
   parsing and the version banner. Never write your own flag loop.
2. **Log through `tools/lib/core/logging.ts`** (`logInfo`, `logWarn`,
   `logError`, ...). Never define your own logger or print ad-hoc prefixes.
3. **Exit with the named constants from `tools/lib/core/exit-codes.ts`**,
   never bare numbers — `EXIT_MISUSE`, not `2`. `EXIT_SUCCESS` (0) is the
   only code that may be written as a literal.
4. **Never read stdin without a TTY guard** — a bare read on an interactive
   terminal hangs the session. Use `resolveBodySource` (`lib/core/body-source.ts`).
5. **`--help` must work without auth, network, or positional arguments** —
   handle it before any validation or provider authentication, and run
   nothing at module load that needs a host. The rule is tested for every
   tool (`tools/tests/ts/tool-help.test.ts`): `--help` runs in a sandbox with
   recording stand-ins for `git`, `gh`, `az`, `kubectl` and the other host
   programs, and must exit 0, print a usage line naming the tool (not its `.ts`
   file), name every shared environment variable the tool reads (`DEVENV_REPO`
   first) and reach no host program. Print the complete call shape: usage,
   options, arguments, environment variables read.
6. **Fail on a rejected promise**: top-level `main()` ends in
   `.then(code => process.exit(code), err => { logError(...); process.exit(1) })`
   so an unhandled failure never exits 0 (the template shows the shape).

## TypeScript standards

All new tooling is TypeScript executed natively by Node type-stripping
(no build step, no tsx/ts-node). The root `package.json` carries
`"type": "module"` (ESM everywhere); legacy `.js` configs are ESM
(`export default`). `.ts` sources use `import` syntax and run via
`exec node <script>.ts` from the generated depth-1 stub (a two-line shell
shim that execs node). `tsconfig.json` is strict
(`noEmit` — `tsc --noEmit` is the CI type gate; Node strips types without
checking). Node ≥23.6 is the floor (24.18.0 pinned).

**Library tree:** TypeScript modules live in `tools/lib/` — the tree is
organized by role, never by language.

- `lib/core/` — runtime seams. Imports nothing internal.
- `lib/ui/` — the only interaction surface (clack-based prompts, progress,
  panels, and `screen.ts` for a view that refreshes while it takes keys). Interactive calls must declare a non-TTY fallback; picker flows
  use clack (fzf is not a dependency of TS tooling). Multi-select rendering
  goes through `lib/ui`'s own frame (on `@clack/core`): the focused row is
  marked with a `❯` cursor column — never by color alone, which dies in
  color-less profiles; checked/unchecked stay `◼`/`◻`.
- `lib/providers/` — the provider facade implementing `CONTRACT.md`.
  TypeScript tools import `lib/providers/facade/<family>.ts`, never a
  provider module directly (`provider-explain.ts` excepted — it
  introspects); `provider-boundary.test.ts` enforces the rule.
- `lib/domain/` — headless pure logic (issues, repos, fork, markdown, …).
  Never imports `ui/`; only tool scripts orchestrate interaction.

Dependency direction: `core` ← `ui`/`providers` ← `domain` ← tools. A layer
imports only from layers to its left; `domain` never imports `ui` (tools
are the only orchestration point where interaction happens); `core` imports
no internal module. PRs that add cross-layer imports against this direction
are rejected in review.

**Dependency allowlist (npm):** the suite runs from the two published UI
libraries plus their supported core — `@clack/prompts`, `@clack/core` (the
multi-select frame), `picocolors` — with `fast-string-width` and
`fast-wrap-ansi`, and `zod` for config-model validation. The two measure and wrap
text by the width it has on a terminal, also with emoji, wide characters and
colors, for the full-screen view in `lib/ui/screen.ts`. Node has nothing for
that, and `@clack/core` installs both anyway.
Adding a production dependency is a deliberate act: it ships to every tool
invocation, so name what it replaces and why the standard library or an
existing module cannot do the job. Everything else is `node:` builtins and
workspace modules.

**Module catalog (as built):**

| Module | Role |
|--------|------|
| `lib/core/self-root.ts` | locate the workspace root regardless of CWD |
| `lib/core/exit-codes.ts` | suite-wide exit-code contract (2 misuse, 3 conflict, 4 API failure) |
| `lib/core/logging.ts` | log prefixes and levels |
| `lib/core/spawn.ts` | child-process seam (typed argv, no shell) |
| `lib/core/commands.ts` | external-command presence checks |
| `lib/core/body-source.ts` | markdown/text body resolution (flag, file, stdin with TTY guard) |
| `lib/core/cli.ts` | `toolCli`: house flags, strict parse, usage blocks |
| `lib/core/node-floor.ts` | Node ≥23.6 guard |
| `lib/core/config.ts` | devenv.config parsing (raw vs expanding values) |
| `lib/core/args.ts` | option/argument parsing and requirement checks |
| `lib/core/change-id.ts` | Change-Id trailer generation/parsing + O_EXCL locking |
| `lib/core/instance-lock.ts` | single-instance pid lock for long-running tools: atomic acquire, owner-only refresh and release, dead-owner reclaim |
| `lib/core/protected-branch.ts`, `branch-push.ts` | the one definition of a protected branch; pushing the checked-out branch under its own name, never by force |
| `lib/core/commit-identity.ts` | whose commit it is: the user's global identity against the one git would use, and identities in a range that are nobody's |
| `lib/core/editor.ts` | editor selection (PREF_EDITOR → FALLBACK_EDITOR → nano) |
| `lib/core/git.ts` | git plumbing (state, branches, WIP guards, rewrite detection) + `changedFiles` changed-set enumeration (`-z` porcelain, rename pairs split) |
| `lib/core/process-start.ts` | a mark for a process that no later process with the same ID shares |
| `lib/ui/` | prompts, progress, panels (clack + picocolors); `screen.ts`: a full-screen view that refreshes while the user types |
| `lib/domain/events.ts` | lifecycle event signals (PR + skill events); reads the PR body through the provider facade |
| `lib/domain/issues/` | issue type/label config model + issue graph |
| `lib/domain/repos/` | repo-type config model (zod) |
| `lib/domain/release/` | release/PR version plumbing (`version.ts`) |
| `lib/domain/kube/` | kubectl listing/state helpers |
| `lib/domain/cs/` | .NET dependency graph |
| `lib/domain/markdown.ts` | markdown read/manipulate + body resolution |
| `lib/domain/commit-batch.ts` | commit-batch manifest model: strict parse + validators (coverage, index purity, duplicate membership, literal/deletion-aware existence — path-grain and hunk-grain) |
| `lib/domain/hunk-select.ts` | hunk-selection primitives over a unified diff: split, spec parse, selection patch build, payload identity (pure) |
| `lib/domain/hunk-stage.ts` | partial-staging engine: enumerate live hunks, resolve selectors, apply --cached with preflight + three-part-invariant verification |
| `lib/domain/fork/` | fork family: config/URI basics (`index`), patch identity (`twin`), surfaces |
| `lib/domain/scratchpad.ts` | sandbox lifecycle state |
| `lib/domain/artifacts.ts` | issue-artifact header/census model |
| `lib/domain/desktop-menu.ts` | desktop menu entries |

New tools use the TS template and this section. Gaps in the catalog are
filled as modules land; when a module's role changes, update its row here.

## The bash that remains

**TypeScript is the default for anything with logic.** Bash persists only
where a file must be bash by its nature or must run before node exists. Porting
preserves the black-box contract (argv, exit codes, output wording); behavior
changes are separate commits, never bundled with a port. Anything not listed
below is TypeScript.

| Kind | Members | Reason |
|---|---|---|
| exec glue | `tools/<name>` depth-1 stubs, git-hook shims (`.husky/`), `tools/internal/` entry points (`_on_*.sh`, the `prepare-commit-msg` and `commit-message-check` shims), the `tools/run-devenv-tests` wrapper | an entry point must be an executable file; a stub holds no logic, it execs |
| shell runtime artifacts | `git-completion.bash`, `bash_completion_custom`, `bash-prompt.sh`, `zsh-prompt.sh` | files that ARE bash by their nature |
| host-side setup | the `setup` script | runs before a container, and before node, exists |
| container bootstrap | `.devcontainer/*.sh` / `*.bash`, and the bootstrap surface under `tools/lib/` (see below) | runs before node is installed |
| command stand-in | `tools/guard/stand-in.sh` | it runs in front of every call of a guarded program such as `git`, where starting node costs about 20 ms and bash about 2 ms, and it must still run the real program when node is missing or broken; the decision to refuse is TypeScript (`stand-in-check.ts`) |

**The bootstrap surface.** The bash under `tools/lib/` is exactly this
allowlist, and nothing else belongs there:

```text
config-reader.bash            copilot-knowledge.bash      error-handling.bash
providers/provider-core.bash
providers/github/{auth,setup,bootstrap}.bash
providers/azure/{auth,setup,bootstrap}.bash
providers/azure/credential-helper.sh
```

`error-handling.bash` is reduced to the `log_debug`/`log_info`/`log_warn`/
`log_error` functions the provider layer calls; `config-reader.bash` reads
`devenv.config`. No tool sources them. What each file keeps, and which
bootstrap step sources it, is documented once in the providers README, under
[Bash bootstrap surface](../tools/lib/providers/README.md#bash-bootstrap-surface);
do not extend these files with new verbs. Where the bash and TypeScript layers
must give the same answer (provider detection, identity, the organization a
remote names), `tools/tests/ts/provider-bash-agreement.test.ts` pins them.

**Doctrine, not a CI gate.** Membership of the bash categories is enforced by
review, not by a build failing on the sight of a `.sh` file. A new bash file
needs a named reason in review: why it must run before node, or why it must be
a shell file. A broken node is not preserved as a fallback for tool bodies;
tools keep their depth-1 stubs and their black-box contracts.

**Test format:** every suite is vitest under `tools/tests/ts/`. Suites that
need a real terminal (pickers, interactive prompts) drive a `script -qec` pty
through `tools/tests/ts/harness/pty.ts`, and suites that exercise real git-hook
execution do so in a fixture repository. The one manual-only exception is
`tools/tests/live/` (live provider calls), which is never collected by the
gate.

**Fixture-only testing for side-effecting tools:** a tool that mutates
world state (staging, committing, pushing, tracker writes, plan mutations,
installers) is tested only against fixtures — a temp-repo scaffold, a
scripted editor, a stub binary on `PATH` — never by invoking it live in the
real repo. Read-only verification against the real repo (status, log, list,
config reads) remains fine. The real-repo invocation of a side-effecting
tool is by definition a production action: it goes through its normal
workflow path with review, never through a test.

**Interprocess locking:** serialize access to shared local files with an
`O_EXCL` lockfile: atomic create, wait-with-deadline, reclaim a lock older
than 30s (crashed writer). Kernel locks (`flock`) are unavailable to
TypeScript — fd numbers do not survive process spawn — so a lock is a
lockfile protocol. Reference implementation:
`lib/core/change-id.ts` (`locked()`). Extract a shared `lib/core/lock.ts`
when a second consumer appears; do not create it speculatively.

A tool that must run as a single long-lived instance (not a short critical
section) uses `lib/core/instance-lock.ts` instead: the lock names its owner's
pid, the owner refreshes it and is the only one to release it, and a lock is
reclaimed only when its owner is no longer running, never by age.

## Tool skeleton (required structure)

`tooling-create-script <name>` generates this from
`tools/templates/script-template.ts`; the template is the source of truth.

```ts
#!/usr/bin/env node
// my-tool.ts - One-line description
// Version: 1.0.0

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { logError, logInfo } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";

assertNodeFloor();   // first: an old Node otherwise dies with a raw syntax error

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "my-tool";

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [OPTIONS]
...
Options:
${usageCommonFlags()}
`);
  process.exit(0);
}

async function main(argv: string[]): Promise<number> {
  try {
    const cli = toolCli({ name: TOOL_NAME, version: SCRIPT_VERSION, argv });
    if (cli.common.help) showUsage();   // before auth, validation, anything that can fail
    // ... tool flags: cli.values["..."]; positionals: cli.positionals
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    console.error("Use --help for usage information");
    return 2;                           // EXIT_MISUSE
  }
  // ... the tool's behavior; authenticate here if it talks to the provider
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => { logError(err instanceof Error ? err.message : String(err)); process.exit(1); },
);
```

Import paths are relative to the tool's folder; `tooling-create-script`
rewrites the template's `REL_LIB` prefix for the output directory (`--dir`,
default `scripts/`) so the imports resolve wherever the file is created.

## Where a tool lives

A tool's source lives in one of three folders, and `.devcontainer/entry-stubs-sync.sh`
generates the bare-name stub in `tools/` from the winning file:

- `tools/ts/` — the provided TypeScript tool bodies (the Node ≥ 23.6
  type-stripping sources the node stubs dispatch to).
- `tools/fork/` — a fork's own or overriding tools (committed in the fork).
- `tools/custom/` — a user's own or overriding tools (gitignored, machine-local).

The stub sets `DEVENV_IN_TOOL=1`, which every program the tool starts inherits: it says
that a devenv tool, not an agent, runs the command. A tool that starts an AI agent must
remove the variable from that agent's environment, or the agent's own commands would
count as a tool's.

A same-named file in a higher folder wins: custom over fork over ts.
The sync runs at bootstrap; re-run it after adding or removing an override. See
[Forking](./Forking.md#adding-and-overriding-tools-toolsfork-and-toolscustom).

When one tool invokes another devenv tool, it names an **exact path inside the
tools root** — never a bare name for PATH lookup. The default form is the
depth-1 stub, `join(toolsDir, "<tool>")`, which honors the override chain
(a fork's `tools/fork/<tool>` wins, exactly as for users). One exception: the
repo-get dispatcher family (`git-repo`) invokes its same-layer source,
`join(toolsDir, "ts", "repo-get.ts")`, preserving the same-directory
dispatch contract. External CLIs (`git`, `node`, `dotnet`, …) keep PATH
invocation — the rule covers devenv tools only. The
`sibling-dispatch.test.ts` suite enforces both halves: no devenv tool is
spawned by bare name, and every constructed stub path resolves to a real
file.

A fourth folder, `tools/internal/`, is **not** part of that override chain:
it holds machinery scripts that the devenv or githook machinery invokes —
scripts a user would generally never run by hand (lifecycle event entry
points `_on_*.sh`, the `prepare-commit-msg` githook backing script, the
CI commit-message checker, the devcontainer autoApprove carrier
generator, each a thin shim over a TypeScript body). Internal scripts get no depth-1 stub, are not
on `PATH`, are excluded from the `tools/*` gitignore whitelist via
`!tools/internal/`, and are not overridden by `tools/fork/` or
`tools/custom/`. See
[Additional Tooling — Internal machinery scripts](./Additional-Tooling.md#internal-machinery-scripts-toolsinternal).

## The local debug loop (the debug-* family)

Local service debugging is a config-level rewire plus a port contract:

- `debug-sync-services-config <app>` — clones the app's services config repo
  into `.debug/services-config/<app>`. The synced `debug/client.rest.json`
  points every service at the cluster; the committed port list is kept beside
  it as `client.rest.json.orig`.
- `debug-point-services <service>...` — the redirect. The argv is the
  COMPLETE desired set: named services point at their localhost address in the
  synced `debug/client.rest.json`, every other service at the cluster. A
  service is named by its `Endpoints` key (`reqord.audit`), its repo name
  (`service.reqord.audit`), or any unambiguous substring (bare `audit`;
  ambiguous partials refuse with the candidates). `reset` points everything at
  the cluster again; `status` lists every service's port, where it points and
  whether something listens. `ENV_NAME=debug` chassis processes read the config
  at process start and cache per key — rewire before (re)starting the
  debugger, and pass the debugger `PORT=<port>` (the chassis binds the `PORT`
  env var).
- The active app is whichever folder the shared `default.env`'s
  `CONFIG_FOLDER` line resolves to (switch with `debug-use-config`); the tool
  derives the app from the synced `info.txt`, so app switching and redirecting
  stay one mechanism. The traffic-level complement (in-cluster → local
  interception) is `kube-intercept` — a different layer, documented in the
  gitops repo.

### What devenv expects of a services config repo

- **Name:** the `[debug]` section's `config_repo_template` in `devenv.config`
  (`{app}` placeholder; default `config.{app}.services`). Repo names are never
  hardcoded; this template is the fork customization point.
- **One folder per environment**, holding the services' JSON config files.
- **`local/client.rest.json`**: an `Endpoints` object mapping every service's
  key to its address on the cluster.
- **`debug/client.rest.json`**: an `Endpoints` object listing the **same
  services**, each at `http://localhost:<port>/`. This is the one list of debug
  ports; the port is what the service binds when you debug it, so its
  `launchSettings.json` carries the same value.

`debug-point-services` refuses a repo whose two lists name different services
or whose debug address is not localhost, and a sync of such a repo replaces
nothing. A repo without a `debug/client.rest.json` syncs as it is.

## Repo template sync (`.repo/update-config.json`)

Repos created from a type-template carry a `.repo/` folder whose
`update.sh` synchronizes boilerplate (the files in
`update-manifest.json`) from the template repo named by
`update-config.json`'s `template_repo` — resolved from the devenv repo
cache (`repo-cache-update`). Two rules keep that pointer correct:

- **Instances point at their type-template** (`agent.*` → `template.agent`,
  `tool.*` → `template.tool`, …) — the template named in the repo type's
  `template:` key in `tools/config/repo-types.yaml`.
- **Type-templates self-point** (`template.agent` → `template.agent`,
  `template.tool` → `template.tool`, …): the manifest sync copies
  `update-config.json` itself into the target, so a template pointing at
  another template would revert every instance's stamp on each sync —
  self-pointing is what makes verbatim copy and the creation stamp agree.

`repo-create` stamps `template_repo` at creation (after cloning, before the
post-creation commit), so a freshly created repo carries the right pointer
even when its template's own value was copied verbatim. The stamp is a skip,
never an error, for types without a template or clones without `.repo/`.

## Command descriptors (caution tiers)

Each tool provider declares the nature and caution of the commands it
provides, where the knowledge lives — the people who wrote a command know
whether it deletes things. Same schema, three YAML layer files plus the
per-repo manifest layer — the file names carry the provenance:

- [`tools/config/org-command-descriptors.yaml`](../tools/config/org-command-descriptors.yaml)
  (org layer) — **this organization's standards**: org-specific commands
  (the `az` class upstream has never seen) and full-replacement overrides
  of builtin/curated rulings ("different standards" — the org is the
  deployment authority). Fork-stable, blank by default upstream; resolves
  first.
- [`tools/config/builtin-command-descriptors.yaml`](../tools/config/builtin-command-descriptors.yaml)
  (builtin layer) — **exactly the depth-1 executables this repo's `tools/`
  tree ships**, self-description ("builtin" = ships with the repo). Org
  tool repos never appear here — they declare their own executables in
  their `.devenv/manifest.yaml`; a fork's file describes whatever that
  fork ships.
- [`tools/config/curated-command-descriptors.yaml`](../tools/config/curated-command-descriptors.yaml)
  (curated layer) — the machine's command surface (`git`, `gh`, `kubectl`,
  `curl`, toolchains, …): org judgment over commands devenv did not
  author ("curated" = judged, not authored). Census-bounded to what the
  bootstrap actually installs; the census-gap loop is the growth mechanism.

Resolution order **org → builtin → curated → repo manifests**, first-match
wins. The org layer outranks provider self-description (org policy over
upstream's — the deployment authority sets different standards), and a
repo manifest can never shadow any workspace layer (the PATH-rule
analogy: a repo tool never shadows a devenv tool; colliding manifest
entries are inert and surfaced by `command-tier --list`). Org entries are
full replacements — no field merge with the shadowed declaration: the org
file reads as the complete statement of the org's standard for that
command, and every override is visible at lookup (`source: org` — a
default was shadowed).

The provenance difference is deliberate and marked by the file itself:
builtin entries are self-description, curated and org entries are
judgment — consumers weight them differently (the review bar for curated
read-only auto-allow lives in the curated file's PRs; the org layer's
review bar is the fork's own PRs on the fork-stable file).

Vocabulary — the **command-vs-caller caution vocabulary**, one across both
layers; each word answers exactly one question. The three base tiers
answer *what the call does*: `read-only` (no side effects outside the
caller's environment), `mutating` (changes world state), `destructive`
(deletes or overwrites state; explicit confirmation required).
`restricted` answers *who may call*: only sessions of the named skills
(the `restricted-to:` license — a fine command, a gated caller; a
restricted entry that names no skill is licensed to none, so every skill
asks the user's permission first; an empty list is schema-invalid).
`prohibited` answers *whether the command is available at
all*, and its optional `route:` names the sanctioned substitute for the
job — "X is closed, the job is doable via Y"; the routed command may
itself be restricted (the substitution chain: raw `git` commit forms →
`route: repo-commit` → `restricted-to: [devenv-commit, devenv-open-pr, devenv-delegate]`). No route means
no agent path exists: hand the job to a human.

This is a **caution vocabulary carrying coarse policy, not a permission
system** — the data informs the agent (and the generated harness
surfaces); judgment — environment-class escalation, unknown-command
pattern-judging — stays in the skill's prose rules. A human terminal is
unrestricted: the tiers route agents, they do not grade danger for humans.

**The declared tier is the ceiling** — the worst state the command reaches
without a built-in guard, safe-by-default. Where a flag provably demotes a
specific invocation (`--dry-run`), the descriptor lists it under
`read-only-forms`; consumers demote only on a provider-declared form, never
the reverse. Multi-verb executables are avoided by idiom (one verb per
executable — `kube-pod-restart` and `kube-pod-delete` are separate tools);
where a tool genuinely carries subcommands (the `srs` CLI), the tool repo's
manifest declares per-subcommand.

**The read grammar of a prohibited command.** A curated or org entry whose
tier is `prohibited` keeps the command closed and opens its reads through
`read-only-forms`, matched against the arguments after the command name. A
form is a sequence of words: literal subcommand words (`stash list`,
`issue view`), required flags (`--get`), optional flags in brackets (`[-v]`, or `[-<n>]` for a count such as `-6`),
`<arg>` for exactly one further positional, and a final `...` for any number
of them. A form made only of literal words is **open**: those words demote
whatever follows. Any other form is **closed**: every flag after the
subcommand must be one the form lists, every required flag must be present,
and further positionals are accepted only as the form says. Use a closed form
whenever the subcommand can also write — `git branch NAME` creates,
`git remote -v add x y` mutates, a bare `git apply` applies standard input —
so a flag or a position that changes what the command does is never admitted
by omission. Where a positional can change the mode of the command, the form
carries a required flag that proves the read mode; where it cannot, the form may
take positionals with only optional flags. A form starts with a subcommand word,
or is only a flag (`--version`): that one matches a call with the flag and nothing
else, so `git --version push` stays closed. A malformed form makes its entry invalid. The full syntax is in the
header of `tools/config/curated-command-descriptors.yaml`.

**Per-form tiers.** An entry may carry a `forms:` list when one command needs a
different answer per subcommand. Each item names a `form` in the grammar above and
the `tier` of an invocation that matches it; a `prohibited` form also carries its own
`route:` and an optional `grantable: true`. The most specific matching form answers
(more literal words first, then a closed form over an open one, then the order
written); when none matches, the entry's own tier answers. `az` is the shipped
example: the entry is `mutating`, and its `pipelines`, `repos`, `boards` and `devops`
forms are `prohibited`, each routed to the wrapper family that covers it, so `az vm list` keeps
the mutating judgment lane while `az pipelines runs list` is refused with the route.
`read-only-forms` stays as shorthand for forms with the tier `read-only`; a form never
inherits a route or `grantable` from its entry. A `prohibited` form with no route may carry a
`reason:` saying why no tool covers it; the refusal states it after the no-substitute text
(`kubectl patch` does), and a form never has both a route and a reason. `grantable` is opt-in and sits on a
`prohibited` entry or form: it records that a grant may open the command, and a
prohibited command that does not say so is not grantable (`git` says
`grantable: false` outright). Forms are validated like the rest of the entry: an unknown
key, a form with no tier, a `route`, `reason` or `grantable` on a form that is not `prohibited`, a
form that does not parse, or any forms on a `restricted` or `destructive` entry (those
never demote) make the entry invalid, so a lookup of it fails instead of answering.
`command-tier` prints the refusing form and `grantable` or `not grantable` after a
prohibited answer. The tier snapshot carries `forms` and `grantable`.

A `prohibited` form may be **flag-only**: required flags and no subcommand word
(`--self-approve`, `--reset-always-on`). It matches a call that carries every one of
those flags anywhere, before or after the subcommand (`--flag=value` counts as
`--flag`; words after `--` are not flags). In a `forms:` list only a `prohibited` form
may be flag-only. The refusing form names the unit, and a flag word is part of a unit
(`devenv-guard-grant pr-merge --self-approve`, which reads every word after the first
non-option word as the unit). `pr-merge --self-approve` and `lint-skills
--reset-always-on` are the shipped examples: the tools stay open for every other use, and
the flag is refused unless the user grants it; a flag built at run time is not seen
(`A=--self-approve; pr-merge $A`), as a program name built at run time is not. An entry
declares at most one flag-only form. A read-only tool that refuses a flag this
way leaves the bare-name auto-approve entry for an anchored one that approves the name
with any arguments except the flag.

Coverage is **enforced** by
`tools/tests/ts/command-descriptors.test.ts`: every depth-1 executable in
`tools/` must have a declaration, and every declaration must match a shipped
executable — an undeclared command is a merge-blocking gap, and an unknown
name at lookup time is an explicit "unknown", never a silent default tier.
**Adding a tool? Add its descriptor in the same change.**

**Discovery fields of a builtin entry.** `summary` is required: one line saying
what the tool is *for*, so an agent can find the tool that does a job
(`command-tier NAME` prints it). It is not the call shape, which the tool's own
`--help` owns (the `--help` contract above, tested), and not the caution
rationale, which stays in `note`. `bare-call: mutating` is the one optional
exception to a rule every tool follows: **a tool called with no arguments
prints usage and does nothing else.** A tool whose bare call does its real work
(for example `git-update`, which fetches and pulls) declares the exception in
its descriptor, so an agent that reads the entry knows never to probe it bare.
It is reviewed data, confirmed by reading the tool's source: the `--help` test
never runs a tool bare, so it cannot verify the declaration, and a new tool
prints usage when called bare unless it declares otherwise. Renaming such a
tool to require an explicit verb is a separate change.

Consumers: `command-tier NAME` (the universal tier oracle — resolves a command's tier wherever it is declared: devenv's own commands first, then the cloned repos' `.devenv/manifest.yaml` layer, subcommand-aware for multi-verb executables such as `srs`; `command-tier NAME -- ARGS` resolves the effective tier for a concrete invocation; `--list` prints every layer, and a builtin tool's row ends with its one-line `summary`, so it is also the roster of what each tool is for) and `lib/domain/command-descriptors.ts` (`resolveTier`, `commandTier`, `effectiveTier`, `allCommandDescriptors`; it reads and merges the descriptor layers and picks the answering layer) with `lib/domain/tier-resolve.ts` (the one resolver: given the answering entry, its layer and an invocation it returns the tier, route and license; it imports nothing and reads no file, so the command guard resolves through the same function over the tier snapshot, which carries the manifest layer too; in that layer a subcommand is a one-word form and may demote below a destructive or restricted executable) and `lib/domain/repo-manifests.ts` (the manifest reader). Precedence mirrors the devenvrc PATH rule: a repo tool never shadows a devenv tool of the same name. A tier answer changes with what is cloned — correct by construction, since only cloned tools can run. An unmanifested extension command is an explicit unknown (the pattern-judgment lane) and a census-gap signal. The operate skill consumes the oracle through `ops-orient`, which reads both layers and the `[ops]` config to emit the toolbox map. The operate skill's execution-plan lane also consumes the oracle through `tier-gate` (`check` / `delta` / `state` over `lib/domain/tier-gate.ts` + `lib/domain/run-ledger.ts`): its plan-approval gate classifies planned actions against the destructive/restricted/prohibited tiers — one danger vocabulary, no second definition — and diffs a proposed plan against a run ledger's approved set (the re-gate delta: benign edits never re-gate; new dangerous actions and changed args on gated commands do). `tier-gate` is read-only by design; the writing session owns the run-ledger file.

**`devenv-guard-grant` output and exit codes.** `devenv-guard-grant UNIT [DURATION]` is the user's
tool for opening one prohibited, grantable command or form of the command guard
for a bounded time (`30m`, `2h`, `90s`; default thirty minutes, at most four
hours). It refuses without a terminal and writes only after the unit is typed
back at the prompt. `--list` shows the grants in force and `--revoke UNIT`
removes one; neither needs a terminal. A grant success prints `granted: UNIT
until <time>`. Exit codes: `0` done; `1` refused, nothing written (no terminal,
not confirmed, the unit is undeclared, not prohibited, not a declared form or not
grantable); `2` usage (an unknown option, a missing unit, an unreadable duration
or one over the ceiling). The unit is resolved through the same resolver the guard
answers through, so a form grant is checked against the same `forms` data.

**`devenv-guard-unlisted` output and exit codes.** `devenv-guard-unlisted allow|deny|status` is the
user's tool for the command guard's unlisted-command setting: what happens to a
program no command descriptor describes (`allow` runs it and logs it, the default;
`deny` refuses it by name as a grantable unit). `allow` and `deny` refuse without a
terminal and write only after the new word is typed back at the prompt; the setting
is one word in `<config home>/devenv/guard-unlisted`, written atomically. `status`
needs no terminal and prints the setting and the file path, naming the repair when
the file is invalid (an invalid file counts as deny). A change prints `unlisted
programs: WORD`. Exit codes: `0` done; `1` refused, nothing written (no terminal,
not confirmed, or the file could not be written); `2` usage (no word, more than one
word or an unknown word). The guard refuses every agent call to the tool and every
write to its file, the same way it does for `devenv-guard-grant`.

**`command-tier` output and exit codes.** A resolved command prints
`tier<TAB>source<TAB>matched`, followed by a `license` or `route` column when the
tier carries one and a trailing `egress` column when the command carries network
data flow. Exit codes: `0` resolved; `1` undeclared (the pattern-judgment lane,
never a default tier); `2` misuse; `6` a declaration layer or entry could not be
read. The `6` case is distinct from `1` on purpose: an unparseable file, an entry
whose tier word is outside the vocabulary, or an entry with a malformed field is a
reader fault, and a lookup never falls through a broken layer to a lower one (a
broken org override of `git` must not resolve through the curated entry). A broken
entry fails only its own name; a broken file fails every lookup that reaches it.
An absent org file is an empty layer, not a failure. A read-only form match skips
the value of every declared `valueFlags` entry, so a flag's value never reads as
the subcommand (`git -c log push` is `push`; `gh -R owner/repo issue view` is
`issue view`).

**How the layers fit together, end to end:** the four declaration layers
feed the command surfaces — `command-tier` (any session: "what tier is
this command?"), `ops-orient` (the operate skill's accelerator: "what is
my full toolbox and where is it declared?"), and `tier-gate` (the
operate skill's execution-plan lane: "which planned actions are
dangerous, and what changed since approval?"). The `tier-gate` gate
reuses the same oracle answers — it never re-classifies: its gated set
is exactly the oracle's destructive/restricted/prohibited resolutions,
its re-gate delta compares canonical action keys against the run
ledger's approved set, and its unknown handling is the same
census-gap stop. `ops-orient` reads the same
`[org]/builtin/curated` files plus the cloned repos' `.devenv/manifest.yaml`
entries and the `[ops]` config keys in `devenv.config` (the memory repo
location, future keys as they land), and emits one map: every command the
session can reach, its tier, its source layer, and the operate-specific
pointers (registry, memory homes). The `[ops]` config and the descriptor
layers are deliberately separate — config holds *where* (repos, paths),
descriptors hold *what* (tier, route, license) — so a fork can move the
memory repo without re-ruling a single command. The skill's intake runs
`ops-orient` first; the tier oracle is consulted per command thereafter
(unknown is a stop, never a default).

## Library catalog

The TypeScript module catalog above is the library catalog: import what you
use from `tools/lib/`. The two modules every tool reaches for first:

| Module | Provides |
|---|---|
| `lib/core/logging.ts` | `logDebug`, `logInfo`, `logWarn`, `logError`, `logFatal`, `logSuccess`, `setLogLevel`, `errorMessage` |
| `lib/core/args.ts` | `invalidArgs` (log, hint, exit 2), `requireOptionValue`, `requireString`, `requireEnv`, `requireFile`, `requireDirectory` |
| `lib/core/body-source.ts` | `resolveBodySource` — the shared resolver for tools that accept markdown/text bodies |
| `lib/core/commands.ts` | `commandAvailable`, `requireCommand`, `requireCommandOrExit` for external CLIs |

The bash libraries under `tools/lib/` are the bootstrap allowlist described
under [The bash that remains](#the-bash-that-remains); a tool never sources them.

## Exit-code contract (suite-wide)

Use the constants from `tools/lib/core/exit-codes.ts`. Never invent numbers.
The exported names are `EXIT_SUCCESS`, `EXIT_GENERAL_ERROR`, `EXIT_MISUSE`,
`EXIT_CONFLICT`, `EXIT_API_FAILURE` and `EXIT_AMBIGUITY`.

| Constant | Value | Use for |
|---|---|---|
| `EXIT_SUCCESS` | 0 | Success (a literal `0` is fine) |
| `EXIT_GENERAL_ERROR` | 1 | Anything that failed and isn't classified below |
| `EXIT_MISUSE` | 2 | Invalid arguments, unknown options, missing flag values, bad usage |
| `EXIT_CONFLICT` | 3 | Duplicate/ambiguous match where exactly one was required |
| `EXIT_API_FAILURE` | 4 | Provider/API operation failed, or the target was not found |
| `EXIT_AMBIGUITY` | 5 | Multiple equally valid candidates and no default (a tool-local convention, used by `issue-artifact-select`) |

Rules:

- Semantic intent wins over historical numbers. "Issue not found" is **4**, not
  1, even if the script historically exited 1.
- Usage/help errors ("missing value for -f", "unknown option", "PR number is
  required") are **2**.
- Validate every argument and option value before the first mutation or
  provider call; a bad value exits 2, never 0 and never 1.
- Document the codes your tool actually uses in its usage text.

## Argument parsing: the CLI contract

Every tool in `tools/ts` follows one contract, enforced by
`tools/tests/ts/cli-contract-sweep.test.ts` (source checks for every tool, plus
a `--help` probe for tools with no host-affecting calls):

- **One parse through `toolCli`** (`tools/lib/core/cli.ts`), strictly: no
  `strict: false`. `-h/--help`, `-v/--version`, `-V/--verbose`, `-n/--dry-run`
  and `--devenv` come from the house table; a tool advertises only the house
  flags it honors (`usageCommonFlags({ noDryRun, noDevenv })`).
- **An unknown flag is misuse**: exit 2, decided before any provider call or
  mutation, with stdout left empty (the sweep asserts this for every probed
  tool). New and changed tools print the standard
  "Use --help for usage information" hint on stderr; the parse-errors test
  (`tools/tests/ts/cli-contract-parse-errors.test.ts`) pins the exact hint for
  `tooling-create-script`, `install-extras` and `issue-types`, and holds the
  other tools it lists (`debug-sync-services-config`, `terraform-plan`,
  `devenv-desktop-menu-add-folder`, `devenv-desktop-menu-add-shortcut`,
  `config-read`, `devenv-memory-watch`, `pr-get-merge-link`,
  `pr-get-review-link`, `issue-comment-list`, `cs-dependencies-trace`,
  `artifacts-list`, `repo-update-config`, `repo-reset-merge-config`) to exit 2
  with a `--help` mention on stderr. Other tools follow the same convention but
  are not individually enforced; a runtime failure such as a missing config
  file keeps its own exit code.
  The single documented exception is `git-wip-recover`, which keeps the exit 1
  its predecessor used for an unknown option.
- **`--help` and `--version` exit 0 with output on stdout** and need neither
  network, credentials nor a configured workspace. Nothing — provider
  authentication, capability checks, config reads, banners, spawned host
  commands — runs at module load before
  arguments are parsed and help is handled (the sweep scans every tool's
  module-load code for spawns and output before the `toolCli` call);
  authenticate on the main path, after parsing.
- **Repeatable flags** are declared `multiple: true`; a flag documented as
  repeatable that keeps only its last value is a defect.
- **Forwarders** (a tool that passes the rest of its argv to a child command:
  `kube-pod-exec`, `kube-logs`, `git-graph`, ...) parse only their own leading
  options and stop at the first command word, using
  `tools/lib/core/forward-argv.ts`; everything after is forwarded unread, and a
  leading `--` ends option scanning. A forwarded `-n` or `-h` is never the
  tool's own flag. The pod-addressed kube forwarders (`kube-logs`,
  `kube-pod-exec`, `kube-pod-console`) additionally accept their own
  `-n/--namespace` (`-n NS`, `-nNS`, `--namespace NS`, `--namespace=NS`) after
  the pod word and before the command; the command's own `-n` stays the
  command's.
- A message or title that begins with `-` is passed as `--opt=-value` (or via
  `--body-file`): strict parsing refuses a separated dash-led value
  (`--body "- item"`) as ambiguous with exit 2. Positional message words that
  begin with `-` need `--` first (`git-wip -- -n note`).
- **Empty option values are misuse.** A mutating tool refuses `--opt ""`
  (typically an unset shell variable) with exit 2 before its first mutation:
  `toolCli({ rejectEmptyValues: true })` for the issue and PR mutators, and
  `requireString` where a tool reads a string option itself (`git-wip`,
  `pipelines-status`). The sweep probes `--opt ""` on every tool that sets
  `rejectEmptyValues`. Tools that have not adopted it yet treat an empty value
  as the option being absent.

## JSON output contract

Tools emitting JSON follow gh's shapes: `--pretty` (or a pretty default)
prints two-space-indented `JSON.stringify(v, null, 2)` for a whole record or
a records array; compact `JSON.stringify(v)` stays for one-object-per-line
(NDJSON) streams, `--jq` projections, and summaries a script consumes —
anything a consumer splits on newlines or parses positionally must not
change shape. Choose per surface: human reading gets pretty, machine
piping keeps its contract.

## Body/stdin input

If your tool accepts a markdown/text body:

- Import `resolveBodySource` from `tools/lib/core/body-source.ts`; never bare-`cat` stdin and never hand-roll the resolution.
- Flags: `--body TEXT | --body-file FILE` (`-` = stdin); with no flag and a
  piped stdin, auto-read; with no flag and a TTY, either offer an interactive
  picker or error — never hang.
- Empty or whitespace-only stdin is a hard error ("Refusing empty stdin body").
  Don't hand-roll this; the lib does it.

## Repo targeting (provider-seamed tools)

Repo targeting resolves through the provider layer (explicit `--repo` →
`DEVENV_REPO` → provider-specific repo env, if the active provider defines one
→ configured org + cwd basename). `DEVENV_REPO` is the only repo-targeting
environment variable. Org identity comes from `providerOrgGet` (config
`[organization] org` → seed); a provider module owns the equivalent chain for
its backend.

- Use `providerRepoTarget` (`lib/providers/provider-core.ts`) — it resolves
  the target and runs the devenv-repo safety gate; explicit `--repo` wins
  over `DEVENV_REPO`.
- Do not hand-roll repo/org resolution chains; five historical idioms
  existed and were consolidated for exactly this reason. `GH_REPO` is
  provider-owned transport state — scripts never read or write it.

## Temp files and cleanup

- Create scratch directories with `mkdtemp` (`node:fs`) and remove them in a
  `finally` block, so an early return or a thrown error still cleans up.
- Happy-path removal alone is not cleanup; early exits leak.

## Logging and error handling

All logging comes from `tools/lib/core/logging.ts` — never define your own
logger. Output is `[YYYY-MM-DD HH:MM:SS] LEVEL: message` on stderr, with the
level right-padded; colors stay off when stderr is not a TTY (`NO_COLOR` is
honored).

| Function | Level | Use for |
|----------|-------|---------|
| `logDebug` | DEBUG | Troubleshooting detail; shown only with `-V/--verbose` (which calls `setLogLevel(LOG_LEVEL_DEBUG)`) |
| `logInfo` | INFO | Normal operational messages |
| `logSuccess` | SUCCESS | Completion messages (same threshold as INFO) |
| `logWarn` | WARN | Recoverable issues |
| `logError` | ERROR | Handled failures |
| `logFatal` | FATAL | Unrecoverable errors; logs only — the caller exits |

```ts
logDebug(`Found ${count} items to process`);
logInfo(`Processing repository: ${repoName}`);
logError("Failed to connect to the provider");
return EXIT_API_FAILURE;
```

Conventions:

- **Provide context**: `logInfo(`Processing repo: ${repo} (${count} files)`)`,
  not `logInfo("Processing")`.
- **One exit decision point**: helpers throw or return a result; `main` turns
  it into an exit code. `invalidArgs` (`lib/core/args.ts`) is the one helper
  that logs and exits 2 itself, for usage errors.
- **Report an error message** with `errorMessage(err)`, not `String(err)`.

## Interactive tools

- Prompts and pickers go through `tools/lib/ui` (clack). Declare a non-TTY
  fallback with `isInteractive()` and degrade with a clear error rather than
  hanging.
- Dry-run flags: `-n/--dry-run` comes from `toolCli`; a tool whose own flag
  needs the `-n` short passes `noDryRun`.

## Testing requirements

TypeScript tools get vitest coverage at `tools/tests/ts/<name>.test.ts`:

- Unit tests for lib modules alongside behavioral tests that spawn the tool
  and assert on status/output (black-box pattern — see `family-repos.test.ts`).
  Spawn `tools/ts/<name>.ts` through `runTool` or `toolScript` from
  `tools/tests/ts/harness/`, never through the generated depth-1 stubs, which
  do not exist in a clean checkout.
- Exit-code assertions for each error class the tool emits.
- At least one behavioral `--help` assertion (exit 0, usage on stdout).
- Stub external CLIs on `PATH` with `stubCli`, `stubGh` and `stubGit`, and
  never call a live provider from a test: the regular run is hermetic and a
  canary fails any test that reaches a backend (see
  [tools/tests/README.md](../tools/tests/README.md)).
- Tests must pass with `DEVENV_REPO`, `GH_REPO`, `DEVENV_ROOT` and
  `DEVENV_TOOLS` either set or unset — stub the environment, don't depend on it.

Run everything: `bash tools/tests/run-devenv-tests.sh` (or `pnpm test`; from a
clean environment: `env -u DEVENV_REPO -u GH_REPO ...`).

## Static analysis

Four gates run in the pre-commit hook (when `tools/` or `.devcontainer/`
changes) and in CI, and all must pass with zero findings:

- `tsc --noEmit` (`pnpm typecheck`) — the strict type gate.
- `eslint tools` (`pnpm lint:ts`) — unused code, strip-only syntax rules, and
  the type-aware `no-floating-promises` / `no-misused-promises` rules: an
  unawaited async provider check (`authStatusOk`) tests a Promise, which is
  always truthy, so the gate it guards can never fire.
- `lint-scripts` — shellcheck over the remaining bash; fix errors and do not
  add disables without a comment explaining why.
- The vitest suite (`bash tools/tests/run-devenv-tests.sh`).

To skip all pre-commit checks (markdown lint, the four gates above and
`lint-skills`) for a commit, set `DEVENV_GIT_DISABLE_CHECKS` to `1`, `true`,
`yes` or `on` (case-insensitive), for example
`DEVENV_GIT_DISABLE_CHECKS=1 git commit ...`. Unset, empty, `0` and `false`
leave the checks on. The WIP gate and the `commit-msg` checks still run, and CI
runs the gates regardless.

TypeScript tools execute natively under node, so every job that runs a tool
needs Node 24.18 or newer (`engines` in `package.json`; CI pins `24.18.0`,
kept in lockstep with `NODE_VERSION` in `.devcontainer/tool-versions.bash`).

## Always-on size ratchet

Text that every AI session loads before any skill runs costs context in every
session, and it grows whenever a rule is tightened after an incident. The
ratchet stops that growth: four components each have a committed byte
ceiling, and `lint-skills` (code SK013, in the pre-commit hook and in CI) fails
a change that pushes one over its ceiling.

| Component | Counted as |
|---|---|
| `instructions` | the size of `copilot/copilot-instructions.md` (the invariants) |
| `rules` | the effective rules text: the provided `copilot/copilot-rules.md` plus the committed fork overlay `copilot/fork/rules.md`, as the composition function produces it. The machine-local layer is not counted, because the lint cannot see other machines. A missing rules file measures 0 bytes |
| `agents` | the size of `AGENTS.md` |
| `skill-descriptions` | the summed size of every skill's `description:` frontmatter entry: the line plus any continuation lines of a folded block |

The ceilings live in `tools/config/always-on-baseline.json`, in bytes, together
with the reason for the latest reset. `lint-skills` takes the repository root
from its own location, so each repository, including each fork, is measured
against its own baseline. A repository with no baseline file gets a warning, not
a failure.

Because a bare `lint-skills` scans the checkout the tool lives in, it can differ
from the repository the shell is in (for example the workspace-root checkout
while editing a clone under `repos/`). Every run prints the root it scanned, and
a bare run from a different skills repository warns on stderr (the exit status
is unchanged). To check the repository you are working in, run `lint-skills .`
from its root.

When SK013 fails, first move the new text into the skill that needs it. When the
growth is deliberate, reset the ceilings on purpose:

```bash
lint-skills --reset-always-on --reason "<why>"
```

The reset sets every ceiling to its measured size and runs no other check.
Lowering a ceiling is free and needs no reason. Raising one, or creating the
file, is refused without `--reason`, and the reason is recorded in the file. A
fork that customizes the instructions re-runs the reset after syncing from
upstream.

Every normal `lint-skills` run also prints the markdown total of the skills tree
as one informational line, and the combined size of the instructions and the
rules (what a session loads from the two files) as another. Neither is a ceiling
and neither fails.

A component absent from an existing baseline file counts as ceiling 0 at its
default path, so adding one (as `rules` was added) is a raise that needs
`--reason`, not an invalid file; `--reset-always-on` otherwise resets each
component independently.

### Splitting the instructions: the placement test

The instructions are split into invariants (`copilot/copilot-instructions.md`)
and rules (`copilot/copilot-rules.md`, id-headed blocks); see
[Bootstrap-Customization.md](Bootstrap-Customization.md#the-composed-instructions-instructions-compose)
for how they are composed. Each paragraph is placed by two questions:

1. *Is it true of the machinery, for every fork that keeps the tools, hooks and
   skills?* Then it is an invariant.
2. *Could the machinery go on, unchanged, with the paragraph deleted and nothing
   kept depending on the agent having been told?* Then it is a rule.

Four refinements: a mixed paragraph is split with its wording unchanged;
enforcement by a tool does not pin a policy to the invariants; a tie is a rule;
paragraphs that cite each other (such as the git prohibition, its carve-outs and
the commit-wrapper governance paragraph) stay in one block. Fork overlay rules
are checked for structure only, never against the test.

### SK014: the rules layout

`lint-skills` also checks the rules files (code SK014). The provided rules file
and the committed fork overlay must parse as id-headed blocks: lower-case
hyphenated ids, unique within a file, no text outside blocks, no empty bodies.
Overlay verbs resolve as the composition function resolves them, so a collision
(a plain heading for an id that already exists) or a stale override or remove (an
id that does not exist) fails the lint just as it fails the compose step. A rules
file is read only at `copilot/copilot-rules.md`, `copilot/fork/rules.md`
(committed) and `copilot/custom/rules.md` (machine-local, gitignored); one
anywhere else under `copilot/` is a failure.

### SK015: worker kinds

`lint-skills` checks that every skill has a row in the "Worker kinds" table of
the skills registry (code SK015): `attended` or `unattended`, `documents` or
`code`, bulk `yes` or `no`, and what the result is and where it goes.
`agent-start` reads the same table through the same parser
(`tools/lib/domain/agents/worker-kinds.ts`) to decide which launch rules apply
to a worker. A skill that is missing from the table would be handled as
attended and code-changing, so a new skill fails the lint until it is
classified.

## Agent markers

A `TODO:DEVENV` marker belongs to a plan: it carries a "remove when" condition
and is gone once its plan completes. A deliberate limit that ships and stays, such
as a linear scan that is fine under a thousand rows, has no plan, so it gets its
own marker, addressed to the agent that reads the file:
`AGENT(shortcut): <the limit> — upgrade when <trigger>`.

| Rule | Detail |
|---|---|
| Where it goes | Inside a comment in any language: `//`, `#`, `--`, or `<!-- -->` |
| Kinds | Only `shortcut` is defined. The parenthesized slot is reserved for later kinds, and an unknown kind is reported as malformed. |
| Required parts | A non-empty limit, a dash (em dash, en dash or hyphens) set off by spaces, and `upgrade when` followed by a trigger. A missing trigger or an empty limit is malformed. |
| Shape | One line. `upgrade when` is case-insensitive. |
| Scope | The marker must start the comment text. Prose, inline code and quoted examples that merely mention it are ignored. |

Find them with `devenv-marker-check --agent-report [PATH...]`. It lists each
marker as `file:line:text`, tags the malformed ones `[malformed: reason]` with a
warning, and always exits 0. It skips `copilot/` (documentation examples live
there) unless `--include-copilot` is given. It is a finder, not a gate: an agent
marker never fails the default marker check.

## Common mistakes this guide exists to prevent

- Capturing a helper's stdout when it returns its result another way — pick
  one channel, document it, test it.
- `--help` broken because argument validation or authentication runs before
  help is handled.
- A flag documented as repeatable but declared without `multiple: true`, so
  only the last value is kept.
- Reading stdin on a TTY (interactive hang) instead of using
  `resolveBodySource`.
- A bare exit code of `1` for not-found or invalid arguments, defeating
  programmatic use.
- A floating promise: an `async` call that is not awaited, so its failure is
  lost and the process exits 0.
- Spawning a devenv tool by bare name instead of an exact path under the tools
  root.
