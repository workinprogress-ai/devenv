# Command Guard

The command guard is a hook that looks at each terminal command an AI session is about
to run and refuses the ones that break a workspace rule, such as raw `git` mutations or
direct provider CLI calls. It catches accidents. It is not a security boundary: a
determined session can route around it, and commands hidden inside heredocs or scripts
are not visible to it.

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

The deny JSON is the nested form, written for the `PreToolUse` event in both dialects:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}
```

The reason is the same text in both channels, so whichever one the host reads, the model
sees the same message. The reason is written as an instruction that names the allowed
route first ("use `/devenv-commit`"), because hosts show it to the model verbatim and the
model follows it. It never contains a stack trace.

## Failure behavior

- **No path exits 1.** A top-level handler turns every failure into a deny with exit
  code `2` and an explanation on standard error. That covers an exception, an unhandled
  promise rejection, input that is not valid JSON, an unrecognized payload, a terminal
  call without a string `command`, and a failure while writing the output.
- **A guard defect blocks tool calls.** Denying on failure is deliberate: the alternative
  is a guard that looks installed and does nothing. The price is that a bug stops the
  session it protects, which is why installation is canary-checked and removal needs no
  AI help.
- **A missing script is a different failure.** If the host cannot start the engine at all,
  the outcome is the host's own crash behavior from the table. A canary, a command that
  must be denied, is the only way to tell a working guard from an absent one.

## Packaging

The hook script is TypeScript that Node runs directly (type stripping, no build step):
the hook command is `node tools/guard/engine.ts`. A single script serves every host;
there is no per-host copy. Imports carry the `.ts` extension and only erasable syntax is
allowed. Every module sits in `tools/guard/`, has no dependency outside Node and the
shared tier resolver (`tools/lib/domain/tier-resolve.ts`, which imports nothing), and
loads inside the guarded path, so a broken sibling is a deny like any other failure:

| File | Job |
|---|---|
| `engine.ts` | the hook entry point: payload, verdict, output, exit code |
| `parse.ts` | the shell-aware command parser |
| `tiers.ts`, `tiers.json` | the snapshot loader and the generated, local snapshot it reads |
| `rule.ts` | the shared rule types |
| `rules-tiers.ts` | the tier rule: a prohibited command is denied with its route |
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
- **parse**: what to do with a command the parser cannot read (`onProblem`, `deny` by
  default) and with a program name built at run time (`onDynamicProgram`, `allow` by
  default, so ordinary shell loops keep working).
- **scope**: where a git rule applies (see Where a git command lands).
- **heredoc**: the stance toward heredocs the guard cannot read (see Heredocs).

A malformed policy file is a deny, not a silent default (see Failure behavior).

## The command parser

Rules judge what `tools/guard/parse.ts` resolves, not the raw text. The parser has no
dependencies and understands enough shell to see through the usual wrappers: chains,
subshells, command substitutions, `bash -c` and `eval`, wrappers such as `env`, `sudo`,
`xargs` and `find -exec`, literal scripts piped into a shell, and heredoc bodies. It
tracks `cd` so a rule can tell which directory a command runs in. Nesting is limited to
eight levels; deeper than that is a parse problem and follows `onProblem`.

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
  new clone's manifest is picked up (`DEVENV_NO_SNAPSHOT_REFRESH=1` turns that off). A manual
  `git pull` is not hooked: `--check --only tier-snapshot` reports a stale snapshot. The
  guard answers through the shared resolver (`tools/lib/domain/tier-resolve.ts`), the same
  function the descriptor reader uses, proven equal to a recorded baseline over every
  declared name and invocation shape. `DEVENV_TIER_SNAPSHOT` redirects the file (a test
  seam). The guard never encodes the layer order; it reads only the resolved result.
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
- **Raw git** is declared `prohibited` with the route `repo-commit`, so every raw mutation
  is redirected to the sanctioned tool. `gh` is declared `prohibited` with the wrapper
  routes and its read forms. `az` is declared `mutating` with per-form tiers: its `devops`,
  `repos`, `boards` and `pipelines` forms are `prohibited` with a route (and grantable),
  while its cloud groups stay `mutating`.
- **Per-form tiers.** A descriptor may carry `forms`, each with a tier and, when prohibited,
  a route and an optional `grantable` mark. The most specific matching form wins (more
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
      route: "issue-* / pr-* wrappers"
      read-only-forms: ["mr list", "mr view"]
  ```

  A direct call to the provider's API with `curl` or `wget` is not classified: `curl` and
  `wget` are `read-only` and marked `egress`, which keeps them out of auto-approval.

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
- **Outside the repository.** The default is `$XDG_STATE_HOME/devenv/guard-observe.jsonl`
  (`~/.local/state/devenv/` when that is unset); `DEVENV_GUARD_OBSERVE_LOG` overrides the
  path. A path inside the workspace, by name or through a link, is refused, and nothing is
  written when the workspace root cannot be determined. The file is private to the user and
  stops growing at 1 MB.
