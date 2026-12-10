# Environment classes and the mutation matrix

Env-class awareness is registry-driven: the memory repo's
`envs/<app>/<env>/` registry is the authoritative class source. The class determines the
mutation policy — never the reverse, never assumed.

## The classes

| Class | Stakes |
|-------|--------|
| local | dev-only state; rebuildable |
| lower (staging) | shared pre-production state |
| upper (production) | customer-impacting state |

Class resolution: read the registry's entry for the app and environment
in question — one entry per registered deployment
(`envs/<app>/<env>/config.json`); the class is a field of that entry (via
the memory repo, resolved from `[ops]`). **No registry entry → guided
scan → classify → save** — the deployment is unknown, and the unknown
lane is a discovery flow, not a mutation lane. Class never comes from
cluster-name heuristics or vibes.

## The target: app, environment, context

A session's target is an **app** plus an **environment**, and the
registry key is both: the same environment name under two apps is two
entries with possibly different classes.

- **The app's handle is its infra repo**, passed explicitly as
  `--infra <path>` to every tool that targets an app (`srs`, `envctl`,
  `env-scan`, `obs-logs`). The infra repo's `app.yaml` names the app and
  its sibling roots. There is no default app and no ambient target:
  precedence is flag, then `app.yaml`, then a loud refusal — never an
  environment variable. The intake lists the declared apps (`ops-orient`)
  and the session records the one it works on.
- **The environment resolves to a kube context through the registry.**
  Every `kube-*` call carries `--context <kubecontext>` from the entry,
  every time, placed first — before the resource word and before any
  forwarded kubectl arguments (a later `--context` in `kube-pod-exec` or
  `kube-pod-console` goes to the in-pod command and kubectl silently uses
  the ambient context); the active kubeconfig context is never the target. An
  entry whose `kubecontext` is null or absent refuses the call (🛑,
  registry incomplete — complete the entry through the guided flow
  first).
- **An agent never ends a user's own sessions to make a call fit.** A
  refusal that names a quit-and-retry step (a `telepresence` daemon
  connected elsewhere, for example) is the user's call to make: print the
  step, do not run it.
- **Images change through `srs` only** (`deploy` / `reset`). A wrapper
  that edits a running workload's image directly does not exist: that is
  drift by construction.

## The mutation matrix

The matrix is class × risk. Fixed at design time (fork-shared); runtime
facts never relax it.

**The risk axis is derived from the declared tier, never a session's
adjective.** The oracle yields the tier; the row follows:

| Declared tier + shape | Row |
|---|---|
| `read-only` | read-only |
| `mutating`, built-in confirm-guard, routine + reversible (a pod restart) | trivial mutating |
| `mutating`, reversible, blast radius confined to the named target | low-risk mutating |
| `mutating`, blast radius beyond the target or irreversible | risky mutating |
| `destructive` | destructive |

The shape facts (confirm-guard? reversible? blast radius?) come from the
tool's own declaration and behavior — the wrapper family's guards are
declared in the descriptors; blast radius is the one judgment, and it is
**resolved conservatively**: when reversibility or blast radius is
unclear, the command lands in the *stricter* row. Never the reverse. A
session cannot talk a mutation down a row; ambiguity talks it up.

| | local | lower | upper |
|---|---|---|---|
| read-only | direct | direct | direct |
| trivial mutating | direct | direct (approve) | direct (approve) |
| low-risk mutating | direct | ladder | ladder |
| risky mutating | direct (approve) | ladder | ladder |
| destructive | approve | ladder | ladder |

- **direct**: run it, report what happened.
- **direct (approve)**: request a one-line confirmation and **wait for the
  user's explicit yes** — silence, acknowledgements, or navigation phrases
  are not approval (the same rule the hard decision gate applies to `🔶`).
  Built-in confirm-guards count only when they actually prompt: **never
  set `YES=1`, `FORCE_YES=1`, or any non-interactive bypass env var to
  satisfy a guard — that is defeating the guard, not confirming.**
