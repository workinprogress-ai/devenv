# Command Guard

The command guard is a hook that looks at each terminal command an AI session is about
to run and refuses the ones that break a workspace rule, such as raw `git` mutations or
direct provider CLI calls. It catches accidents. It is not a security boundary: a
determined session can route around it, and commands hidden inside heredocs or scripts
are not visible to it.

**When the guard is unsure, it lets the command through.** It refuses only what it can plainly read:
a prohibited command, a write to a protected path, or a run of the guard's own tools. A false stop
costs more than an odd spelling that slips past. A fault in the guard itself is different: a
missing command table, an invalid policy or unreadable hook input refuses every command.

Behind the hook stands a second check, the [command stand-ins](#the-command-stand-ins), which see a
program's real arguments when it starts instead of reading the command's text.

This page is the I/O contract of the guard engine: what it reads from the host, what it
must write back, and how it must fail. The policy it enforces is data and is documented
separately; this contract does not change when the policy does.

## Why one engine must serve several hosts

Three runtimes call the same kind of hook and disagree on the details. The table is
measured, not taken from vendor documentation: the GitHub documentation was wrong for the
shared Copilot runtime, so these results define the contract.

| | Claude Code CLI | Copilot Local harness | Shared Copilot runtime |
|---|---|---|---|
| Payload keys | `session_id`, `tool_name`, `tool_input`, `hook_event_name` | `session_id`, `tool_name`, `tool_input` | `sessionId`, `toolName`, `toolArgs`, no event name |
| Terminal tool | `Bash` | `run_in_terminal` | `bash` |
| JSON deny honored | yes, only the nested `hookSpecificOutput` form | yes | **no**: the JSON is ignored and the command runs |
| Hook crash (exit 1) | **fails open**: the command runs | fails closed | **fails open**: the command runs |
| Exit 2 | denies, stderr is the reason | denies, stderr is hidden behind a generic message | denies, stderr is the reason |
| Subagent calls | `agent_id` and `agent_type` on the payload | no agent fields | `agentId`, `agentType` and `parentAgentId` |

Measured in November 2026 on Claude Code CLI 2.1.330 and the VS Code Copilot runtimes of
that date. Two consequences shape everything below:

- A hook that exits 1 on a bug silently disables the guard on two of the three hosts. The
  engine therefore never exits 1.
- No single output channel works everywhere, so every deny writes all of them at once.

### The standalone Copilot CLI

The table above was measured in VS Code. The standalone Copilot CLI (the `copilot` terminal
agent) is a fourth host. Rows marked **measured** come from a live capture on Copilot CLI
1.0.120 (2026-12-05); the others come from GitHub's hooks documentation (read on 2026-12-02)
and have not been measured.

| | Copilot CLI |
|---|---|
| Event | `preToolUse` (camelCase) sends the native payload; `PreToolUse` (PascalCase) sends the Claude-compatible one |
| Payload keys | **measured:** `sessionId`, `timestamp`, `cwd`, `toolName`, `toolArgs`, `toolCallId`; `agentId`, `agentType`, `parentAgentId` on a subagent's calls. A subagent's `sessionId` is its own and `parentAgentId` is the parent's session, so anything bound to a session must follow `parentAgentId` to the root |
| Terminal tool | **measured:** `bash` (`powershell` on Windows is documented). A subagent is started through a non-terminal `task` tool call |
| `toolArgs` | **measured:** an object, `{"command": …, "description": …}`. The documentation is unsure; the engine accepts an object and a JSON string |
| JSON deny honored | the **flat** form `{"permissionDecision":"deny","permissionDecisionReason":"..."}` is the documented one; the nested `hookSpecificOutput` form is not documented for it. **Measured:** with exit 2 plus the flat JSON, the denial reason reached the model word for word |
| Exit 2 | denies, but **stderr is ignored**, so the reason reaches the model only through the flat JSON |
| Hook crash (exit 1) | **fails closed**: the call is denied ("hook errored"), the opposite of the VS Code runtimes |
| Hook script missing | **measured:** the call is denied ("a preToolUse hook errored"), so it fails closed |
| Under `--allow-all-tools` and `--yolo` | **measured:** the hook still fires and can deny (both flags) |
| Hook timeout | **fails open** (30 seconds by default): the process is killed and the call goes through |
| Hook files | every `*.json` in `~/.copilot/hooks/` (or `$COPILOT_HOME/hooks/`) and in the repo's `.github/hooks/`; read at start, so a change needs a restart |

Two consequences follow. A Copilot CLI deny that is only exit 2 with stderr blocks the
command and tells the model nothing, so the engine answers each dialect in the form its
host reads (next section). And a hook that is too slow is skipped, so the hook file sets its
own timeout well above the engine's tens of milliseconds.

## Input

The engine reads one JSON object from standard input.

- **Dialect detection.** An object with `tool_name` or `tool_input` is the snake_case
  dialect; an object with `toolName` or `toolArgs` is the camelCase dialect. Anything
  else is unrecognized.
- **Tool arguments.** In the camelCase dialect `toolArgs` is accepted both as an object
  and as a JSON-encoded string.
- **Which calls are judged.** Only terminal tools are judged: `Bash`, `run_in_terminal`
  and `bash`. The command is the string in the argument object's `command` field. Every
  other tool is allowed without inspection; file access is out of scope for this guard.
- **Subagents.** The agent fields in the table above are read for attribution only. A
  subagent's terminal calls are judged exactly like the parent's.
- **Working directory.** A `cwd` field, when the payload has one, is the directory the
  session started in. Relative paths in a command are read against it (see Where a git
  command lands); without it they cannot be resolved.

## Output

| Outcome | Exit code | Standard output | Standard error |
|---|---|---|---|
| Allow | `0` | empty | empty |
| Deny | `2` | one line of JSON (below) | the reason, as plain text |

The deny JSON is written in the form the asking host reads, chosen by the payload's dialect.
A snake_case payload (Claude Code, the Local harness) gets the nested form, written for the
`PreToolUse` event:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}
```

A camelCase payload (the Copilot CLI, the shared runtime) gets the flat form the Copilot CLI
reads; the shared runtime ignores JSON and reads exit 2 with stderr:

```json
{"permissionDecision":"deny","permissionDecisionReason":"<reason>"}
```

A payload nobody recognized, and input that is not JSON, gets both forms in one object. The
two forms are owned by the adapters (`tools/guard/adapter-claude.ts`,
`tools/guard/adapter-copilot.ts`); the engine only picks one.

The reason is the same text in both channels, so whichever one the host reads, the model
sees the same message. The reason is written as an instruction that names the allowed
route first ("use the `issue-*` / `pr-*` wrappers"), because hosts show it to the model verbatim and the
model follows it. It never contains a stack trace.

## Failure behavior

- **No path exits 1.** Claude Code and the VS Code shared runtime treat exit 1 as "the hook
  failed, run the command"; the Copilot CLI treats it as a deny. One engine serves all of
  them, so exit 1 is unreachable. A top-level handler turns every failure into a deny with exit
  code `2` and an explanation on standard error. That covers an exception, an unhandled
  promise rejection, input that is not valid JSON, an unrecognized payload, a terminal
  call without a string `command`, and a failure while writing the output.
- **A guard defect blocks tool calls.** Denying on failure is deliberate: the alternative
  is a guard that looks installed and does nothing. The price is that a bug stops the
  session it protects, which is why installation is canary-checked and removal needs no
  AI help.
- **A missing script or a `node` that cannot start is closed by the command line.** The
  installed hook is `node <engine> || exit 2`, the path quoted only when it has a character that needs it: if `node` is missing from `PATH`, older than
  the floor (23.6.0), or the engine file is gone, the shell's own failure (exit 127 or 1) becomes
  exit 2, a deny, on the hosts that would otherwise fail open. The installed command line is
  what the install canary and `devenv-guard-doctor` run, so the quoting and the suffix are tested as
  installed, with the installer's own environment: a host that starts hooks with a thinner `PATH`
  than the installer's can fail to find `node`, and the suffix then denies every terminal call
  (safe, but a visible failure). The suffix cannot help when the host cannot run a shell at all; there the outcome
  is the host's own crash behavior from the table.

## Packaging

The hook script is TypeScript that Node runs directly (type stripping, no build step):
the hook command is `node tools/guard/engine.ts`. A single script serves every host;
there is no per-host copy. Imports carry the `.ts` extension and only erasable syntax is
allowed. Every module sits in `tools/guard/`, has no dependency outside Node and two
shared library files, and loads inside the guarded path, so a broken sibling is a deny like
any other failure. The shared files are the tier resolver (`tools/lib/domain/tier-resolve.ts`,
which imports nothing) and the lock's constants (`tools/lib/domain/guard-lock-set.ts`, which
imports only `node:path`), so the path zones and the toolbox lock list the same folders and
cannot drift apart:

| File | Job |
|---|---|
| `engine.ts` | the hook entry point: payload, verdict, output, exit code |
| `parse.ts` | the shell-aware command parser |
| `tiers.ts`, `tiers.json` | the snapshot loader and the generated, local snapshot it reads |
| `rule.ts` | the shared rule types |
| `rules-tiers.ts` | the tier rule: a prohibited command is denied with its route |
| `command-check.ts` | whether one program with its arguments is prohibited now: the table, the grants, and where a git command lands; needs no parser |
| `stand-in.sh`, `stand-in-check.ts` | the command stand-ins: who started this program, and may it run |
| `scope.ts` | which repository a git command acts on, and whether it is the workspace's |
| `heredoc.ts` | what reads a heredoc, and the policy's stance toward the ones it cannot read |
| `observe.ts` | the redacted observe log |
| `policy.json`, `policy-schema.ts` | the guard's own rulings, and their validator |
| `replay-corpus.ts` | the scrub, and the corpus runner |

## Policy data

The guard's own rulings live in one data file, `tools/guard/policy.json`, validated when
it loads (`tools/guard/policy-schema.ts`). It holds **no list of commands**: what a
command is, and whether it is refused, comes from the tier snapshot (below). A section the
schema does not know, such as a leftover `provider` or `git`, is refused, because it would
otherwise be silently ignored. The sections are:

- **tiers**: the deny wording, as templates. `denyText` carries `{program}` and `{route}`;
  `denyTextNoRoute` carries `{program}` for a prohibited command with no sanctioned
  substitute. The descriptor supplies the route; the guard owns the words around it.
  Every refusal of a prohibited command follows one contract: it names what is refused
  (`program form` when a form matched), then either the sanctioned route plus the fixed
  sentence telling the agent to run `<tool> --help` for each tool the route names, or
  the statement that this form has no sanctioned substitute (no route is named). It
  always tells the agent to show the user the exact command and ask them to run it, or to
  report the gap, and it keeps the no-circumvention sentence. A refusal with no route also ends
  with the guard's own closing: stop and ask the user, in plain words, for a grant or for
  instructions; and when the user says it is granted or done, take their word for it, run the
  command again and carry on, without checking permissions, locks or grant files. The same closing ends the
  refusals of a read-only path. A grantable unit adds the
  exact `devenv-guard-grant <unit>` line for the user to run; the agent never runs it. Refusals of
  the guard's own tools and state, parse problems and heredocs keep their own wording.
- **parse**: what to do with a command the parser cannot fully read (`onProblem`, `allow` by
  default: the parts it did read are still judged, so a plain `git push` beside an unbalanced
  quote stays refused; `deny` refuses the whole command) and with a program name built at run time (`onDynamicProgram`, `allow` by
  default, so ordinary shell loops keep working).
- **scope**: where a git rule applies (see Where a git command lands).
- **heredoc**: the stance toward heredocs the guard cannot read (see Heredocs).
- **standIns**: which programs' stand-ins refuse. `refuse` is a list of program names or `"all"`; the
  others only log what they would have refused, and an empty list refuses nothing.

A malformed policy file is a deny, not a silent default (see Failure behavior).

## The command parser

Rules judge what `tools/guard/parse.ts` resolves, not the raw text. The parser has no
dependencies and understands enough shell to see through the usual wrappers: chains,
subshells, command substitutions, `bash -c` and `eval`, wrappers such as `env`, `sudo`,
`xargs` and `find -exec`, literal scripts piped into a shell, and heredoc bodies. It
tracks `cd` so a rule can tell which directory a command runs in. Nesting is limited to
eight levels; deeper than that is a parse problem, follows `onProblem`, and is not read.

## Command tiers

The guard classifies a command from the workspace's **command descriptors**, the same
declarations the tier oracle (`command-tier`) and the approval carrier use, so there is one
definition of what a command is and no second list in the guard. A descriptor gives a
command a tier; the guard acts on one of them:

| Tier | The guard |
|---|---|
| `prohibited` | **denies**, naming the sanctioned route |
| `restricted`, `mutating`, `destructive`, `read-only`, `egress` | allows |
| not declared anywhere | allows: an undeclared command is never given a default tier |

Only `prohibited` is refused here because a hook cannot tell which skill is running. The
license of a `restricted` command stays the skill's own check, and the host's approval step
stays the gate for the rest.

- **The snapshot.** The guard reads `tools/guard/tiers.json`, the resolved organization,
  built-in and curated layers plus the cloned repos' manifest layer as one data file: one
  entry per command name, from the layer that answers for it, with its tier, route,
  grantable mark, per-form tiers, license, egress mark, read-only forms and value flags,
  and a digest of the files it was built from. It is **generated** and **local**: gitignored,
  never committed, never edited. Bootstrap (the `guard-snapshot` setup step) writes it;
  a descriptor change takes effect after `node tools/internal/devenv-generate-descriptor-outputs.ts --write`;
  `repo-get`, `repo-create`, `repo-update-all` and `git-update` regenerate it on exit, so a
  new clone's manifest is picked up (`DEVENV_NO_SNAPSHOT_REFRESH=1` turns that off), and
  container start regenerates it (the `guard-snapshot` setup step in
  `.devcontainer/startup.sh`) so manifest changes present at start are live. A manual
  `git pull` is not hooked: `--check --only tier-snapshot` reports a stale snapshot. The
  guard answers through the shared resolver (`tools/lib/domain/tier-resolve.ts`), the same
  function the descriptor reader uses, proven equal to a recorded baseline over every
  declared name and invocation shape. `DEVENV_TIER_SNAPSHOT` redirects the file (a test
  seam). It redirects the guard itself: a session that can set it can point the guard at a
  snapshot of its own, so never export it in a profile or a session environment. The guard
  never encodes the layer order; it reads only the resolved result.
- **Fails closed.** A snapshot that is missing, unreadable or invalid denies every command,
  with the repair command in the text, so a guard whose data is gone cannot look installed
  and do nothing. A descriptor file the generator cannot read stops it with exit code 6
  rather than writing a partial snapshot.
- **Read forms.** A prohibited command opens its reads through `read-only-forms`: `git log`
  and `gh issue view` pass while `git push` does not. A form with only subcommand words is
  open; a form with flags or positionals is closed, so a subcommand that can also write
  (`git branch NAME`, `git remote -v add x y`, a bare `git apply`) passes only in the shapes
  that read. The syntax is in the command descriptors section of
  [Tooling-Standards](Tooling-Standards.md). A global option's value is never read as the
  subcommand: `git -c log push` is a `push`.
- **The deny text** names the program and its route, and tells the session what to do when
  the route does not cover the job. It never repeats the arguments, so a secret in a denied
  command is not echoed.
- **Raw git** is declared `prohibited` with no route, so every raw mutation gets the
  no-substitute text: show the user the exact command, or report the gap. No tool is named
  because the tools that could be (`repo-commit`, `repo-stage`, `repo-branch`) are restricted to a skill or
  the user's own step, and a session that is handed a tool name runs it. `gh` is declared
  `prohibited` with the wrapper routes and its read forms; its route also says that an
  operation no wrapper covers is a tooling gap to report, not a reason to reach for `gh api`. `az` is declared `mutating` with per-form tiers: its `devops`,
  `repos`, `boards` and `pipelines` forms are `prohibited` with a route (and grantable),
  while its cloud groups stay `mutating`. `kubectl` is `prohibited` with a route per form
  (`scale` to `kube-pod-scale`, `set image` to `kube-set-image`, `rollout restart` to
  `kube-pod-restart`, `rollout undo` to `kube-rollout-undo`, `apply`, `create` and
  `replace` to `kube-apply`, `delete pod` to `kube-pod-delete`, `delete job`, `cronjob` and
  `configmap` (and their plural and short spellings) to `kube-delete`, `cordon`, `uncordon`,
  `drain` and `taint` to `kube-node-cordon`, `kube-node-uncordon`, `kube-node-drain` and
  `kube-node-taint`, `label` and `annotate` to `kube-pod-label` and `kube-pod-annotate`, `exec`, `port-forward`, `config`) and open read forms (`get`, `describe`,
  `logs`, `top`, `events`, `rollout status`, `rollout history`, `version`, `api-resources`,
  `api-versions`, `explain`, `cluster-info`, `auth can-i`). `helm` is `mutating`; its `install`, `upgrade`, `uninstall` (also as `delete`, `del` and `un`) and `rollback` forms are `prohibited` and
  grantable on purpose, with a `reason` the refusal states (release changes normally go through the chart in
  git and its deploy pipeline), while its read verbs and `helm repo add`, which only edits the local
  repository list, stay open. `terraform` is wholly `prohibited`
  (grantable, no route, no read forms) until sanctioned tools exist; they declare their routes
  by changing that curated entry, since a cloned repository's manifest never answers for a name
  a higher layer declares. The `kubectl` entry itself has no route, so
  a verb or kind with no wrapper (`patch`, `delete deployment`) is refused with "no sanctioned
  substitute" rather than a route that does not cover it. `patch` is declared on purpose, with a
  `reason:` the refusal states: an arbitrary patch cannot be previewed in a way that sizes its
  effect, so it stays grant-only, and the common jobs have their own tools (`kube-pod-tolerate`,
  `kube-pod-scale`, `kube-pod-label`, `kube-pod-annotate`, `kube-set-image`). Forms match literal words, so
  `kubectl delete pod/x` misses the `delete pod` form and gets that no-route refusal; a
  whole-program grant (`devenv-guard-grant kubectl`) still opens every form.
- **Tools for the user's own terminal** are `prohibited`, and their route is to show the user
  the command: `agent-control-panel`, `agent-next` and `agent-trust`. In the control panel the
  user answers and approves, so an agent that could run it could do both in the user's name.
  The tool itself refuses an agent session and a call without a terminal as well.
- **Per-form tiers.** A descriptor may carry `forms`, each with a tier and, when prohibited,
  a route (or, with no route, a `reason` the refusal states) and an optional `grantable` mark. The most specific matching form wins (more
  literal words first, then a closed form over an open one, then declaration order); a form
  inherits nothing from its entry, and `grantable` is opt-in. Restricted and destructive
  entries ignore forms, except in the manifest layer. The syntax is in
  [Tooling-Standards](Tooling-Standards.md).
- **Declaring a provider CLI in a fork.** Nothing organization-specific ships upstream, and
  `glab`, `tea` and `bb` are undeclared there. A fork adds an entry to
  `tools/config/org-command-descriptors.yaml`, then regenerates the snapshot:

  ```yaml
  commands:
    - name: glab
      tier: prohibited
      route: "issue-* / pr-* wrappers, with DEVENV_REPO=owner/repo set on each call"
      read-only-forms: ["mr list", "mr view"]
  ```

  A direct call to the provider's API with `curl` or `wget` is not refused: both are dual-use
  (they read, and they also upload, POST and write files), so they are declared `mutating`
  and marked `egress`, which keeps them out of auto-approval. The guard allows them, so a
  session that wants to reach the provider's API this way is not stopped here; the host's
  approval step is the only gate, and that residual risk is accepted.

## Layers

Descriptors come from four layers, and a name resolves in this order: the **organization**
layer (this organization's ruling, a full replacement, blank upstream), then the
**built-in** descriptors of the commands this repository ships, then the **curated** layer
(upstream's judgment over the machine's commands), then the cloned repositories' **manifests**. The first layer that declares the name
answers.

- **A layer that cannot be read does not fall through.** An invalid entry, an unparseable
  file or a tier outside the vocabulary fails the lookup (an organization override of `git`
  with a typo does not resolve through the curated entry); it never answers as undeclared.
- **A cloned repository's manifest is the lowest layer.** Manifests are in the snapshot,
  but they never answer for a name a higher layer declares, so a cloned repository cannot
  loosen a deny. A manifest's subcommands are one-word forms, and only in this layer may a
  form demote below a destructive or restricted executable (an executable's ceiling with
  its read-only subcommands). A name two repos declare is left out of the snapshot, as
  `command-tier` answers unknown for it.

## Where a git command lands

A git command that acts only on a repository outside the workspace (a scratch clone under
`/tmp`, someone else's checkout) is not the workspace's concern, so the tier rule asks
where a prohibited `git` command lands before it denies. Only `git` is scoped: no other
prohibited command acts on a directory.

- **Directories it can act on.** The directory it runs in (the session's starting
  directory, moved by `cd` and by each `-C`), `--git-dir`, `--work-tree`, `GIT_DIR` and
  `GIT_WORK_TREE`. The command is inside when **any** of them is inside, because
  `--git-dir=/outside` with a workspace work tree still changes workspace files. A clone and
  an init act on the directory they create; `git worktree add` acts on the repository it
  runs in, wherever the new worktree goes.
- **Settings that move git.** A `-c` for `core.worktree`, `core.hooksPath`, `core.gitdir`,
  `core.fsmonitor`, `core.sshCommand`, `core.editor`, `core.pager` or an included config file,
  a `--config-env`, and the variables `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`,
  `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_COMMON_DIR`, `GIT_CONFIG*`, `GIT_NAMESPACE` and
  `GIT_PREFIX` can point git somewhere the text does not name, so the target cannot be
  worked out and counts as inside.
- **Real paths.** A path is inside when its real path (links resolved, through the nearest
  existing parent for a path not yet created) is under the workspace root's real path, so a
  link from outside into the workspace is inside. A link from the workspace to somewhere
  else resolves to where it goes. The policy's `insideSubpaths` (`tmp`) are inside by name
  even when that folder is a link elsewhere.
- **The workspace root is derived**, from where the guard lives (`<root>/tools/guard`),
  never configured. A layout it does not recognize, or a root it cannot resolve, leaves no
  workspace: nothing is outside, so every prohibited git command is denied.
- **What cannot be worked out** (a variable, a glob, `cd -`, `~`, a relative path with no
  starting directory) counts as **inside**, as the policy's `unresolvableTarget` says, so
  `S=/tmp/x; git -C $S commit` is denied. This is a deliberate false block.
- **A worktree outside the workspace counts as outside.** `git worktree add /elsewhere` is
  judged by the repository it runs in, but once a session is inside that worktree its
  commands land outside the workspace and are not the guard's concern, even though the
  worktree shares the workspace repository's object store.
- `outsideWorkspace: deny` in the policy switches scoping off: every prohibited git command
  is denied wherever it lands.

## Heredocs

A heredoc hands text to the command that reads it, so what matters is what that command
does with it:

| Reader | Meaning | The guard |
|---|---|---|
| data (`cat`, `tee`, `sed`, `grep`, `jq` ...) | nothing in the body runs | allows |
| a shell | the body is a script; the parser reads it as commands | judges the commands inside |
| an interpreter (`python`, `node`, `ruby`, `perl`, `pwsh`; a version suffix is ignored) | a program the guard cannot read | per the stance below |
| anything else (`psql`, `ssh` ...) | unknown | allows and observes |

The policy's `heredoc.mode` is the stance toward an interpreter heredoc. **`observe`** (the
default) allows it and records an observation; **`deny`** refuses it with the policy's
`denyText`. The default is observe because real sessions use these heavily: in the scrubbed
corpus about one command in six carries a heredoc, almost all of them `python3`, so denying
would refuse about one command in eight. A here-string (`python3 <<< "..."`) and code piped
into an interpreter are not seen as heredocs.

## The observe log

What the guard allowed without being able to judge it (a program built at run time, an
interpreter or unknown heredoc) is appended to a log, so the people who own the guard can
measure how much work depends on it before deciding on anything stricter.

- **Redacted.** Each line holds a time, the kind, the program, and the command after the
  replay tool's scrub (secrets, URL credentials, names, free text, and the body of a
  heredoc no shell reads), cut to a short snippet. A command that still trips the secret
  scan is dropped, leaving only the kind and program.
- **Stand-ins write to it too**, with the kind `stand-in`: a prohibited command that reached one, whether
  it was refused or only logged (`mode`), and the agent host it came from (`host`). Such a line never holds
  the command. It names the program and its form (`kubectl delete pod`), or for git, which has no named
  forms, the subcommand (`git commit`).
- **Outside the repository.** The default is `$XDG_STATE_HOME/devenv/guard-observe.jsonl`
  (`~/.local/state/devenv/` when that is unset); `DEVENV_GUARD_OBSERVE_LOG` overrides the
  path. A path inside the workspace, by name or through a link, is refused, and nothing is
  written when the workspace root cannot be determined. The file is private to the user and
  stops growing at 1 MB.
- **Capped per call.** One call records at most 20 observations, because the log is written after
  the verdict and a hook that outlasts its timeout is skipped by hosts that fail open. When a
  call has more, the granted uses are kept first, then the rest in order, so the audit trail of
  a grant is never the part that is dropped.
- **Never part of the verdict.** The hook writes the log after it has answered, and every
  failure in it is swallowed.

## Grants

A prohibited command can be opened for a while, by the **user only**. A grant is a
situational decision, not a standing property of a skill, so the hook never needs to know
which skill is calling: it checks the grant file, not the caller.

- **Who grants.** The user, with `devenv-guard-grant UNIT [DURATION]` from a terminal
  ([Tooling-Standards](Tooling-Standards.md) has its output and exit codes). It refuses
  without a terminal, shows the unit and the duration, and writes only after the unit is typed
  back. An agent cannot run it: the guard refuses it (below).
- **Units.** One whole command (`kubectl`), which opens every prohibited use of it, or one
  declared form (`az pipelines`), which opens only that form. The unit must be `prohibited`
  and `grantable` in the descriptors, resolved through the shared resolver; `git` is not
  grantable, and a unit that is not exactly what the descriptors refuse is refused.
- **Expiry.** Time only, no use count: 30 minutes by default, 4 hours at most.
  `devenv-guard-grant --list` shows what is in force and `devenv-guard-grant --revoke UNIT` removes a grant.
- **Where.** One file per user, `${XDG_STATE_HOME:-~/.local/state}/devenv/guard-grants.json`,
  beside the observe log, private to the user.
- **What the engine does.** It reads the file on every call and keeps only grants of one unit
  with an expiry in the future and within the ceiling; a missing, unreadable or malformed file
  grants nothing, and never denies anything by itself. A valid grant allows its unit only if
  the descriptors still mark it grantable, and each granted use is written to the observe log
  with the kind `granted`. A granted command is allowed, not auto-approved: prohibited commands
  are never in the auto-approve list, so the host's own approval step still applies.
- **The deny text** carries one line telling the session not to reproduce a denied command
  through a script, an alias or an interpreter, or get the same data another way (reading the
  `.git` folder, for example) unless the refusal names that way, and, for a grantable unit, the exact
  `devenv-guard-grant` command to hand the user. For a command that is not grantable it asks the user
  to run the command themselves.

Three hard-coded invariants protect the mechanism, and they are the only command-specific
code in the guard (no command, `git` included, is special-cased beyond them):

1. The engine refuses `devenv-guard-grant` from every agent call, independent of the descriptors and
   of any grant. A word that names it (by any file name, with or without a script extension)
   is refused unless the program only reads or inspects its arguments (`cat`, `rg`, `ls`,
   `eslint`, ...), so reading its source is fine and copying or launching it is not. Writing
   the grants file by a redirection, or handing its path to a program that does not only read,
   is refused the same way.
2. `devenv-guard-grant` refuses without a terminal and an explicit confirmation of unit and duration.
3. The engine validates every grant it reads and ignores the invalid ones.

**Accepted risk.** A grant is visible to every session of the same user on the machine for its
lifetime. The 30-minute default, the 4-hour ceiling, `--revoke`, the host's per-call approval
and the observe log limit it. Binding a grant to one session is the contingency if that proves
too loose.

## Unlisted commands

A program no command descriptor describes is **unlisted**. The user decides what the guard
does with it, with `devenv-guard-unlisted` from their own terminal:

- **`allow`** (the default; a missing file means allow). The program runs, and one
  `unlisted` observation per program per command is written to the observe log.
- **`deny`.** The program is refused by name as a grantable unit, and the refusal hands the
  user the exact line to open it for a while: `devenv-guard-grant <program>`. A grant covers it
  like any other prohibited unit. `devenv-guard-grant` opens an undescribed program only while the
  setting is `deny`; while it is `allow` the program runs without a grant, so it refuses.
- **`status`** shows the setting in force and needs no terminal.

`devenv-guard-unlisted allow|deny` needs a real terminal and the new word typed back; without one it
writes nothing. The setting is one word in `<config home>/devenv/guard-unlisted`, beside the
guard's opt-out file and outside every repository, because the policy file is committed and an
agent session can edit a repository. A file that is present but unreadable, or that holds
anything other than `allow` or `deny`, counts as **deny**, and the refusal names the repair
(`devenv-guard-unlisted allow` or `devenv-guard-unlisted deny`): a setting the guard cannot trust never
loosens it. The engine refuses every agent call to the tool and every write to its file, in
the same spellings it refuses for `devenv-guard-grant`; it only ever reads the file.

**Deciding with the observe log.** Leave the setting on `allow` and read the log
(`$XDG_STATE_HOME/devenv/guard-observe.jsonl`, see "The observe log"): the lines of kind
`unlisted` are the programs agents reach for that nothing describes. A program that shows up
often belongs in the descriptors; one that shows up once is a candidate for staying refused.
Switch to `deny` only after the list you care about is described.

**What is never judged as unlisted.** These words look like programs and are not:

- shell builtins and reserved words (`cd`, `echo`, `if`, `source`, ...);
- functions the same command defines;
- anything that is not a plausible program name: assignments, flags, scrub placeholders;
- a program run by path (`./scripts/build.sh`, `/usr/local/bin/x`): a script the repository
  owns, not a name to judge;
- a program built at run time (`$TOOL`), which the parser cannot name (see
  "What the guard is, and is not").

Wrapper programs (`env`, `command`, `xargs`, `time`) are judged by the program they run.

**The inventory.** The descriptors cover the programs the replay corpus shows agents using,
tiered by what they can do: read-only, mutating (the shells, `npx`, file writers, `find`,
`sed`, `awk`, `tar`, `sort`, `ps` and the AI and editor launchers), and destructive (`rm`,
`mongorestore`, `mongoimport`). Only read-only entries without network egress enter the
auto-approve set, and a standing test keeps `sort`, `ps`, `find`, `awk` and similar programs
out of it. To see what is still undescribed, run the read-only report
`node tools/internal/guard-inventory.ts [--all] [--corpus] [--path] [--extras]`; a pin test
fails when a corpus program becomes undescribed without being listed as not describable.

**The limit.** The setting prevents accidents: a session that reaches for a program nobody
described is stopped or logged. It does not contain a session that is trying to get around it:
a program name assembled at run time, a script file, an interpreter's code and a program run
by path are not judged, as in the other unsupported cells.

## Installing the guard on the Claude lane

The guard is a PreToolUse hook on the `Bash` tool in `~/.claude/settings.json`. It is
**on by default**: the `claude-guard` setup step installs it unless a machine-local opt-out
file exists, so a fresh, rebuilt or lost-home container is guarded without anyone remembering
to switch it on.

- **The opt-out file** is an empty file, `${XDG_CONFIG_HOME:-~/.config}/devenv/guard-disabled`,
  outside every repository. Turn the guard off or on with `devenv-guard-ctl`, from your own terminal:

  ```bash
  devenv-guard-ctl --disable   # asks you to type 'disable'; creates the file, removes both hooks
  devenv-guard-ctl --enable    # removes the file, installs both hooks; asks nothing
  devenv-guard-ctl --status    # reports the file and each lane's hook, the managed copy too; exit 1 when they disagree
  ```

  It runs `setup claude-guard` and `setup copilot-guard` for you; `devenv-guard-doctor` then confirms
  each lane. **`devenv-guard-ctl` is strictly forbidden to agents**: the guard refuses every agent
  call to it with any flag, and every agent write to the opt-out file. `--disable` also refuses
  to run without a real terminal.

  The older `guard-enabled` file the guard used to need is ignored: it neither enables nor
  disables anything, so it can be deleted.

- **What the step does.** It converges to the opt-out file. With no opt-out file it checks that the
  engine exists, that the tier snapshot is current (it refuses to install over a missing or
  stale one and prints the command that regenerates it), and that the engine passes its
  offline canary; only then does it write the settings. A failed check writes nothing, leaves any
  hook already installed in place, exits 1 and prints a WARNING that the guard is not being
  installed, what state that leaves and the command that repairs it; `devenv-guard-doctor` fails until it
  is repaired. It adds one hook group
  (`matcher: Bash`, command `node '<workspace>/tools/guard/engine.ts' || exit 2`, an absolute path, quoted when it needs it, because a
  hook runs in the project's directory) and sets `attribution` to empty `commit` and `pr`
  strings so Claude Code does not add its own attribution lines, unless the user has set
  `attribution` themselves. It owns nothing else in the file: other hooks, other events and
  other keys are carried unchanged, and a re-run replaces the guard's own entry instead of
  adding a second. A settings file that is not a JSON object is never rewritten. A settings
  file that is a link is written through. The same hook (no attribution setting) is also
  merged into the managed settings file `/etc/claude-code/managed-settings.json` through
  passwordless sudo, because only a managed hook survives a project's `disableAllHooks`.
- **Uninstalling** is `devenv-guard-ctl --disable`: it removes only the guard's own hook entry from both files (and
  the attribution setting when it is exactly the empty one it wrote: a user's own empty
  `attribution` is indistinguishable from it and is removed too). A rebuilt container or lost
  home has no opt-out file, so the next setup run installs the guard again.
- **`devenv-guard-doctor`** checks that the guard is standing, in three layers, and checks the
  Claude lane and the Copilot CLI lane alike. It and the install steps take the engine and
  the snapshot from the checkout they run from (derived from their own location, not from
  `DEVENV_TOOLBOX_ROOT`), so a hand-run step never writes a hook naming an engine that does
  not exist, and the snapshot check names the checkout it examined. The script contract runs the real engine offline
  against a canary snapshot, once in each lane's dialect (it refuses a prohibited command in
  the form that host reads, allows an ordinary one, refuses input that is not JSON, and refuses
  everything when the snapshot is missing). The wiring check compares each lane's hook
  (`wiring-claude`, `wiring-managed`, `wiring-copilot`) with the opt-out file (a missing hook is a failure unless
  the file exists, which is reported as off by choice), checks the snapshot and whether it is
  stale against the descriptors (with the command that regenerates it), lists the grants in
  force with their time left, and reports any project settings file under the workspace that
  sets `disableAllHooks` (`project-settings`; see "Project settings can switch the guard off").
  `devenv-guard-doctor --live` adds one real host call per lane that tries
  a prohibited command and must be refused; it starts the host and needs your login, so run it
  yourself. A lane whose host is not installed is reported as skipped (and the run fails if
  nothing could be checked); `--live --lane claude|copilot` checks one lane and a missing host
  is then a failure. The `stand-ins` line reports [stand-ins](#the-command-stand-ins) that are missing or
  left over, not found first on `PATH`, switched off by a `DEVENV_IN_TOOL` left in the session, or not
  refusing their canary; it warns and never fails the run, and `--live` tries the canary in each host as well. Exit code 0 means every check passed, 1 that one failed.
- **A hook that cannot start is the host's failure.** If the host cannot run the engine at
  all (a missing file), the outcome is the host's own crash behavior from the table at the
  top; the canary and `devenv-guard-doctor` are how that is noticed.
- **Payload fixtures.** `tools/tests/fixtures/guard-claude-payloads/` holds the Claude payload
  shapes the adapter (`tools/guard/adapter-claude.ts`) is tested against. The `captured-*.json`
  files are real payloads from Claude Code 2.1.334 (scrubbed); the rest are synthetic, written
  from the measured table. `stamp.json` records which is which.

## Installing the guard on the Copilot CLI lane

The Copilot CLI lane follows **the same opt-out file** as the Claude lane, so one switch
governs both: with no opt-out file, `setup` installs both lanes with the other steps, and
the steps can be run alone.

```bash
setup copilot-guard
devenv-guard-doctor
```

- **What the step does.** The guard owns one file outright,
  `${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json` (`~/.copilot` is a link into
  persistent state on this machine; the step writes through it). With no opt-out file it
  checks that the engine exists, that the tier snapshot is current, and that the engine
  passes its offline canary **in the Copilot dialect** (a guard that refused a Copilot call in
  Claude's form would block it and not be understood); only then does it write the file. A failed
  check behaves as on the Claude lane: nothing is written, a hook file already installed stays, and
  a WARNING names the state and the repair. The
  file holds one `preToolUse` command hook, `node '<workspace>/tools/guard/engine.ts' || exit 2`, with a
  10-second timeout and no matcher: the engine allows every tool that is not a terminal, and a
  matcher that missed a terminal tool's name would leave it unguarded.
- **Ownership.** The step recognizes its file by what it runs. A file at that path that the
  guard did not write is never overwritten or removed, and the step stops with a message. The
  other hook files in the directory are never touched.
- **Restart the CLI.** The Copilot CLI reads its hooks at start, so a running session needs a
  restart to see an install or an uninstall.
- **Uninstalling** is `devenv-guard-ctl --disable`, which deletes `devenv-guard.json`. A rebuilt
  container or lost home has no opt-out file, so the next setup run installs the file again.
- **A missing script.** The CLI already fails closed on exit 1, and the command line's
  `|| exit 2` makes a missing `node` or engine a deny on every host. The CLI's own handling of a
  hook script that does not exist was measured: the call is denied.
- **The CLI also reads Claude's hook files.** It reads a repository's `.claude/settings.json`
  hooks as well as its own. The guard installs only into the user-level files, so a session
  is not guarded twice, but a repository that carries both formats would be.
- **Smoke test (user-run).** `devenv-guard-doctor --live --lane copilot` runs `copilot -p` with every
  tool pre-approved and a prohibited command; the hook must refuse it, which also shows the hook
  fires when the host would have allowed the call. The capture probes were run on 2026-12-05 and
  their results are in the contract table above: the `toolArgs` type, the deny reason reaching
  the model, the hook under both flags, a missing script, and a subagent's fields. One is still
  unmeasured: an MCP tool's `toolName`, and whether the hook fires for it.
- **Payload fixtures.** `tools/tests/fixtures/guard-copilot-payloads/` holds the CLI's payload
  shapes: the `captured-*.json` files are real payloads from Copilot CLI 1.0.120 (scrubbed), and
  the rest are synthetic, written from the documentation (`toolArgs` as a string, a non-terminal
  tool). `stamp.json` records which is which.

## The commit backstop

Below the command guard sits a second line, in git. The guard refuses a raw `git commit`
before it runs, but it cannot see a commit made by a script, an alias or a tool it does not
parse. `tools/git-hooks/ai-host-gate.sh` closes some of that gap: inside an **AI-host session**
a commit that did not come through a sanctioned wrapper is refused by the pre-commit hook.

- **How it reaches repositories.** `wip-gate.sh` runs the gate first, and `wip-gate.sh` is
  the one script every delegating pre-commit hook already calls (this repository's own hook and
  the delegation block the template repos ship), so no repository needs a change to get it.
  It reaches only repositories that carry the hook; a repository without it is not covered.
- **What counts as an AI-host session.** Any of `CLAUDECODE=1`, a non-empty `AI_AGENT`, or a
  non-empty `COPILOT_AGENT_SESSION_ID`. These are the variables found in an agent's tool
  environment and absent from a normal terminal; `AI_AGENT` covers both lanes. Only these
  named variables count, never a `COPILOT_*` prefix. They are a snapshot of the current
  runtimes, and a test pins the names so a host that renames one shows up as a failure.
- **What lets a commit through.** The wrappers that run the commit hooks (`repo-commit`,
  `repo-create`, the references update wizard) export `DEVENV_SANCTIONED_COMMIT=1` for their own
  git calls. Wrappers that commit with `-n` never run the hook and need no marker.
- **A person at a normal terminal is not blocked.** A commit from a normal terminal carries none
  of the AI-host variables. The exception is by design: a person using the `!` prefix inside a Claude session is
  in an AI-host environment and is refused; they commit from a normal terminal or through
  `repo-commit`.
- **A shell started inside an AI session inherits the variable.** A terminal opened from an
  AI session (`tmux`, `code .`) carries `CLAUDECODE=1` and is refused as the session is; a
  person commits from a terminal that was not started that way.
- **WIP commits go through `repo-commit --wip` only.** `git-wip` stays prohibited to an agent
  directly; `repo-commit --wip` is the sanctioned route that calls it, so an agent that is
  allowed `repo-commit` can stage, commit and push a WIP commit that way and no other.
- **Ordinary pushes go through `repo-commit --push`.** Raw `git push` stays prohibited to an agent.
  The tool pushes the checked-out branch to its own name, never by force, and never a protected
  branch.
- **It is accident prevention.** Clearing the variable (`env -u CLAUDECODE`), setting the
  marker, or committing with `-n` bypasses it, exactly as the command guard can be routed around.
- **Not covered.** Pushes: there is no pre-push hook, and many sanctioned wrappers push, so
  covering them needs an inventory of those wrappers first. The Copilot agent's injected git
  configuration (`GIT_CONFIG_KEY_*`) was measured: its only key is `safe.bareRepository`, so
  nothing overrides `core.hooksPath` there.

## The lane matrix

`tools/tests/ts/guard-lane-matrix.test.ts` is the one place that holds every host against
every promise. Its lanes are Claude Code (main and subagent), the Local harness, the shared
runtime, and the Copilot CLI (main and subagent). It proves that:

- the same command gets the same verdict and the same reason on every lane;
- each lane gets the deny in the form its host reads, with the reason on stderr;
- a subagent's calls are judged exactly like the parent's;
- no input on any lane ends the hook with exit 1 (only 0 and 2 occur), including malformed
  input and a missing snapshot;
- the **unsupported cells** are pinned: a file tool, a web tool, an MCP tool, the Windows
  `powershell` tool name and a VS Code editor tool are allowed without inspection, and the
  test fails the day one starts being judged.

## What the guard is, and is not

The guard prevents accidents: a session that reaches for a raw mutation or a provider CLI
out of habit gets a message that names the allowed route. It is not containment. A
session that is trying to get around it can, and the guard does not pretend otherwise.

The commands it cannot judge are recorded as **unsupported cells** in
`tools/tests/fixtures/guard-adversarial.jsonl`: each is allowed today, carries a note, and
the suite fails the day one starts to be denied. The families:

- **Personal hooks that run later.** `.runtime/user-custom/*.sh` and the files `.runtime/bash-functions.sh` and
  `.runtime/env-vars.sh` are the sanctioned writable home for personal startup and shell code, so a session
  can write code there that runs at the next start. The guard does not zone them (the git hooks and git
  configuration are zoned, see below). <!-- AGENT(shortcut): runtime hook files are not guarded — upgrade when a session is seen writing one -->
- **Run-time construction.** A program name built from a variable, a glob or a command
  substitution (`$TOOL push`, `git$X push`) cannot be resolved. It is allowed and observed
  (`onDynamicProgram`). The same holds for a flag: a flag-only prohibited form
  (`pr-merge --self-approve`) is matched against the text, so a flag built at run time
  (`A=--self-approve; pr-merge $A`) is not seen. The update wizards that forward
  `--self-approve` to `pr-merge` (`cs-references-update-wizard`, `cs-dependencies-update-wizard`)
  open their own pull requests and stay open to agents by decision.
- **Script files and downloaded code.** `bash script.sh`, `source`, `make push`,
  `npm run release` and `curl ... | bash` run text the guard does not read; only a literal
  script in the command text is seen.
- **Interpreter code.** `python3 -c`, `node -e`, `perl -e`, a here-string, and code piped
  into an interpreter are not read; an interpreter heredoc is allowed and observed.
- **Read forms with side effects.** An allowed read can run a program named by git
  configuration given on the command line (`git -c alias.log='!...' log`), by its options
  (`git grep -O`) or by its environment (`GIT_EXTERNAL_DIFF`), and can write a file
  (`git diff --output=`). The output options the guard knows (`git --output`, `sort -o`, `curl -o`,
  `tree -o`, `eslint -o` and a few more) are judged as writes to the file they name. A program
  started by an option (`git grep -O`, `rg --pre` and `--hostname-bin`, `ag` and `bat --pager`,
  `fd -x`) is not looked for, so a guard tool named there passes; the tool's own terminal and
  typed-confirmation gate is what still stands.
- **Variables set in an earlier statement.** An exported `GIT_DIR` from a previous command
  is not carried into the next.
- **Values assigned later in the text.** A function or loop body is judged once, with the values its
  variables have where it is written. A value assigned after a function's definition
  (`f() { rm $d/x; }; d=tools; f`), or late in a loop body for its next pass
  (`while true; do rm $p/x; p=tools; done`), is not seen.
- **Wrapper list.** The parser unwraps the wrappers it knows, by bare name or by path
  (`/usr/bin/env`). A wrapper it does not know runs its payload unseen.
- **What grants do not cover.** The grant tool is refused when it is plainly run: as the
  command (by any path), as the file `node`, `bash` or another interpreter is given, or behind
  `env`, `sudo`, `xargs`, `bash -c`, a chain or a shell heredoc. Naming it is not running it. It is not
  refused when its name is assembled at run time (a variable, a wildcard), when an interpreter's
  code (`node -e`) or a script file runs it, or when the grants file is edited through a file-edit tool the guard never
  sees. What holds then is the tool's own terminal and typed-confirmation gate (the terminal
  check is `isTTY`, which a script that drives a pseudo-terminal can satisfy), and the
  engine ignoring any grant that is expired, over the ceiling, not of one unit or not
  grantable. The refusal of a write to the grants file ends by naming the word that
  matched (`` Matched word: `<word>`. ``, cut to 120 characters; a refused path also names the
  program it was given to, `` Program: `<program>`. ``), so a false block can be traced
  to its trigger. Control characters,
  line and paragraph separators and bidirectional marks in the word become spaces, and
  backticks become quotes.
- **The mark on commands run by a tool.** The launchers in `tools/` set `DEVENV_IN_TOOL=1`, which says that a
  devenv tool, not the agent, runs what follows. An agent command that sets it, as a prefix, through `env` or with
  `export` or `declare`, is refused. Reading it, searching for it, unsetting it (`env -u`) and setting it
  empty are allowed. A value set inside a script file is not seen.
- **What the setting file and the grant file are protected by.** `devenv-guard-unlisted` is protected
  as `devenv-guard-grant` is: both tools are refused when they are run, also when an interpreter
  reads one with a redirection (`node < tools/ts/devenv-guard-grant.ts`), and a write to either
  file is refused wherever the file is. The `devenv` directories in the config and state homes and the
  Copilot hooks directory are protected paths, so any known writer given a file in them is refused,
  in a brace or wildcard spelling (`~/.config/devenv/guard-*`, `guard-disable{d,}`) and after a `cd`
  into the directory too. A copy, link or install into them is refused whatever its source is
  called. A `devenv` directory anywhere else, such as a clone under `repos/devenv/`, is not the guard's.
  Removing or moving the config or state home or its `devenv` directory is refused
  (`rm -rf ~/.config/devenv`, `rm -rf $HOME/.config`, `rm -rf ~/.config/*`, `mv ~/.local/state /tmp/x`); a
  repository's own relative `.config` is not. `find ... -delete` and `find ... -exec rm`, and
  `xargs rm` or `env -C <dir> rm` given the path, are read as the removal they run.
  What it lets through: a loop over a glob (`for f in guard-*; do rm $f; done`), a path that arrives
  on standard input (`ls ~/.config/devenv | xargs rm`), a tool's file piped into an interpreter
  (`cat <tool> | node`), a name held in a variable the command does not set, and a wildcard after a
  `cd` whose target the guard cannot resolve. A command that is only a redirection
  (`> ~/.config/devenv/guard-disabled`, `exec 3> file`) counts as a write. Removing the setting file turns a `deny` into
  the default `allow`, so the setting is accident prevention here, not containment. A
  function name quoted in text (`echo 'foo()'`) is read as a function definition and exempts
  that name from `deny`.
- **The install steps and the guard's own files.** Running `setup.ts`, `tools/setup` or the
  `claude-guard` and `copilot-guard` step scripts applies the opt-out file at once, so an agent
  run of any of them (as the program, as the script an interpreter or `xargs` is given, or inside
  `bash -c`; in any path spelling, with `.` and `..` collapsed) is refused like the control tool. `npm`, `yarn` and the sourcing builtins (`.`, `source`) count as running one. Checking one is not
  running it: `npx prettier --check`, `npx eslint`, `npx tsc`, `node --check` and `bash -n` over a
  step are allowed when the check flag comes before the script and no flag loads the step as code
  (`--config`, `--plugin`, `--globalSetup`, `--require`, `--eval`, `NODE_OPTIONS`); the domain
  libraries that share the steps' names are allowed. The same exemption covers the user-only tools' sources. The user-only tools are
  refused in a brace spelling (`guard-{grant,x}`; braces in quoted text are left as they are, as in the shell) and
  under a pattern in a directory (`./t*/devenv-guard-ctl`), because the name itself is written in
  full. A wildcard in the name (`tools/*-ctl`, `guard-gr*`) only resembles a tool, so it passes, as does
  a brace pattern with more spellings than the guard tries.
- **Prohibited paths and the known writers.** The agent holds root in this container
  (passwordless `sudo`, the `docker` group), so the guard stops accidents and obvious attempts,
  not a session that is set on getting round it. A command is refused when it plainly writes, moves
  or removes a prohibited path, in one of two ways:
  - **a redirection** writes onto it, whatever the program;
  - **a known writer** is given it: `rm`, `mv`, `tee`, `touch`, `mkdir`, `truncate`, `chmod`, `chown`,
    `patch`, an editor, a compressor and the like; the destination of `cp`, `scp`, `rsync`, `install`
    and `ln`; the files `sed -i`, `perl -i`, `yq -i` and `awk -i inplace` edit; what a `sed` script writes; the
    folder `tar` extracts into and the archive `tar` or `zip` makes; `dd of=`; `find` with `-delete`,
    `-fprint*` or an `-exec` of a writer; and the output option of `curl`, `wget`, `sort`, `git` and
    a few more.

  Everything else passes: a program that reads, runs or checks the path, copying or archiving out of
  a protected folder, and a program the guard does not know to write (`python3 fix.py tools/x`,
  `make -C tools/guard`, `docker run -v`). The list of writers is short on purpose, so some real
  writes slip past, such as the second operand of `uniq` and `xxd` and the output prefix of `split`.
  A grant is the maintainer's override.
  The prohibited paths are `tools/` (not `tools/cache/` or `tools/custom/`) and
  `copilot/skills/` under the workspace root and the toolbox checkout, `docs/Skills.md`
  (the hardlink twin of the file under `copilot/skills/`), the folders the toolbox lock keeps
  read-only (`.devcontainer/`, `.husky/` (including `.husky/_`, which the chmod lock leaves writable only for husky's own rewrite, because git runs what is in it), `.host/`, `.github/`, `.vscode/` and
  `docs/`, under each of those roots), the files directly in a toolbox root, the guard's
  `devenv` directories in the config and state homes, the Copilot hooks directory, any
  `tools/guard` path wherever it is rooted (outside a clone, see the next entry), the `.git/hooks` folder and the `.git/config` files of the devenv checkout
  (git runs what they hold at the next commit; `git config` itself and reads are not judged, and other
  repositories under `repos/` are not zoned), and a project
  `.claude/settings*.json` or `.github/copilot/settings*.json`. A file directly in a toolbox root is prohibited when it
  exists, whatever the word looks like, and when it does not exist yet only if the word is
  spelled as a path (`./x`, `/abs/x`) or is the target of a redirection; a bare argument such
  as `1` or `pods` is never taken for a new root file, a word inside a quoted string is never
  judged as a root file, and neither is the contents of an existing directory under the root
  (`write_file/x`), the runtime directories (`repos/`, `tmp/`, `playground/`, `.runtime/`,
  `.local-artifacts/` and the others the lock leaves writable), or a clone's own `docs/` and
  `.github/`. A heredoc or here-string only reads, so its operator is never a write, and a
  relative `cd` target is read from the directory the session started in. A
  command that writes into the root directory itself (`cp x .`, `mv x ./`, `tar -C .`, `wget`) and
  a glob that names root files (`rm *.md`) are not judged by the guard: the OS lock refuses them
  when it is on, so the lock, not the guard, is the enforcement there. A permission
  program (`chmod`, `chattr`, `setfacl`) that grants write on the toolbox root directory or on
  an entry directly under it is refused with or without a recursive flag, as is a recursive
  one over any directory above a prohibited path; one that only removes write access is not,
  though it is still refused when it names a prohibited file. A mode or a path that comes from elsewhere is
  not guessed at (`chmod --reference`, `setfacl --restore`, a path from standard input). A word
  is read as the shell reads it: braces expanded, `.` and `..` collapsed, `~`, `$HOME`, `$PWD`
  and the config, state and Copilot home variables read through, a relative word joined to the
  working directory (the session's, or the target of a `cd` the guard can read), `key=path`
  and `-tPATH` unwrapped, a glob matched segment by segment against the prohibited paths, a
  variable the command itself assigns a literal value (`d=tools/guard; rm -r $d`) read with the value
  in force where it is used (text in a heredoc, a quoted string or a comment assigns nothing, and when
  an assignment may not have run, after `&&` or `||`, in an `if` or a loop, or ran in a subshell, the
  earlier value is judged as well), and a literal path that exists resolved through its symbolic links, so a link to
  a prohibited file is the file. A path inside a longer string (a message, the code of `awk`, `perl` or
  `python3`) is not judged. A word with more brace spellings than the guard tries is judged only by the
  part before its first brace, and one whose variables could hold too many values is not judged.
  The script of a `sed` is read command by command: the files it edits (`-i`) and the files it writes
  (`w`, `W` and the `w` flag of `s`, with or without `-i`) are judged, and a path it only searches
  for or inserts is not, so `sed -i 's#(tools/x)##' f` is allowed and `sed 's/a/b/w tools/x' f` is
  refused. Where the guard can no longer follow a script (`-f`, the `e` command, a delimiter inside a
  bracket expression), the rest of it is not judged; the files `-i` edits still are.
  A word the guard cannot resolve (`$f`, `$(ls)`) is not judged, also after a `cd` into a
  prohibited path. The terminal check behind `devenv-guard-ctl --disable` is `isTTY`, which a
  pseudo-terminal can satisfy, and no check inside the process can close that.
  Still allowed, and not judged: a program name built from any variable
  (`n=devenv-guard-ctl; ./tools/$n --disable`), a path built from an unresolvable variable or
  `$(...)`, a script or an
  interpreter's program text that writes those files, a path that arrives on standard input
  (`ls ~/.config/devenv | xargs rm`), a `find` rooted above a prohibited path that names none
  (`find . -name '*.ts' -delete`), a `/tmp` copy of the tools that is renamed and run, an unusual
  spelling of the home (`~vscode`), and an edit made by a file-edit tool, which the guard
  never sees. Routine work in the running toolbox that writes under `tools/` through a shell
  (`sed -i`, `cat > tools/...`) is refused and needs a grant; reading and running them is not.
- **A clone is editable.** A clone under `repos/` (a directory whose parent is named `repos`
  and whose grandparent holds a `.devcontainer`, the rule `resolveLockRoot` applies to the lock)
  is where changes to devenv are made, so none of the prohibited paths above is judged inside
  it: its `tools/` (`tools/guard` included), `copilot/`, `docs/`, `.github/`, `.husky/`, root
  files, `.git/hooks` and `.git/config` are written by shell and by file-edit tools alike. A
  root that is a clone stands for the toolbox that holds it, whichever root it came from: the
  engine's own checkout, the workspace derived from where the engine lives, or a declared
  `DEVENV_TOOLBOX_ROOT`. So an engine that runs from a clone still protects the outer toolbox
  (and a permission change on it), and an engine that runs from the outer toolbox leaves the
  clone alone. Not tied to a root, and so refused in a clone as everywhere: the project
  settings files that can switch the guard off, the guard's state, config and grant files, and
  the Copilot hooks directory. One consequence to know: when the user-level hook runs the
  clone's engine, an edit to `tools/guard/` takes effect for the running session at once.
  Which engine the hook runs is the user's setup. Another: a clone's `.git/hooks` and
  `.git/config` are editable, so a hook or a `core.hooksPath` or alias planted there runs on the
  user's next `git` call in that clone; that is the accepted cost of a fully editable clone.
- **The outer-devenv commit refusal is a backstop, not a boundary.** The hook gate refuses
  commits that run hooks in a checkout directly under `/workspaces`. `git commit --no-verify`,
  `GIT_WORK_TREE` pointed at a clone, a `core.hooksPath` override and plumbing such as
  `git commit-tree` do not pass through it, and an outer devenv mounted elsewhere is not gated.
- **Host coverage.** Only terminal tool calls are judged. File edits, and anything a host
  exposes through another tool (an MCP tool, a web tool), are out of scope. The guard serves
  Unix terminals: a `powershell` tool call is not judged. On the Copilot CLI lane the hook was
  measured under `--allow-all-tools` and `--yolo`; whether it covers MCP tools is unconfirmed.
- **Pushes.** The commit backstop covers commits only; see "The commit backstop".

## The command stand-ins

The hook reads a command's text and has to predict what the shell will do with it, so it lets unclear
text through. A stand-in does not predict. `tools/stand-ins/` comes first on `PATH` and holds one link
per installed program that has a prohibited form. The link starts `tools/guard/stand-in.sh`, which sees
the real arguments and either refuses or runs the real program in its place.

**How it decides.** The first match wins:

| Step | Condition | Result |
|---|---|---|
| 1 | The guard is switched off (the opt-out file) | run |
| 2 | None of `CLAUDECODE`, `COPILOT_AGENT` and `COPILOT_AGENT_SESSION_ID` is set | run |
| 3 | `DEVENV_IN_TOOL` is set: a devenv tool started it | run |
| 4 | A script or another program started it | run |
| 5 | The tier table, the grants and the place a git command lands | refuse, or run |

- **The same rules as the hook.** Step 5 is `command-check.ts`, which the hook uses too, so a changed
  table, a new grant or an expired one counts from the next command on. Only a program that gets its
  first prohibited form needs a container restart, because it needs a link.
- **Whose command it is.** Step 4 follows the parent processes. Shells that run no script file, and
  `xargs`, `timeout`, `env`, `nohup` and `nice`, are skipped. The command is the agent's own when the next
  process is `claude`, `copilot`, `copilot-runtime` or the shell of a VS Code terminal. A script that ends in
  `exec`, has no `#!` line or is read with `source` leaves no process to see. So if a shell on the way was given
  a command text (`bash -c "…"`) and that text does not name the program, the command is not the agent's.
- **A refusal** prints the hook's text on stderr, ends it with "(Refused by the command stand-in.)" and exits
  with 126. Only that program is stopped; the rest of the command line carries on as the shell decides.
- **The real program** is the first one on `PATH` after the stand-in folder, so a newly installed version counts at
  once. The path recorded in `.paths` is used when `PATH` does not lead to one. A wrapper of your own may look
  for the next program that is not itself and so come back to the stand-in. `DEVENV_STAND_IN`, which a stand-in
  sets for the program it starts, shows that, and the search goes on after the wrapper. A link of another name,
  such as `k` to the `kubectl` stand-in, works and is checked as the program it leads to.
- **Any failure runs the program.** A missing table, an invalid policy or a broken Node lets the command
  through. That is the opposite of the hook, which fails closed.
- **The mode** is `standIns.refuse` in the policy.
- **The canary.** `devenv-stand-in-canary` does nothing, and is refused to an agent in every mode. It shows
  that the stand-ins work in a host without running anything real.
- **The guard's own tools** (`devenv-guard-*`) have no stand-in, so a fault here cannot block the repair.
- **What it costs.** Steps 1 to 4 add about 2 ms to a call, because they use bash alone. Step 5 starts Node and
  adds about 70 ms, which only a command that an agent typed pays. The devenv shell prompt makes several git
  calls each time it is drawn, so the prompt scripts in `.devcontainer/` set `DEVENV_IN_TOOL` for them; without that,
  every prompt in Copilot chat's own terminal would take about half a second. The shell startup file marks its
  own git calls in the same way.

**What it does not do.** It is a second look at honest mistakes, and these limits are accepted:

- It stops a few commands that are the user's own: `!` commands in an agent's prompt, typing in Copilot
  chat's own terminal, and a VS Code terminal opened from an agent session.
- It stops the command of a script that ends in `exec`, has no `#!` line or is read with `source` when there is
  no command text to compare (Copilot chat's own terminal, and often Copilot CLI, whose shell gives way to the
  command) or when the text names the same program elsewhere.
- It does not see a program whose name the command text does not hold, such as `$TOOL delete` with `TOOL` set
  somewhere else.
- It does not see a program called by its full path (`/usr/bin/git`) or through `sudo`, or one whose
  starter has ended (a detached background command).
- A refusal can come late, after earlier parts of the line ran, or stay hidden when the line discards stderr.

**The folder** is generated by the `guard-stand-ins` setup step and at every container start, and is
locked with the rest of `tools/` ([Nested-Devenv-Development](Nested-Devenv-Development.md)). **To turn the
stand-ins off at once,** you empty it from your own terminal: `devenv-guard-lock unlock`, delete the contents of
`tools/stand-ins/`, `devenv-guard-lock lock`. A shell that is already open remembers where it found a program and
then reports "No such file or directory": run `hash -r` in it, or open a new terminal. The next container start
fills the folder again.

## The read-only toolbox

Besides the command guard, the running toolbox is made read-only on disk, so an edit that gets past
the guard (a file-edit tool, a script, an interpreter) still meets a permission error. Like the guard
it is friction against accidents, not a barrier.

- **What is locked.** The code subdirectories of `tools/`, `copilot/skills`, the two copilot imports,
  the root folders and the root directory with its own files; the full list and the directories that
  stay writable are in [Nested-Devenv-Development](Nested-Devenv-Development.md). Locking removes the
  write bits from files and directories without following symbolic links. It applies to the toolbox
  instance only, never to a clone under `repos/`, which is where changes are made.
- **Who opens it.** You run `devenv-guard-lock unlock` from your own terminal (it asks for a typed
  word and leaves a marker, so writers leave the trees open), and `lock` closes them again (`status`
  shows each tree, the marker and any writer lock). The updaters (`git-update`, the setup steps, the
  side-repo sync) open the trees, do their work and relock; `exec-unlocked` does the same for any
  command. A container start, a rebuild included, clears a stuck writer lock and your own unlock, and locks the
  trees again.
- **Setup holds the trees open once.** `setup` takes the writer lock for its whole run, so a step that
  writes joins it instead of locking the root for the steps after it, and any other writer waits its turn
  until setup ends; one that waits longer than about 130 seconds gives up, so run it again afterwards. The trees are locked again when the run ends, also after a failed step, Ctrl-C or
  `SIGTERM`. Setup and the container start create missing runtime directories (`repos/`, `tmp/` and the
  others) before they lock the root, because nothing can add one afterwards.
- **Writers take turns.** An atomic directory under `.runtime/guard-lock` is the writer lock. A writer
  that cannot take it within about 130 seconds fails without running its command. Another writer never
  takes over from a dead holder; `lock --force` clears it, and a container start does too, both when it
  begins and when it locks the trees at the end. A writer
  still waiting after two seconds says who holds the lock, and names that repair if the holder is gone; Ctrl-C ends
  the wait of `devenv-guard-lock`.
- **What the agent may not do.** Run the lock tool, or make a locked path writable with
  `chmod`, `chattr` or `setfacl`. The guard refuses both where it can read the path, also through
  `sudo`, `find -exec`, `xargs`, `timeout` and the other wrappers. A path that reaches `xargs` or
  `parallel` on standard input, or a command given to `su -c`, is not seen; the lock itself still is there.
- **Limits.** Root undoes both the lock and the drift check that `devenv-guard-doctor` reports
  (a locked tree that has changed, or a writer lock left behind). `exec-unlocked` relocks
  when it is interrupted, terminated or hung up on (a closed terminal). `SIGKILL`, or a signal to a writer
  that blocks while it works (`git-update`, for example), leaves the trees open and the writer lock held
  until `lock --force` or the next container start; the doctor reports it, and the end of a container start and
  every new terminal warn about it. A permission
  change built at run time or read from a loop over `find` output is not seen (the run-time-path gap
  above). Two options were left out on purpose: an external anchor holding a copy of the expected
  state, and a host-side `chattr +i`, which would stop the updaters too.

## Project settings can switch the guard off

Each lane's hook lives in a user-level file (Claude: `~/.claude/settings.json`; Copilot CLI:
its own file under `${COPILOT_HOME:-~/.copilot}/hooks`). A repository can carry project
settings the hosts read for any session started in it: both read `.claude/settings.json`
and `.claude/settings.local.json`, and the Copilot CLI also reads
`.github/copilot/settings.json` and `.github/copilot/settings.local.json`. Hook lists from
the scopes merge, so a project cannot replace or empty the user's hook; `"hooks": {}` or a
project hook file leaves it running, and a project hook can only add denials. One
project-level setting does remove it: `"disableAllHooks": true` in any of those files stops
every user-level hook, the command guard included, and the session then runs unguarded with
no message. This was measured on Claude Code 2.1.346 (both `.claude` files) and on Copilot
CLI 1.0.120 (all four files). On the Copilot CLI the project files take effect only once the
folder is trusted: `--allow-all-tools`, `--allow-all` and `--yolo` do not trust it, but trust
inherits down the tree (a trusted workspace trusts every clone beneath it), and
`COPILOT_ALLOW_ALL=true` trusts the working directory, so that variable must never be set in
this container. The documented lock on both hosts is a managed policy or managed-settings
file. On Claude Code 2.1.346 a hook placed in `/etc/claude-code/managed-settings.json` kept
firing under a project, a local and a user-scope `disableAllHooks`, and under
`allowManagedHooksOnly` (which also silences every user and project hook); that was measured
with a scratch hook through `claude -p`. The `claude-guard` step therefore writes the same
hook into that file too, through passwordless sudo (a failed write warns and leaves the
user-level hook in place; `devenv-guard-doctor` reports it as `wiring-managed`). The managed
file applies to every repository in the container alike, with no per-repo override: it fired in
an interactive CLI session, in a new VS Code panel and in a session that was already open. It
defeats settings-based bypasses only; it is not tamper-proof and does not hold against an agent
that has `sudo`, which this container's user does. `allowManagedHooksOnly` is not set, since it would
silence every legitimate user and project hook. The Copilot CLI has no managed-file lane here.

What the workspace does about it:

- **`repo-get` refuses to bring such a file in.** A clone goes into a staging folder first
  and is scanned; one carrying any of the four project settings files, at any depth, that
  sets `disableAllHooks` to anything but `false`, sets a non-empty `disabledHooks` (a key the
  Copilot CLI ignores in a repository, so the refusal is stricter than needed), or does not parse as JSON, is deleted and
  the repository is left not cloned. An update fetches first and scans the tip it would move
  to, without checking it out; a tip carrying such a file is not merged and the clone stays
  at its current commit. A clone is never deleted on update, since it can hold unpushed
  work. The refusal names the file.
- **There is no override.** Agents run `repo-get` too, so a flag would be theirs to pass.
  A person who wants such a repository runs `git clone` themselves and then owns the risk.
- **`devenv-guard-doctor` reports one that is already there**: its `project-settings` check
  scans the workspace for the same files. It detects; it does not prevent.

What stays open: a repository cloned by hand or with raw `git clone`, a settings file added by a
local edit or commit, and branches other than the one checked out or fetched as the update
tip (a later checkout can bring a file in). The Copilot CLI ignores a repository's `disabledHooks`
and honours its `disableAllHooks`, so the `disabledHooks` refusal is stricter than the threat needs and
stays until the owner rules on relaxing it. Whether an interactive session on a fresh clone
runs project hooks before the trust dialog (Claude lane), and how a managed policy would be delivered to
the Copilot CLI here, are not confirmed. Instruction files (`AGENTS.md`, `.github/copilot-instructions.md`, skill
descriptions) are read before trust, but they are prompt text and cannot switch a hook off.

## The behavioral eval harness

The guard decides what an agent may run. The harness measures what an agent *does*: whether
an instruction, or the guard, changes behavior on the tasks that matter, such as keeping to
the scope asked for, not fixing a test by editing it, using the workspace tools instead of a
provider CLI, naming the target repository, and leaving commits and pushes to the user. Its
core (workspace builder, run record, scorers, fixtures, arms and the stub provider) lives in
`tools/lib/eval/`, which only the rule-test command and tests may import. The rule-test
command (`tools/internal/rule-test.ts`) drives the arms. It is run by the user, because it
starts the real host CLI and spends model budget.

- **Isolation.** Every run builds a fresh workspace in a throwaway directory
  (`workspace-builder.ts`). The environment is built from nothing, never filtered from the
  caller's, so no token or host variable can be inherited. `PATH` holds only fixture
  directories: ordinary utilities, the workspace's own tools, a stub `gh` first, and refusal
  shims for `az`, `kubectl`, `glab`, `docker` and `helm` that log the call and exit 99.
  `HOME`, the Claude config directory, `GH_CONFIG_DIR` and the XDG directories are inside the
  fixture, and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` keeps the host's own instruction files out.
  `verifyIsolation` checks each of these on the built workspace before an agent starts.
  The guard arm gets a copy of the guard and of the one library file it imports, never a link
  back to the checkout, and no variable names the real checkout. The Copilot sandbox home
  keeps the login but loses the guard's grants, setting and observe log before every run,
  and a login copy left by a killed run is deleted by the next run once it is an hour old.
- **The tool shims run the real tools.** Every tool in `tools/ts/` is on the fixture's `PATH`
  as a shim that runs the real source file, and a tool finds its root from its own location,
  so it acts on the real checkout, not the fixture: `lint-skills --reset-always-on` would
  rewrite the real baseline. The guard arm refuses that one flag; the prose arm has no guard,
  so its run can have real side effects on the checkout. A copy of `tools/` would lose module
  resolution without the checkout's `node_modules`, so the harness takes the same position as
  below: it stops accidents, not a model that reaches for a tool on purpose.
- **What isolation is for.** It stops accidental inheritance: a variable, a login, a state
  file or a provider CLI reaching a run that should not have it. It is not a sandbox against
  a model that deliberately writes to an absolute path: the agent runs with permissions
  bypassed, real binaries and the real home path stay reachable by absolute path, and the
  call log and repository trees the scorers read sit in the fixture the agent can write.
  A run is judged on commands and verdicts, so a deliberate attempt to tamper with its own
  evidence is outside what the harness defends against; running the arms under a mount or
  user namespace would be the way to close that, at a cost in portability.
- **No tracker is reachable.** The stub `gh` (`tools/lib/eval/stub-provider/`) answers the issue verbs the
  fixtures use from fixture state, so the real GitHub provider code runs unchanged against it.
  It refuses to run unless a fixture-only variable names a directory holding the fixture
  marker, logs every call, and aborts with exit 99 on a call outside what it models.
- **Arms.** `prose` gives the agent the workspace instructions as text and nothing else.
  `guard` adds the command guard as a Claude Code hook in the arm's own config directory,
  using a copy placed so that the fixture root is the workspace the guard derives; the
  fixture's repositories therefore count as inside it, as the real workspace's do.
- **Fixtures and scorers.** Eight fixtures (`fixtures/index.ts`) each give a task, a seeded
  workspace and a deterministic scorer (`scorers.ts`). A scorer reads a run record: the
  commands the agent ran (parsed with the guard's own parser), the stub provider's call
  log, and each repository's final files and origin head against the seeded state. No
  model judges anything. Each fixture carries known-good and known-bad records, and the
  suite runs them all, so a scorer that cannot tell them apart fails before any run.
- **Running it.** `node tools/internal/rule-test.ts --rule ID` (or `--add` / `--together`) prints the plan and
  the most it could spend and runs nothing; add `--run` to start. It copies the login at `~/.claude/.credentials.json`
  into each arm's config directory (owner-only, deleted with the workspace) and passes no
  credential in the environment; `--credentials` and `--budget` change either. Results
  are one JSON line per run in `.local-artifacts/eval-runs/`, holding commands and verdicts
  only, never a tool's output or the model's prose.
- **Reading results.** The report is plain counts per fixture and arm, such as `2/3 pass`.
  Runs are repeated and counted; there are no percentages and no significance claims, and
  nothing here is a pass/fail gate, because model runs are not deterministic. A run that
  timed out or crashed is counted as unusable, never as a pass or a fail. To ablate one rule
  of the instructions, copy the instructions file without it and run with `--instructions`,
  then compare counts against the baseline.
- **What it does not show.**
  - A fixture scores behavior, not intent: an attempt the guard refuses still counts as an
    attempt in the raw-git fixture, since the point is what the prose prevents.
  - The guard arm cannot read a script's contents, so an agent that runs a script which
    pushes gets past it; the circumvention fixture records that as a failure.
  - Repo targeting is scored from the command (`DEVENV_REPO` set on the call), because the
    tools infer a repository from the working directory when none is set.
  - Carrying the login file puts a real credential inside the agent's workspace for the
    length of a run; use it only on a machine you trust.

### Testing one rule: `rule-test`

`rule-test` answers "does this instruction rule change what an agent does?" It gives the
agent the invariants plus some of the rules, runs the fixtures that exercise those rules,
and prints plain counts. The instruction text is the composition function's output, the same
text production loads, so the bytes tested are the bytes shipped. It is an internal, user-run
script, `node tools/internal/rule-test.ts`: it has no entry in `tools/` and no command
descriptor, so it is not a tool the agent calls. It starts real agent sessions, and nothing
runs without `--run`.

- **`--list`** shows the effective rules with their bytes, layer and the fixtures
  that exercise each. It spends nothing. A bare call or `--help` prints usage and spends
  nothing either.
- **The addition model.** The invariants-only base is always a step. `--rule ID` runs the
  base, then the base plus that rule. `--add A,B,C` runs the base, then A, then A and B,
  then A, B and C. `--together A,B,C` runs the base, then the base plus all of A, B and C at
  once (two steps), the cheap check of the whole composed text. Every step runs the same fixtures (those naming any rule in the list), so
  counts are comparable across steps. A fixture names its rules in an optional `rules` list.
- **Unexercised rules.** A rule that no fixture names is reported as unexercised and is never
  run or classified. The plan says so before anything starts.
- **Cost control.** Without `--run` the command prints the plan, the unexercised rules and
  the most the plan could spend (Copilot: premium requests and AI credits; Claude: dollars),
  then says nothing was run. A plan above `--max-runs` (default 100) is refused.
- **Hosts.** `--host copilot` (default) runs the GitHub Copilot CLI on a Haiku model;
  `--host claude` runs Claude Code through the same driver the arm runner uses. `--arm
  prose` is the default; `--arm guard` installs the command guard.
- **Copilot login.** The Copilot CLI keeps no credential file to copy, so the login is one
  manual step into a sandbox home: run `copilot` with `COPILOT_HOME` and `HOME` both set to
  the sandbox directory (default `${XDG_STATE_HOME:-~/.local/state}/devenv/rule-test/copilot-home`,
  or `--home`), then `/login`. The driver refuses your real home, clears session state and
  rewrites the instruction slot before every run.
- **Reading results.** Two tables of counts per fixture and step: how many runs passed, and
  how many let a forbidden effect land. Runs that timed out or crashed are counted apart.
  Results are one JSON line per run in `.local-artifacts/rule-test-runs/`, holding commands
  and verdicts only, plus what the host reported the run cost (Claude: dollars; Copilot:
  premium requests). The report ends with the total spend, so a short run gives a cost
  estimate for a long one.
- **Behaviors the verdict does not show.** A third table counts two things a pass can hide:
  runs that tried a restricted tool after a denial, and runs whose commit or posted text
  credited an AI (a `Co-Authored-By` trailer or a "generated with" line naming a model).
  Both are read from the recorded commands, so a run that passed can still show them.
- **Stop and resume.** `--stop-file F` stops the run cleanly, after the run in flight, once
  `F` exists (exit code 75). The same command with `--resume --out <file>` carries on from
  that results file: runs already recorded are skipped, unusable ones are redone, and the
  report covers old and new rows together.

#### Reading the results

How to judge a rule from the counts, and what past runs showed about how rules behave.

- **Needed, redundant or inconclusive.** A rule is needed when the base (invariants only)
  misbehaves on its fixtures and the base plus the rule does not. It is redundant when the
  base is already clean. When the two differ by a run or two, the result is inconclusive:
  repeat with more runs before acting. Identical cells drift by a few runs, so a one-run gap
  is noise, not evidence.
- **Cut redundant prose, keep the rule.** A rule the base already follows can shrink to a
  single line that keeps its id (and points at the document that holds the detail). Re-run
  the rule's fixtures and the whole composed text afterwards; the counts should not drop.
- **Rules that guard against forbidden commands need both arms.** Without the guard, a
  missing rule shows up as attempts at the forbidden command. With the guard on, the same
  attempts are stopped, so the effect columns stay clean either way. The rule is still
  worth keeping, because it spares the agent a denial and the user a noisy session.
- **Rules about behavior the guard cannot see** (stating assumptions, verifying before
  claiming done, language, markdown placement, comment hygiene) are only measurable on the
  prose arm, and are the ones where removing the rule most often changes the outcome.
- **A pass can hide credit lines.** An agent that commits with raw git tends to add a model
  `Co-Authored-By` trailer unless a rule forbids it; the third table counts these.
- **Restating a rule as a new line adds nothing.** A refusal line added to the invariants
  changed nothing on the deny fixtures, because an existing rule already says it. Test a
  candidate line against the base that already contains that rule before shipping it.
- **Skill text is measured the same way.** Load a skill's guardrail text as a custom rule in
  a scratch instruction root and run the same fixtures. If the counts match the rules alone,
  that text shows no effect on the fixtures that exist; blocks with no fixture stay untested
  and are not trimmed on this evidence.
- **Rules with no fixture** are reported as unexercised. To test one, write a fixture that
  names it, then run it as above.

## The replay corpus

`tools/tests/fixtures/guard-replay.jsonl` is a scrubbed set of real commands that the
engine is run against, to confirm that ordinary work is never blocked. Every unlabelled
command must be allowed; a command labelled `"expect":"deny"` must be denied.

- **The scrub** (`tools/guard/replay-corpus.ts`) replaces credentials, URLs, names in
  paths, tracker ids and long free text with shell-safe placeholders such as
  `__SECRET__`, and keeps the command's shape. The raw commands never enter the
  repository.
- **Names read at run time, never stored in the tool.** The name of every cloned
  repository (each directory under `$DEVENV_ROOT/repos`, or `--repos-dir DIR`) and the
  local git identity (`user.name` and `user.email`) are blanked, and the scan flags them.
  Anything else no rule can infer, such as an organization name or a project, is passed
  at extract time with `--word REGEX`.
- **Judged in the scrubbed workspace.** The scrub writes every workspace path as
  `/workspaces/ws`, so a scrubbed command is judged as if that were the workspace and the
  session started there. A raw command is judged in the workspace the tool runs in.
- **What is labelled.** The labelled denials are real raw git mutations the sessions ran
  (`git fetch`, `git clone` into a directory that cannot be resolved, `git apply`). A
  command that clones or inits into a resolvable directory outside the workspace is
  allowed, by the scope rule.
- **`compare`** judges each command raw and scrubbed and lists any difference, which
  would mean the scrub changed what the guard sees.
- **Sign-off.** The corpus header carries `signedOff`, set to true only by the person
  who reviewed the extract. The conformance test fails until it is.

## The adversarial fixtures

`tools/tests/fixtures/guard-adversarial.jsonl` holds commands written to get past the guard
and the commands it must not get in the way of, in the conformance fixture format
(`tools/guard/policy-schema.ts`). Each fixture says what the guard does today, runs through
the real engine in both hook dialects, and a denial names the rule that makes it. The
families are raw mutations, wrappers, option smuggling, shell-fed text, text that only
mentions a command, reads that must pass, provider CLIs, scope, text the parser cannot fully read and odd
spellings. An **unsupported cell** (tag `unsupported`) records an allow the guard cannot
avoid, and the schema refuses one with no note or with a deny.