- **Never part of the verdict.** The hook writes the log after it has answered, and every
  failure in it is swallowed.

## Grants

A prohibited command can be opened for a while, by the **user only**. A grant is a
situational decision, not a standing property of a skill, so the hook never needs to know
which skill is calling: it checks the grant file, not the caller.

- **Who grants.** The user, with `guard-grant UNIT [DURATION]` from a terminal
  ([Tooling-Standards](Tooling-Standards.md) has its output and exit codes). It refuses
  without a terminal, shows the unit and the duration, and writes only after the unit is typed
  back. An agent cannot run it: the guard refuses it (below).
- **Units.** One whole command (`kubectl`), which opens every prohibited use of it, or one
  declared form (`az pipelines`), which opens only that form. The unit must be `prohibited`
  and `grantable` in the descriptors, resolved through the shared resolver; `git` is not
  grantable, and a unit that is not exactly what the descriptors refuse is refused.
- **Expiry.** Time only, no use count: 30 minutes by default, 4 hours at most.
  `guard-grant --list` shows what is in force and `guard-grant --revoke UNIT` removes a grant.
- **Where.** One file per user, `${XDG_STATE_HOME:-~/.local/state}/devenv/guard-grants.json`,
  beside the observe log, private to the user.
- **What the engine does.** It reads the file on every call and keeps only grants of one unit
  with an expiry in the future and within the ceiling; a missing, unreadable or malformed file
  grants nothing, and never denies anything by itself. A valid grant allows its unit only if
  the descriptors still mark it grantable, and each granted use is written to the observe log
  with the kind `granted`. A granted command is allowed, not auto-approved: prohibited commands
  are never in the auto-approve list, so the host's own approval step still applies.
- **The deny text** carries one line telling the session not to reproduce a denied command
  through a script, an alias or an interpreter, and, for a grantable unit, the exact
  `guard-grant` command to hand the user. For a command that is not grantable it asks the user
  to run the command themselves.

Three hard-coded invariants protect the mechanism, and they are the only command-specific
code in the guard (no command, `git` included, is special-cased beyond them):

1. The engine refuses `guard-grant` from every agent call, independent of the descriptors and
   of any grant. A word that names it (by any file name, with or without a script extension)
   is refused unless the program only reads or inspects its arguments (`cat`, `rg`, `ls`,
   `eslint`, ...), so reading its source is fine and copying or launching it is not. Writing
   the grants file by a redirection, or handing its path to a program that does not only read,
   is refused the same way.
2. `guard-grant` refuses without a terminal and an explicit confirmation of unit and duration.
3. The engine validates every grant it reads and ignores the invalid ones.

**Accepted risk.** A grant is visible to every session of the same user on the machine for its
lifetime. The 30-minute default, the 4-hour ceiling, `--revoke`, the host's per-call approval
and the observe log limit it. Binding a grant to one session is the contingency if that proves
too loose.

## Installing the guard on the Claude lane

The guard is a PreToolUse hook on the `Bash` tool in `~/.claude/settings.json`. It is
**inert by default**: nothing is installed unless a machine-local flag exists.

- **The enable flag** is an empty file, `${XDG_CONFIG_HOME:-~/.config}/devenv/guard-enabled`,
  outside every repository. To turn the guard on, create it and run `setup claude-guard`
  (it also runs with the other setup steps at bootstrap):

  ```bash
  mkdir -p ~/.config/devenv && touch ~/.config/devenv/guard-enabled
  setup claude-guard
  guard-doctor
  ```

