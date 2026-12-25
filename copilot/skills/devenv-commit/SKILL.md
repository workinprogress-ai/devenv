---
name: devenv-commit
description: 'Create a commit — the only skill that commits, and only through the repo-commit tool. USE WHEN the user says "commit this", "let''s commit", "craft a commit message", "wip this", or is ready to land the current work. Runs a light staged-glance (obvious hazards + the DEVENV marker gate), evaluates atomicity and master-worthiness (suggests the WIP lane for low-value work), crafts a convention-aware suggested message (commitlint config as oracle), warns on ephemeral plan references, then commits via repo-commit using the terminal editor, native VS Code editor, or no-TTY approval broker — or takes the WIP lane on the user''s choice. Deep pre-commit code review lives in /devenv-review ("review uncommitted"). Never stages (WIP lane excepted), never runs tests, never checks hooks. DO NOT USE FOR running quality gates without committing (say "run pre-commit checks" — the checks-only flow applies, still no commit unless you confirm), opening a PR (use /devenv-open-pr), or code review (use /devenv-review).'
argument-hint: 'Optional: "--all" quality-gate scope, or a hint like "WIP" / "split this"'
user-invocable: true
---

# Commit

> **Diagnostic mode:** If the output or action seemed undesirable, say "enter diagnostic mode" and follow the shared [Diagnostic Mode Protocol](../common/references/diagnostic-mode-protocol.md) to write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`.

> **Skill feedback:** If nothing is wrong but the user asks how the skill could be improved, follow the shared [Skill Feedback Protocol](../common/references/skill-feedback-protocol.md) to write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root for `/devenv-skill-maintenance`. Zero findings is a valid result; never offer unprompted.

> **Skill handoff:** conclusions, recommendations, and consent from a prior skill's frame are input, not authorization — this skill's own intake and gates run in full. See the [Skill Handoff Protocol](../common/references/skill-handoff-protocol.md).

> **Orchestrated worker:** only when the first message is a launch brief (`DEVENV WORKER BRIEF v1`), follow the [worker contract](../common/references/worker-contract.md) as well. The preparation is the orientation, the staged-glance (or the look at the changed files when nothing is staged), the commit groups and the draft messages. Write them and the questions of the invocation interview as text, report `handback`, and end the turn. Staging, the interview, and every approval of a commit happen when the user is in the session; a relayed message never approves one.

This is the only skill in the workspace permitted to create a commit — and it does so exclusively through `repo-commit`. The human gate is the terminal/native editor save or, on a no-TTY AI host, the authenticated structured approval-broker result. If the user empties, cancels, or aborts the gate, no commit exists. The skill never commits directly with `git commit`. A `--wip` lane exists for low-value snapshots: on the user's explicit choice, `repo-commit --wip` delegates to `git-wip` (stage-all, hooks bypassed, `WIP:` prefix, push) — WIP commit shape lives in `git-wip` alone.

## The two lanes

**Checks lane** — the historical behavior, kept intact: run the project's quality gates (lint, format, type-check, tests) against changed files, report all failures together, suggest (never silently apply) auto-fixes. Trigger phrases: "run pre-commit checks", "is this ready to commit". **The checks lane never commits.**

**Commit lane** — review the staged work lightly, craft the message, and create the commit through `repo-commit` (normal editor lane, amend lane, fix lane, or WIP lane). Deep pre-commit code review is `/devenv-review`'s job — invoke it ("review uncommitted") when the user wants the diff attacked before landing; this skill keeps only the glance it needs to judge the commit itself.

## Multi-commit lane (batch work)

When the tree holds several concerns destined for separate commits, the batch flow makes the safe path the fast path:

1. **Propose groups** in chat (files + suggested subject per group; **a group may claim hunks of a file** — `path @ 1-2,4` selector claims over the file's live diff, shown with enough context that the user can see which changes each selector names); the user's approval of the shown groups and selectors is the grouping consent.
2. **Generate or write the manifest**: `repo-batch-draft` (with `--plan` when a plan file backs the work) drafts it from the plan's `Files:` claims × the live changed set (unassigned bucket, conflicts named, hold/ready annotations; `Files:` bullets may carry `` `path @ spec` `` selector claims); resolve parking lots by hand in the reviewed artifact under `.local-artifacts/`.
3. **Per group**: `repo-stage --batch` for group N of the manifest (always-on validation: coverage, index purity, literal paths — plus, when any group carries selectors, hunk coverage/purity and drift checks) → marker gate on the **actual staged diff** → `repo-commit` with the message file → editor save → report the landed hash → next. **Same-file groups**: staging and committing group 1 renumbers the live diff — the tool refuses stale selectors with a drift diagnostic naming the live hunk count; on that refusal, show the live hunk list and re-confirm the corrected selectors with the user (never silently re-attribute). **Uncertainty-triggered staged-diff approval**: whenever partially-staged files leave any uncertainty about what will commit (renumbered selectors, hand-staged content mixed with selector staging, purity warnings), show `git diff --cached` in full and get explicit approval before `repo-commit`. An editor abort stops that commit; the remaining groups simply never stage — no sequence bookkeeping.

**Separability handback.** Some splits cannot be staged safely: entangled hunks (changes inside one hunk belonging to different concerns — U3 context merges changes ≤6 lines apart), refused file classes (binary / rename / new-file), or drift that correction cannot resolve. The tool refuses these closed with a named diagnostic — when it does, **stop and hand back**: (a) collapse the entangled concerns into one commit, (b) the user disentangles the working tree by hand and the flow re-runs, or (c) the user stages manually via path-mode `repo-stage`/`--patch`. Never auto-resolve, never fall back to whole-file staging silently.

**Late-content doctrine.** Attribution is file-level and timeless: a finding in a file already assigned to an uncommitted group rides along for free (hold the group, execute late — after any phase that can still feed it, per the manifest's readiness annotations). Already committed? HEAD → `repo-commit --amend`; an earlier local commit → `repo-commit --fix <ref>` (one operation: backup branch, autosquash fold, conflict auto-abort); **landed in master** → a plain master-relative `fix:` commit. Pushing does not close the fold window: this workflow's PR branches are rebased and force-pushed routinely (`--force-with-lease` is the standing discipline), so a pushed-but-unlanded commit stays foldable — after the fold the branch diverges from its remote and updates via `--force-with-lease`; a forgotten plain push fails non-FF (safe, remediable). Never raw `git rebase`.

**Belong-elsewhere rule (reverse direction).** The same attribution runs against the staged change itself, triggered by the fold-window report's overlap candidates: when the staged work (or a clearly separable part of it) belongs in an **earlier** commit on this branch — it completes, corrects, or extends what that commit introduced — surface the fold as the structured interview (options: fold into <target> via `repo-commit --amend`/`--fix <ref>` / land it as its own new commit / hold it in the batch flow instead). The report's file overlap puts specific commit names on the table; the user's own knowledge that a group extends an earlier commit's concern triggers the same interview even without overlap. The user chooses; the fold is never executed unbidden. The option exists while the target commit is **not yet in master** — pushed-or-not is irrelevant; once a commit has landed in master, folding is off the table (not offered) and the master-relative `fix:` commit is the only route. The tool's own preflight governs: if it refuses a fold, fall back to `fix:` — never work around the refusal.

## Invocation interview (commit lane, always)

At invocation, ask via the structured interview:

1. **Scope** — "Commit what's staged?" (yes, commit the staged work / no — wait, I'll stage first / checks only — no commit)
2. If staging is empty at invocation, surface it and offer the sanctioned routes (present via the structured interview): *"Nothing is staged. How do you want to stage?"* — (a) you stage manually, then tell me to proceed; (b) name the paths — I stage exactly those via `repo-stage` (path mode; your naming is the direct request); (c) I propose commit groups → you approve → I stage per group via `repo-stage --batch` (the batch flow, below). Raw `git add` stays forbidden in every route.

**WIP predecessor check (interview).** If `git log -1 --format=%s` shows the last commit starts with `WIP:`: this commit would sit on top of throwaway history that still needs to be squashed or unwipped. Ask: *"The last commit is a WIP snapshot. How do you want to proceed?"* — (a) proceed with a **normal commit** on top (the WIP gets squashed/unwipped later), (b) make this a **WIP commit too** (the WIP lane, below), or (c) stop so the user can `git-unwip` first. Never silently stack a permanent commit on un-wipped WIP history.

## Shared orientation (commit lane)

Run `skill-orient` at invocation for the staged/unstaged/untracked counts and any active plan (its context feeds message crafting).

## Staged-glance (commit lane — light, by design)

Glance at **what is staged** — `git diff --cached` — never the working tree at large. This is a commit-decision glance, not a code review; deep adversarial review of uncommitted work routes to [`/devenv-review`](../devenv-review/SKILL.md) ("review uncommitted").

- **Unstaged modifications** to files that also have staged changes → warn: *"foo.ts has staged changes AND further unstaged edits — only the staged state will commit."*
- **Untracked files** → list them; ask whether their absence is intentional (do not stage them, ever — the WIP lane's stage-all is the only sanctioned exception, and it requires the user's explicit WIP choice).
- **Obvious hazards only**: debug leftovers, commented-out code, conflict markers, generated files. Anything deeper → suggest `/devenv-review`.
- **DEVENV marker gate** (below) still applies in full.

**Questions beget questions.** When the glance surfaces something worth confirming — an unexpectedly large deletion, a file unrelated to the stated intent, a suspicious-looking constant — **ask before proposing the message**, batched into one structured interview. Don't interrogate over trivia — ask only what would change the message, the commit split, or the go-ahead.

## DEVENV marker gate (staged diff, blocking)

Run `devenv-marker-check` scoped to the staged files before proposing the commit:

- Any **plan-bounded `FIXME:DEVENV[...]`** marker added by this work → blocker: *"The staged diff introduces a FIXME marker — resolve it or convert it to the TODO form with a discharge condition before committing."*
- Any **condition-less `TODO:DEVENV[...]`** → blocker per the marker spec (a TODO without a discharge condition is a defect).
- Cross-plan `TODO:DEVENV[...]: ... — remove when <condition>` markers → sanctioned to ship; surface each in one line as a session constraint for the record.

## Atomicity and master-worthiness evaluation

Judge the staged work as a candidate for the permanent record:

- **Fold-window report (evaluation input — run before judging, single or batch).** Run `repo-commit --fold-window` (read-only: the branch's foldable commits — not landed in master per the fold-window boundary — each with its subject and the files it touched; if the flag is not present in the installed tool yet, derive the same data with `git log --format='%h %s' --name-only` over the fold window, fold base to HEAD). Cross-check the changed set against that file map: a changed file that an unlanded commit also touched is a **fold candidate** — name the specific commit when surfacing the belong-elsewhere interview below. Overlap is a hint, never a verdict: widely-touched files (docs, shared configs) overlap everything; the interview decides. Empty fold window → no fold options exist; skip the question silently.
- **Ready? (branch work)** — when HEAD is not master, judge whether the work is actually finished before recommending a permanent commit: atomically complete per the active plan (the tasks/AC this work implements are ticked and verified — not a half-done phase checkpoint) and complete by observation (no half-wired code, dangling references, or obviously missing pieces visible in the diff itself). In-flight or not-yet-atomic → recommend **waiting** (commit at the plan's next natural boundary) or the **WIP lane** (below) — the user decides; suggestion only, never executed unbidden. (On master this collapses into the master-worthiness check below — in-flight work is simply not master-worthy.)
- **Atomic?** One concern per commit. Mixed concerns → suggest splitting: **spell the split out in chat as a numbered commit sequence** — one entry per commit, in commit order, each carrying its suggested message and its exact file list as **full repo-root-relative paths** (stage them via `repo-stage`, never raw `git add`; add `@ hunk-spec` selectors when a group claims only part of a file) — so the recommendation itself is the plan and nothing about the split is left implicit. Let the user stage per group (or run the multi-commit lane: `repo-stage --batch` per group → `repo-commit` per group) and offer per-group commits through this skill.
- **Master-worthy?** Would we want this permanently in the record? Red flags: broken intermediate state, debugging scaffolding, throwaway experiments, changes whose message would have to apologize for them.
- **Low-value verdict → suggest alternatives, never execute them:** the WIP lane (`git-wip` — a temporary snapshot commit recoverable via `git-unwip`) for not-yet-worthy work; a pairing session (`/devenv-pair`) for work that needs reshaping before it's worth recording. Suggestion only — the user decides and runs the tool.

## Commit message crafting

Derive the suggestion from the staged diff, in the target repo's convention:

**Master-relative mergeability gate (pre-commit, advisory-hard).** Org repos merge
by rebase — every commit lands on master as its own unit ([Commit
Conventions](../../../docs/Commit-Conventions.md)). Before proposing the message,
assess the commit as if it were merging to master now:

- **Type is true relative to master** — `fix` means "fixes something on master",
  not "fixes the previous commit on this branch"; a commit that only exists to
  patch a sibling isn't mergeable and shouldn't be proposed as-is.
- **Self-contained** — subject and change stand alone; no dangling references to
  earlier branch-only commits.
- **No introduce-then-reverse breaking pair** — if this commit introduces something
  a later commit must undo (or vice versa), suggest restructuring before the commit
  enters history (the user runs any rebase; surface the suggestion).
- **No `WIP:` prefix outside the WIP lane** — WIP never reaches master; the merge
  tooling hard-rejects it.
When the assessment fails, propose the re-typed or restructured message (advisory-hard:
propose concretely, explain why — the user saving the editor remains the permission gate).

- **Oracle:** the repo's `commitlint.config.js` — read it; repos extend `@commit`lint/config-conventional` and may add custom types (this workspace's own config adds `major`/`minor`/`patch`). The config, not memory, is the authority on legal types. No commitlint config → conventional-commits defaults; say which convention you're following.
- **Docs-first repos — bump types, not `docs:`.** In a docs-first repo (specs, ADRs, plans, conventions) the content is the product and a plain `docs:` commit triggers no release — the explicit bump types `major`/`minor`/`patch` are the version driver. Detect in this order: (1) `detectRepoType <repo-name>` + `getTypeDocsFirst <type>` (from `tools/lib/domain/repos/types.ts`, over `tools/config/repo-types.yaml`) resolving the repo's type — `true` means docs-first (silent mode matters: the default prompts interactively on no match), (2) the repo's `package.json` carrying the `"docs-repo"` marker, (3) the `planning.*`/`docs.*` name pattern. When detected, pick the type by the classification principle in [Commit Conventions](../../../docs/Commit-Conventions.md#docs-first-repos) — briefly: reversed/removed/superseded live guidance or moved canonical paths → `major`; new documents/sections/additive guidance → `minor`; meaning-preserving rewording/fixes/findable restructuring → `patch`. Known-breaking work declares it (`major!` or a `BREAKING CHANGE:` footer); a commit qualifying at two levels takes the higher; genuinely ambiguous after that — one structured ask with the recommended type pre-selected, since the classification publishes a version. `chore:` has the same no-release trap as `docs:` there.
- **Subject:** `type(optional-scope): subject` — imperative mood, no trailing period. **Hard ceiling: 100 characters** (`config-conventional`'s header-max rejects longer subjects and the hook fails the commit); **target ≤ 72** so scope and the `(#N)` issue reference always fit inside the ceiling. Count the full header — type + scope + subject — not the subject alone; when the dominant change needs more than the target allows, that is a split signal (mixed changes, below), not a longer line.
- **Body:** default is no body — a well-written subject usually suffices. Add bullets only when the subject genuinely can't carry the information the record needs: a deliberate trade-off, a follow-up obligation, a second behavior change the subject can't name. **Bullets are changes made** — the concrete edits that break down what the title is saying (added X, removed Y, renamed Z→W, moved A to B, updated dependency D to V), in the same changes-made tense as the subject; per the canonical [body-format rule](../../../docs/Commit-Conventions.md#body-format-bullets-are-changes-made) they are **not** a description of how things now function — post-change state narration ("the service now validates…", "users can now…") belongs to release notes and living docs, not the commit. Run both mechanical tests on every drafted bullet: **(1) verb-led, imperative mood** — `change`, `add`, `remove`, `rename`, `move`, `widen`, `align`, `update` — matching the subject's mood; a bullet opening with a noun phrase ("one tree per root task with enforced single-parent…") is state description wearing a bullet — rewrite it as the edit ("align one tree per root task…") or cut it. **(2) No post-change behavior narration riding inside a bullet** — "delete preserves child promotion", "typed errors at creation": a bullet names the edit, not how the system behaves after it; behavior that genuinely needs recording goes to the consulted prose after the bullets, never smuggled into one. Bullets are **short `-` lines, never prose blobs** — one bullet per distinct change, one clause each; a paragraph-style body is a defect of the same class as an inventory. The diff is the detail; the bullets are the title's breakdown. **No bullet cap** — three accurate changes beat two stripped ones — but each bullet must earn its line: a change the subject already states takes no bullet, and the rationale behind a bullet belongs in the issue or the diff, not the body. **Never list files, functions, or task numbers in the body** — the commit's own file stats carry that record; a bullet names the *change*, not the file. **Two named bullet bans:** *restatement* — a bullet that paraphrases the subject adds zero information, cut it; *accompaniment* — "tests cover this", "docs updated", "types added": tests/docs/types riding along with a change are the default expectation, the diff shows them, they take no bullet. Run the per-bullet test before proposing: *would a reader of subject+diff lose anything without this bullet?* No → cut it. **A one-bullet body gets mandatory re-suspicion**: a title whose work decomposes into exactly one change doesn't need decomposition — the title already said it — so a lone bullet is the likeliest restatement of all; re-run the restatement ban and the per-bullet test on it explicitly, and expect the correct outcome to be no body. When every bullet fails the test, the right body is none — a subject-only commit is a correct outcome, never a deficiency, and is the expected shape for small mechanical changes. **Functional prose is exceptional and consulted:** a few sentences of functional description, placed **after** the bullets, are included only when a very important functional change genuinely needs documenting in the commit itself — and only after asking the user; it is never added unilaterally. Absent that bar, the body is bullets only.
- **Plan context:** when an active plan file exists (`.local-artifacts/Plan-*.md` in the repo), read its goals/ACs so the message describes how the change serves the whole, not just the diff mechanics. The plan informs the *message* — plan task numbers still never appear in it. When the active plan declares `commit_alignment: commit-aligned`, its `commit:` bullets are declared unit boundaries: check whether the staged work sits at or near one — if it matches a unit, align the suggested subject with the bullet's declared one; if the staged work straddles two units, suggest the split (the atomicity rule above applies, now with plan-informed boundaries). Under `commit-free` or no plan, granularity judgment is yours on the diff alone.
- **Mixed changes:** suggest split commits as the numbered sequence from the atomicity evaluation — one message per group, in order, with each group's files listed as full repo-root-relative paths (stage them via `repo-stage`, never raw `git add`; add `@ hunk-spec` selectors when a group claims only part of a file); the split is always shown in chat in full before any staging happens.

### Ephemeral-reference warning (message hygiene)

Before proposing the message, scan the draft for ephemeral workflow vocabulary: `Phase \d+`, `task \d+\.\d+`, `Plan-\d+`, `WIP`, `TODO`, `FIXME`, audit/report filenames, dates-as-annotations ("Phase 2 complete, all tests passing"). The commit is the permanent record: **durable information only** — what changed and why it matters, stated so it stays true after the workflow that produced it is forgotten. Workflow state belongs to the plan and the handbacks, not the history. Rewrite offenders as durable statements of what changed and why.

**Attribution is human-only.** Per the workflow principle (docs/Workflow.md), commit messages and trailers never attribute authorship or assistance to AI or a specific model — no `Co-Authored-By:` AI trailers, no "Generated with …" lines. Authorship is the engineer's, full stop.

**Issue references are durable — include them when applicable.** An issue number is permanent, resolvable history, not ephemeral workflow state. When the staged work demonstrably relates to an issue — it implements it, fixes it, or advances it — reference it: `(#N)` at the end of the subject line, or on the relevant body bullet. Relevance is the bar: cite the issues the commit genuinely touches (check the branch name, staged content, and any active plan's issue linkage); never decorate a commit with numbers it doesn't relate to.

**Repository-specific commit contracts are part of message crafting.** Before proposing the final message, inspect the target repository's commit hooks and documented commit conventions for mandatory trailers or message-only policy checks. A conventional subject is not enough when the target enforces additional body metadata. In this devenv repository, every real commit (outside the WIP exemption) must carry a valid `Devenv-Action` trailer; read [Dev-container environment](../../../docs/Dev-container-environment.md#devenv-action-commit-trailer), choose the lowest action actually required, and prefill it in the suggested message. Where the target exposes a read-only message validator, run it against the completed message file before `repo-commit`; for this repository use `tools/internal/commit-action-check --message-file <message-file>`. A missing required trailer is a message-crafting failure to fix before opening the editor, not something to discover after hooks and the test suite have run.

## Executing the commit — `repo-commit` only

When the craft is done, choose the host path from the actual session:

**Lane selection is the tool's, driven by TTY presence — not by AI-vs-human.** When the execution shell has a real TTY on both stdin and stdout, the editor lane applies even when an AI session drives the terminal (this workspace's persistent tool terminal is exactly that case): invoke `repo-commit` plainly and expect the configured editor (VS Code tab via `code --wait`, or a terminal editor) as the human gate. The approval broker exists for hosts that integrate without a TTY at all — there, and only there, the structured-prompt flow below is the gate. Passing `--approval-session` on a TTY session is silently inert: the tool ignores it and opens the editor. Never narrate a broker request the tool did not create.

- **TTY session:** present the suggested message in chat, then invoke `repo-commit` directly — **no pre-run confirmation interview**. The git editor opens pre-loaded with the suggestion, and the editor save is the permission gate. The user can edit the message freely there, empty it to decline, or abort.
- **No-TTY AI session:** use the approval broker flow below. The structured host prompt, not a chat acknowledgement, is the human gate. The first `repo-commit` invocation creates a pending request and does not commit.

```bash
repo-commit --file <message-file>   # preferred: write the message to a temp file, pass the path
repo-commit "<message>"             # short messages only — long argv strings risk shell mangling
```

**`--file` is the default shape for anything longer than a one-line subject**: write the suggested message to a temp file and pass the path — the file content becomes the editor's pre-load verbatim, immune to quoting/terminal mangling.

**No-TTY AI broker flow.** Generate an opaque approval-session token for this commit and keep it in this skill invocation. Invoke the normal or amend/reword lane with `--approval-session <token>` (for a new commit, use the normal `--file` or positional-message shape):

```bash
repo-commit --approval-session <token> --file <message-file>
repo-commit --approval-session <token> --amend
repo-commit --approval-session <token> --reword <ref>
```

The tool exits without committing and prints `approval-request=<path>`. Read that JSON request and verify its `protocolVersion`, `requestId`, `sessionId`, `lane`, `target`, repository identity, HEAD, staged digest, proposed message digest, proposed message, and expiry. Do not infer a request from output fragments or synthesize missing fields.

Present one structured host prompt with:

- repository root and the request's lane/target;
- the staged stat from the staged-glance;
- the exact proposed message in full;
- the request ID and expiry;
- choices: **approve as shown**, **edit and approve**, or **cancel**.

Only the structured prompt result is approval. Ordinary chat acknowledgement is not approval: a plain "yes", "looks good", editor-like chat acknowledgement, or message shown earlier in the conversation is never enough. When the user chooses edit-and-approve, collect the complete replacement message through the host prompt before continuing.

Write exactly one response JSON under `.local-artifacts/commit-approval-response-<requestId>.json`:

```json
{
  "protocolVersion": 1,
  "requestId": "<request requestId>",
  "sessionId": "<same opaque token>",
  "outcome": "approve",
  "finalMessage": "<exact user-approved message>",
  "finalMessageDigest": "<sha256 of finalMessage bytes>"
}
```

For cancel, write the same `protocolVersion`, `requestId`, and `sessionId` with `"outcome": "cancel"` and no message fields. The cancel path is terminal for this request: report no commit and do not retry.

Resume only the matching request:

```bash
repo-commit --approval-session <token> \
  --approval-request <request-path> \
  --approval-response <response-path>
```

The tool atomically consumes the pending request, rechecks repository/HEAD/staged/message identity, expires stale requests, and runs the normal Git hooks. A replay, mismatch, malformed response, timeout, transport failure, cancellation, or hook rejection is a stop — no retry with the same request. If implementation work changes the staged state, create a new approval request and ask again.

**VS Code-integrated shell fallback (no TTY).** The native VS Code-tab exception remains available when git config `core.editor` is exactly `code --wait`, a VS Code session is attached, and the real remote-cli is found under `~/.vscode-server`. The skill should prefer the broker flow for AI sessions; use the native tab only when the broker path is unavailable and the VS Code prerequisites are proven. Before invoking that native path, tell the user: *"A VS Code tab will open with the message. Close it to commit; to cancel, empty the message and save (closing an unchanged tab commits it)."*

**Wait for the tool's terminal verdict; never invent one from a timeout or partial tail.** Run `repo-commit` without an arbitrary caller deadline. This repository's hooks can run the full suite before the editor opens, and the human editor wait has no defensible duration cap. If the execution tool times out but reports that the command is still tracked/backgrounded, the commit is **still in progress**: do not interpret the last streamed line, a visible prompt, or unchanged HEAD as editor abort. Stop, wait for the tracked completion notification, and read that process's final verdict once. Only the tool's own terminal result (`commit created` or an explicit no-commit failure) closes the flow. Do not ask the editor-abort interview, retry, hand over a paste command, or run `git log` to guess state while the tracked process is still alive.

**WIP lane** (`repo-commit --wip` (`--staged-only` limits it to the index)): chosen explicitly by the user — their own words (`wip this`), the WIP-predecessor interview, or an accepted low-value-verdict suggestion. It delegates to `git-wip` — stages everything (unless `--staged-only`), bypasses hooks (the documented WIP exception), prefixes `WIP:`, pushes, and records `refs/wip/last`. The message produced has no conventional-commit prefix by design. There is no editor step on this lane — the user's explicit choice of the WIP lane IS the confirmation, so make sure the choice is unambiguous before invoking.

Contract of the tool (enforced by the tool, not just this skill):

- The suggested message is pre-loaded into the **git editor** on terminal/native-VS-Code paths. With a terminal, `repo-commit` uses the first usable editor from `GIT_EDITOR` → `core.editor` → the session's remote-cli tab (VS Code attached) → `code --wait` → `VISUAL` → `EDITOR` → `nano` — `nano` last, so the env-provided wrapper editors are never skipped for the bare terminal fallback. On no-TTY AI-host paths, the one-use approval broker replaces editor launch; the final user-approved message is fed to the exact normal/amend/reword lane after response verification. A non-interactive editor value is treated as unset on terminal paths. The tool refuses `-m`, `--yes`, and option-shaped bypasses.
- The commit is created from the **existing index only**; unstaged work is never swept in (the `--wip` lane's stage-all is git-wip's documented behavior, chosen explicitly by the user).
- The user may edit the message freely in the editor; **their saved text is the commit message** — the suggestion is a starting point.
- Editor emptied or aborted → no commit, staged state untouched. **This is the user declining — do not retry, do not hand back a paste-command.** One structured ask: *"Editor closed without a save — the commit didn't happen. Re-open the editor with the same message?"* (yes, retry / no, stop / edit the message first). Only a yes re-invokes `repo-commit`.
- **No-terminal broker refusal = stop or hand off explicitly.** When a broker request is unavailable because the host cannot collect structured user input, or `repo-commit` cannot validate the host path, no commit exists. Surface the exact reason. If the user chooses to continue in an interactive terminal, give the `repo-commit` call with the message file; otherwise stop. Never fake a terminal (no `script`, pty or expect wrapper), never supply or override an editor through `GIT_EDITOR`, `VISUAL`, `EDITOR`, or git config, and never convert refusal into approval.
- **Hook rejection = no commit = stop and surface.** A failing pre-commit hook makes `git commit` (and therefore `repo-commit`) exit non-zero — the tool reports "commit did not complete" and **no commit exists**, even though the editor opened and was saved. When that output (or any hook error text) appears: stop the flow, surface the hook error verbatim to the user, and let them fix it and re-invoke. Never continue narrating the commit as landed, never describe the editor as merely awaiting verification once this output exists, never bypass or work around the hook, never retry without the user's go-ahead.
- **Gate-fix proposal lane (the one sanctioned follow-on to a hook rejection).** Making the failing content genuinely pass is not a workaround — silently editing it is. After surfacing the error, if the fix is **mechanical** — exactly one right shape, single file, glanceable in chat (a stale link, a malformed marker, a lint-rule typo) — the skill may draft the fix and propose it: show the exact diff in chat, then one structured interview — *apply + stage + re-commit* / *I'll fix it myself* / *stop here*. Only an explicit yes applies it: `repo-stage` path mode (the yes is the direct request) staging exactly the shown file, then a fresh `repo-commit` — the editor gate applies to the retry exactly as to the first attempt. Never touch hook configs or anything that weakens a gate; anything judgment-shaped, multi-file, or arguable is not mechanical — hand it to the user or `/devenv-pair`.
- Hooks run normally on the normal lane — the tool never bypasses them (`--no-verify` appears nowhere in its vocabulary; the `--wip` lane's `-n` is git-wip's documented exception, not a flag this skill passes).

After the commit — and only on the tool's own success output ("commit created" plus the `%h %s` line): report the landed `hash subject`, and offer `/devenv-open-pr` if the branch's work is complete. Never fabricate the success line from expectation; the tool's output is the only evidence a commit exists.

## Checks lane detail (unchanged behavior)

**Scope:** default changed files only — staged or modified since `git merge-base HEAD <default-branch>`; `--all` overrides to whole-project. Group by project root (`package.json`, `*.csproj`, `pyproject.toml`, `Cargo.toml`, `go.mod`); resolve commands from README → package scripts → devenv conventions (`pnpm test`, `dotnet test`) → ask. If detection finds nothing, stop and ask — don't guess.

**Checks, all run, all reported together:** format → lint → type-check → tests. Per-tool failure sections with file:line links; suggest auto-fixes, apply only with confirm (one confirm per tool), re-run only the fixed tool.

**Compatibility Layer Gate** (checks lane and commit lane both): scan changed files for shim-like markers (`shim`, `compat`, `adapter`, `bridge`); newly added test-only compatibility shapes require explicit user approval of the workaround path — unapproved, the gate is not clear. Shared [workaround decision policy](../common/references/workaround-decision-policy.md).

**Sequence with the commit lane:** if the user wants both checks and a commit, run the checks first; any failure blocks the commit proposal until fixed or explicitly waived by the user.

## What this skill never does

- **Never runs `git commit` directly** — commits go through `repo-commit`, whose editor gate makes every normal commit human-confirmed.
- **Never stages with raw git** — staging goes through `repo-stage` on the approved batch (batch mode) or the user's explicit request (path mode); raw `git add` / `git restore --staged` stay forbidden (the `--wip` lane's stage-all happens inside git-wip, on the user's explicit WIP choice, not as a skill action).
- **Never bypasses with `--no-verify`** or equivalent skip flags; the normal lane doesn't, and the WIP lane's hook bypass lives inside git-wip where it's documented.
- **Never runs tests as a commit gate** and never checks whether hooks are installed — the pre-commit hook runs the suite anyway; infrastructure owns enforcement; the commit lane's gates are the marker gate and message hygiene, not test re-runs. One exception: **answering a question, not gating a commit** — when judging the staged work raises a concrete question (does it compile, does the deleted export still have callers), a targeted check that answers exactly that question may run (a grep, a build of the touched project); report the finding alongside the question that prompted it. Ritual suite runs and re-runs to "make sure" stay out — the hook owns those.
- **Never modifies hooks** (`.git/hooks/`, `.husky/`, …).
- **Never executes the WIP lane uninvited** — it runs only on the user's explicit choice from an interview; `git-wip` alone remains a suggestion for the user to run themselves.
- **Never re-runs all checks after a single auto-fix** — only the fixed tool.

> **Micro-fix lane:** an explicit user ask to fix one reported failure ("just fix that lint error for me") may run in-session under the shared [incidental implementation protocol](../common/references/incidental-implementation-protocol.md) (micro ceiling, supervised handback). The never-runs boundaries above still apply inside the lane. The [gate-fix proposal lane](#executing-the-commit--repo-commit-only) is the inverse shape — there the skill proposes and the user's structured-ask yes is the ask.

## Anti-patterns

- **Committing via raw `git commit` "since everything passed"** — the only commit path is `repo-commit`.
- **Staging anything unapproved** — raw `git add`, or staging via `repo-stage` without the user's explicit request (path mode) or approved batch manifest (batch mode); "helpfully" staging a stray file is the defect in both shapes. Sanctioned staging is always shown-then-approved.
- **Confirming the commit in chat prose** ("shall I run repo-commit?") — the confirm is a structured interview, always.
- **Passing long messages as one giant argv string** — use `--file`; the argv shape risks shell-quoting and terminal mangling.
- **Retrying after an editor abort, or handing back a paste-command** — abort is the user declining; one structured ask, then a clean re-invoke only on yes.
- **Stacking a permanent commit silently on WIP history** — the WIP-predecessor interview runs whenever the last commit is a WIP snapshot.
- **Treating an empty editor abort as a failure to retry** — it is the user declining the commit; stop (then the single structured ask above applies).
- **Continuing past a hook rejection** — a failed hook means no commit exists; surface the hook error and stop. Narrating onward ("the editor tab is open for you to verify") after the tool has already reported failure is a false report of the repository state.
- **Fixing hook-failing content silently** — drafting and applying a "correct" small edit to make a gate pass, unasked and unshown, is the clerk turning editor without a license; the only sanctioned shape is the gate-fix proposal lane (diff shown → structured yes → apply).
- **Sweeping unstaged changes into the commit** — the tool prevents it on the normal lane; the skill must not route around it.
- **Skipping the marker gate** because "it's just a small commit."
- **Ephemeral vocabulary in the message** ("Phase 2 complete, all tests passing") — the permanent record must read as durable history, not session bookkeeping.
- **Running deep code review inside the commit lane** — that's `/devenv-review`'s job ("review uncommitted"); this skill's glance exists only to judge the commit itself.
- **Executing the WIP lane for low-value work without the user's explicit choice** — suggest it in the interview; the user picks.
- **Running hooks/tests as a commit precondition** — not this skill's job (the checks lane exists because the user asked for it, not as a hidden gate); the pre-commit hook runs the suite regardless, and question-driven targeted checks are the only exception.
- **Stopping on first check failure** — run everything, report once.
- **Inventing commands** — if you can't detect a lint/test command, ask.
- **Suppressing or misclassifying failures** — report what the tool reported; match the project's strictness.

## Sibling skills

- `/devenv-open-pr` — once the work is committed and the branch is complete.
- `/devenv-review` — deep review of the diff; "review uncommitted" targets the staged + working-tree changes before they're committed (the recommended pre-commit review — two-session pattern, see the workflow docs).
- `/devenv-address-pr-comments` — if checks reveal issues that came from PR feedback.
- `/devenv-pair` / `/devenv-delegate` — execution skills; they never commit, and hand off here when the user says "commit this".

See the [Skills catalog](../common/references/skills-catalog.md) for the full list and decision tree.