- **licensed agent (`--yes`)**: when YOU are the licensed in-frame agent
  and the user already approved the action in conversation, the guarded
  mutating wrappers accept `--yes` — a per-invocation argv flag with a
  one-line confirmation printed to stdout (argv-visible in the
  transcript; the audit invariant). Ask-then-invoke only: the approval
  quote precedes the invocation, never after a failed `--yes`. The
  env-var prohibition above is unchanged — `YES=1` is guard-defeat and
  remains forbidden; `--yes` is the sanctioned channel. The wrapper's
  own scope (e.g. `kube-pod-restart <dep> --yes`) maps the legality —
  one command, one confirmation, nothing blanket.
- **ladder**: the escalation ladder below — user-executed or
  user-witnessed with explicit approval.

**Secrets rule (all classes):** a read that returns secret material
(`kubectl get secret`, sealed values, credential env vars) is read-only
but never direct in transcript: do not echo secret values into chat,
memory, or any file the user did not name. Reference the secret by name;
read values only when the user explicitly asks, and only into the
output surface they specify. The egress rule governs network data
movement; this governs **what crosses into the transcript**.

**A change of target re-opens class resolution.** Switching the app, the
environment, or the `--context` re-targets every subsequent command: the
class resolved at intake is stale the moment the target changes.
Re-resolve the class from the registry before any mutation after a
change — a local-class ruling never authorizes a mutation against a
different deployment. `kube-set-context` is not a targeting mechanism
here: it rewrites the user's kubeconfig (declared mutating) and leaves
`--context` calls unaffected.

## Preconditions

- **Guard state.** The command guard counts as installed when the lane
  of the host this session runs on is wired (plain file reads; do not call
  `guard-doctor`, which is declared mutating):
  - **Claude Code:** in `~/.claude/settings.json`, `hooks.PreToolUse` has
    exactly one entry with `matcher: "Bash"` whose `hooks[].command` is
    `node <workspace>/tools/guard/engine.ts || exit 2` (the path may be
    single-quoted). A setting in another scope that disables hooks would
    silence it: the file read proves "installed" only.
  - **Copilot CLI:** `${COPILOT_HOME:-~/.copilot}/hooks/devenv-guard.json` (`COPILOT_HOME` counts only when it is an absolute path; otherwise `~/.copilot`)
    holds exactly one `preToolUse` hook whose `bash` is that same
    `node <workspace>/tools/guard/engine.ts || exit 2` command (any other
    shape, or any other hook file, does not count).
  - **Any other host, or a host the session cannot name:** no lane is
    known, so the guard counts as off.

  File reads prove the lane is installed, not that this session loaded
  it: a host reads its hooks when it starts. The intake therefore states
  the result as "installed" and, before the first lower- or upper-class
  mutation of a session, asks the user to confirm the session started
  after the install (or to run `guard-doctor`).

  The flag file `${XDG_CONFIG_HOME:-~/.config}/devenv/guard-enabled` is how
  setup enables a lane, not a runtime switch: a wired lane enforces whether
  or not the flag still exists, and a flag with no wired lane means setup
  has not run (name `setup claude-guard` / `setup copilot-guard` — see
  `docs/Command-Guard.md`). With the guard off, every lower- and
  upper-class mutation refuses (🛑) — including gated runs and
  plan-following runs that reach those classes; local-class work,
  gated runs included, proceeds with a stated ⚠️; diagnosis stays
  available in every class. The check does not read snapshot freshness
  or grants — the intake tells the user to run `guard-doctor` for the
  full picture.

## The escalation ladder

For anything the matrix routes to the ladder:

1. **Short commands** (one-liners): present as an inline copyable block —
   the user reads it, runs it, or tells you to.
2. **Long sequences**: write a script under `tmp/` and open it in the
   user's editor (the `editor` tool) — reviewable before execution.
3. **Outputs land in files** both the user and the skill can read —
   never summarize-and-discard evidence.
4. **Explicit user bypass**: the user may unlock a risk-tiered lane
   ("run it yourself") — recorded, one incident class only, never a
   standing grant.

The ladder exists because upper-class mistakes are customer incidents.
It is not bureaucracy theater; it is the difference between "I broke
staging" and "I broke staging and the customer saw it."

## Unknown commands

An unknown command in any class is a stop for judgment (the census-gap
signal), not a default. Resolve the declaration first (see
[caution-vocabulary.md](./caution-vocabulary.md)); the mutation matrix
applies only to declared tiers.