- **What the step does.** It converges to the flag. With the flag present it checks that the
  engine exists, that the tier snapshot is current (it refuses to install over a missing or
  stale one and prints the command that regenerates it), and that the engine passes its
  offline canary; only then does it write the settings. It adds one hook group
  (`matcher: Bash`, command `node <workspace>/tools/guard/engine.ts`, an absolute path because a
  hook runs in the project's directory) and sets `attribution` to empty `commit` and `pr`
  strings so Claude Code does not add its own attribution lines, unless the user has set
  `attribution` themselves. It owns nothing else in the file: other hooks, other events and
  other keys are carried unchanged, and a re-run replaces the guard's own entry instead of
  adding a second. A settings file that is not a JSON object is never rewritten. A settings
  file that is a link is written through.
- **Uninstalling needs no AI tool call.** Delete the flag and run `setup claude-guard`: it
  removes only the guard's own hook entry (and the attribution setting when it is exactly the
  empty one it wrote). Or edit `~/.claude/settings.json` by hand and delete the group whose
  command ends in `tools/guard/engine.ts`. A lost home lands in the same state: no flag, no
  hook.
- **`guard-doctor`** checks that the guard is standing, in three layers. The script contract
  runs the real engine offline against a canary snapshot (it refuses a prohibited command,
  allows an ordinary one, refuses input that is not JSON, and refuses everything when the
  snapshot is missing). The wiring check compares the hook with the flag, checks the snapshot
  and whether it is stale against the descriptors (with the command that regenerates it), and
  lists the grants in force with their time left. `guard-doctor --live` adds one real Claude
  call that tries a prohibited command and must be refused; it starts Claude and needs your
  login, so run it yourself. Exit code 0 means every check passed, 1 that one failed.
- **A hook that cannot start is the host's failure.** If the host cannot run the engine at
  all (a missing file), the outcome is the host's own crash behavior from the table at the
  top; the canary and `guard-doctor` are how that is noticed.
- **Payload fixtures.** `tools/tests/fixtures/guard-claude-payloads/` holds the Claude payload
  shapes the adapter (`tools/guard/adapter-claude.ts`) is tested against. They are
  **synthetic** (written from the measured table), not captured from a real run; replacing
  them with a capture is outstanding.

## What the guard is, and is not

The guard prevents accidents: a session that reaches for a raw mutation or a provider CLI
out of habit gets a message that names the allowed route. It is not containment. A
session that is trying to get around it can, and the guard does not pretend otherwise.

The commands it cannot judge are recorded as **unsupported cells** in
`tools/tests/fixtures/guard-adversarial.jsonl`: each is allowed today, carries a note, and
the suite fails the day one starts to be denied. The families:

- **Run-time construction.** A program name built from a variable, a glob or a command
  substitution (`$TOOL push`, `git$X push`) cannot be resolved. It is allowed and observed
  (`onDynamicProgram`).
- **Script files and downloaded code.** `bash script.sh`, `source`, `make push`,
  `npm run release` and `curl ... | bash` run text the guard does not read; only a literal
  script in the command text is seen.
- **Interpreter code.** `python3 -c`, `node -e`, `perl -e`, a here-string, and code piped
  into an interpreter are not read; an interpreter heredoc is allowed and observed.
- **Read forms with side effects.** An allowed read can run a program named by git
  configuration given on the command line (`git -c alias.log='!...' log`), by its options
  (`git grep -O`) or by its environment (`GIT_EXTERNAL_DIFF`), and can write a file
  (`git diff --output=`).
- **Variables set in an earlier statement.** An exported `GIT_DIR` from a previous command
  is not carried into the next.
- **Wrapper list.** The parser unwraps the wrappers it knows. A wrapper it does not know
  runs its payload unseen.
- **What grants do not cover.** The grant tool is refused when it is a command or a word of
  one (by any path, through `node`, `env`, `bash -c`, a chain or a heredoc). It is not
  refused when its name is assembled at run time (`node -e`, a glob), when a script file
  runs it, or when the grants file is edited through a file-edit tool the guard never
  sees. What holds then is the tool's own terminal and typed-confirmation gate, and the
  engine ignoring any grant that is expired, over the ceiling, not of one unit or not
  grantable.
- **Host coverage.** Only terminal tool calls are judged. File edits, and anything a host
  exposes through another tool, are out of scope.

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
mentions a command, reads that must pass, provider CLIs, scope, parse refusals and odd
spellings. An **unsupported cell** (tag `unsupported`) records an allow the guard cannot
avoid, and the schema refuses one with no note or with a deny.
