# Skill Conventions

Single source of truth for the shape of skills under `copilot/skills/`. New skills must consult this file before being authored. Maintained alongside the existing skills (`devenv-plan`, `devenv-pair`, `devenv-delegate`); patterns here are extracted from those.

> This file is **not** itself a skill. The leading underscore keeps it sorted above the actual skill folders and makes that visually obvious.

## File layout

```text
copilot/skills/<skill-name>/
├── SKILL.md           # required; `name` field must match folder name
└── references/        # optional; one level deep only
    └── *.md
```

- Folder name and YAML `name` field must match exactly.
- `references/` is for concrete artifacts (templates, cheatsheets, phrasing tables) — not for arbitrary prose. Push reference content out of `SKILL.md` only when it is reusable in isolation.
- Do **not** nest `references/` more than one level deep — the agent loader walks one level only.

## Frontmatter template

```yaml
---
name: <kebab-case-name>          # 1–64 chars; must match folder
description: '<see authoring guide below>'
argument-hint: '<optional one-line hint shown for slash invocation>'
user-invocable: true             # default; omit unless you need false
---
```

Optional advanced keys (use only if needed):

- `disable-model-invocation: true` — show as slash command but never auto-load.

## Description authoring guide

The `description` is the **only** signal the model uses to decide whether to auto-load a skill. It must be keyword-rich. Hard rules:

1. **Open with one sentence** that names what the skill does.
2. **Include a `USE WHEN` clause** with the exact trigger phrases users will say (in quotes).
3. **Include a `DO NOT USE FOR` clause** that names sibling skills it should defer to.
4. Keep the description to at most 1024 characters — the GitHub Copilot skill loader refuses to register a longer one, and lint-skills fails above that (SK003); trim toward 1000 for margin. The frontmatter must also parse as YAML (SK011): single-quote the `description:` value, doubling any apostrophe, whenever it contains a colon followed by a space.
5. Avoid markdown formatting in the description — it renders as plain text in skill pickers, so formatting that would leak raw (backticks, bold markers) should not be used. Slash-command names and plain words are fine.
6. Remember that every description loads into every session, not only when its skill runs, so it counts toward the always-on size ceiling that lint-skills enforces (SK013). Keep it to the triggers and the sibling redirects, and see the [always-on size ratchet](../../docs/Tooling-Standards.md#always-on-size-ratchet) before raising a ceiling.

Template:

```text
<One-sentence purpose>. USE WHEN the user says "<phrase 1>", "<phrase 2>", "<phrase 3>", or <situational trigger>. <One sentence on what the skill does mechanically>. DO NOT USE FOR <situation> (use `/<sibling-skill>`), <other situation>, or <yet another>.
```

See the existing skills for examples; copy the rhythm.

## SKILL.md body — section ordering

Use these headings, in this order, omitting any that don't apply. Keep section titles lowercase-friendly to look natural in chat output.

1. `# <Skill Title>` — friendly title (separate from the YAML `name`).
2. **One-paragraph purpose** below the title.
3. `## When to Use` — repeat the trigger phrases from the description; explicitly list "Do not use for" cases.
4. `## Core Principles` — the 3–5 hard rules the skill enforces.
5. `## Personality` (only when behavior dial differs from the agent default).
6. `## Procedure` or named procedure sections (Session Kickoff, Task Handoff, etc.) — the actual *what to do* of the skill.
7. `## Anti-patterns` — what the skill must not do.
8. Cross-links to sibling skills inline where natural (always relative paths).

## Progress tracking (derived view)

Progress is **computed, never stored**. Ground truth lives in task checkboxes, issue state, linked PRs, labels, and git. A stored percentage is a cache with no invalidation discipline; a parallel progress-report artifact duplicates ground truth and becomes curated noise. Reporting skills derive their numbers at query time (`plan-parse --summary` / `--census`), and executor skills never hand-count.

- **Canonical roll-up chain is issue → plans (direct + descendants).** A parent issue's plan set is its direct plans plus all descendant issues' plans (children found via the `--parent` link set at issue creation, plus task-list references). Roadmap step status is a separate derived view over issues — never combine the two aggregates (double-counting guard).
- **The only durable progress narrative is the `Progress:` snapshot line** that devenv-pair and devenv-delegate append to the existing wrap-up status comment:

  ```
  Progress: <done>/<total> tasks (<pct>%), phase <n> of <N> — <YYYY-MM-DD>
  ```

  Values come from `plan-parse --census` (or `--summary`) at draft time — never hand-counted. The ISO date suffix makes snapshot ordering body-derivable. The line rides in the existing confirm-then-post comment flow; no new ceremony.
- **Reporting honesty:** report plan **coverage** (plans existing / plans needed) before any percentage for unstarted scope — never report 0% for unstarted children; always show phase position alongside a percentage; surface issue/plan state drift as a risk callout — read-only consumers never reconcile it. Raw task counts come first; size-weighted percentages are a secondary lens.

## Superseding content

When a skill removes content it previously preserved (a specification item, roadmap step, plan task, or similar artifact), the rule is: **delete from the document clean**. Do not leave tombstone blocks, strikethroughs, or "Superseded by" blockquotes in the live document body — they add noise and are confusing to the AI on the next load.

History lives in its dedicated homes (the three-home rule):

- **Living documents** (specifications, blueprints, roadmaps, plans) — target state only. Superseded content is deleted clean; IDs never reflow, so gaps in numbering are expected and harmless. Blueprints, roadmaps, and plans state the rationale for their current shape inline, as current-state text (`We use X; Y was rejected because …`).
- **ADRs** (`docs/Decisions/ADR-NNN-<slug>.md` in the **planning repo**) — **specifications only**: the *why* for every significant specification decision or supersession. If a future implementer would ask why a specification item was removed, write an ADR naming the removed item and its replacement; otherwise delete silently. Blueprints, roadmaps, grooming documents, and plans never produce ADRs, and code repos never hold them. See [adr-template.md](./common/references/adr-template.md).
- **Git** — the *when*: what the removed content said and exactly when it disappeared.

Skills that follow this convention: `devenv-refine-specifications`, `devenv-refine-roadmap`, `devenv-refine-blueprint`, `devenv-refine-plan`. Grooming documents are the exception: they keep their own `## Revision History` convention.

## Artifact brevity rules

- **Log only material decisions.** ADRs (specifications only) are for significant decisions a future implementer would ask about. Skip ADRs for wording polish, checkbox ticks, and other mechanical churn — git records those.
- **Batch related edits.** If one pass makes several small changes of the same kind, cover them in one ADR instead of one ADR per tweak.
- **Keep one home for detail.** If a fact already lives in a phase summary, appendix, or task context, do not restate it in an ADR unless the decision itself is what matters.
- **Keep appendices bounded.** Appendix sections should be short, source-backed, and only include context not already captured in the main body. Push repetitive rationale into links or upstream artifacts.

## Standard local markdown folder (`.local-artifacts/`)

All local markdown that is NOT a shipped repo file lives in `.local-artifacts/` at the root of the target repo — never in the repo root. The folder is gitignored in every repo (see `.gitignore` templates). The folder holds four families:

| Family | Examples | Source of truth after the session |
|---|---|---|
| **Working copies of issue-published artifacts** | `Plan-issue-<N>-*.md`, `Grooming-*.md`, roadmap/spec scratch copies pulled via `issue-artifact-get` | The GitHub issue artifact — the local file is disposable once published |
| **Session memory** | `session_memory-*.md` (all planning-skill suffixes) | None — never published; retired when the skill's work completes |
| **Tour ledgers** | `tour-ledger-<topic>.md` written by `/devenv-chat` tours | None — never published; other skills read the findings, so check they are used before retiring it (`artifact-clean --tour`, confirmed per file) |
| **Ephemeral markdown** | `tmpN.md` scratch files, `tmp-<ticket number>-N.md` notes of orchestrated workers | None — consume-and-forget; `artifact-clean` keeps a worker's notes while its ticket is in work |

Rules:

- **One glob.** Working-copy probes check `<repo>/.local-artifacts/` (e.g. `.local-artifacts/Plan-issue-42-*.md`), not the repo root.
- **One ignore.** `.local-artifacts/` is committed to no repo; every repo's `.gitignore` (including all `template.*` repos) carries the entry.
- **One probe.** Existence checks for files in this folder are never answered by workspace search alone — the folder is gitignored, so default search tools return empty on it. Verify by direct filesystem check (`ls`/`test -f` on the canonical path), `skill-orient` (reports the active plan path), or `artifact-clean -l` (full family inventory). An empty search result on a convention path means *unknown*, not *absent*.
- **Offer-to-retire at wrap-up.** When an artifact is republished to its issue (`issue-artifact-upsert`) or a skill session that owns local files ends, list the stale `.local-artifacts/` files and offer deletion (y/n) — never auto-delete. Use `artifact-clean` for the sweep: it groups files into the families below, drops `tmpN.md` without confirmation, and confirms everything else. After publication the issue copy is authoritative; see the [issue-backed artifact edit protocol](#issue-backed-artifact-edit-protocol).
- **Out of scope:** deliverable-style docs that are the skill's own product — spike docs (`spike-NNN-*.md`), bug-hunt reports (`bug-hunt-*.md`), and technical-debt audits (`TECH_DEBT_AUDIT*.md`) live in `.local-artifacts/` with everything else but are retained deliverables, not cleanup fodder; specs/blueprints written into planning repos (`docs/Specifications/` etc.) are shipped files. Cleanup sweeps must not touch any of these.

## Issue-backed artifact edit protocol

When a skill must modify an artifact that already lives in a GitHub issue body or issue comment, use one common workflow:

1. **Pull to a local working copy first.** Materialize the current issue-backed artifact to a local file under `.local-artifacts/` (see the [standard local markdown folder](#standard-local-markdown-folder-local-artifacts)) before editing. A temp folder is acceptable only when the user explicitly asks for one.
2. **Edit locally until stable.** All iterations, drafts, and intermediate rewrites happen against the local working copy, not directly against the issue body/comment.
3. **Republish back to the original location.** Once the artifact is ready, push the local working copy back to the original issue body or issue comment using the appropriate wrapper/tooling.
4. **Offer to retire the working copy.** After publication the issue-hosted artifact is again the sole source of truth; offer (y/n) to delete the local working copy. Never auto-delete.

Working-copy rule:

- During the session, the pulled local file is the source of truth.
- The GitHub issue body/comment is the publication target, not the live editing surface.
- After publication, the local working copy is disposable; skills must name which copy is authoritative whenever both still exist.

Revision-history rule for issue-backed artifacts:

- Record one revision-history entry per user-visible refinement effort, not one entry per intermediate iteration.
- Intermediate drafting passes while converging on the final local working copy do not each get their own revision entry.

Authoring rule:

- Skills that support issue-backed artifact edits should reference this protocol rather than inventing their own pull/edit/push flow.

## Decision-package parity gate

For semantic updates that resolve or clarify a design/plan question, treat the edit as one decision package and require parity before reporting completion.

Decision package minimums:

1. **Decision source** updated (for example, confirmed-decision row).
2. **Matched question state** updated (resolved-question text or pending-question status/details).
3. **Revision-history reason** updated with the semantic delta.

Required parity checks before completion:

- Lifecycle lane coverage is mirrored between decision and question text.
- Ownership boundary is mirrored between decision and question text.
- Failure mode expectations are mirrored between decision and question text.
- Scope exclusions/non-goals are mirrored between decision and question text.

Blocker rule:

- If a semantic change updates only one side (decision or question), do not mark complete. Keep status in progress until the package is reconciled.

Concurrent-edit rule:

- If the artifact changed during iteration, rerun a final section-level read of the relevant decision/question sections and repeat the parity checks before closing.

## Interrogative intent gate for execution skills

Execution-oriented skills must not treat question-shaped prompts as implementation directives by default.

Required behavior before mutating actions:

1. Classify the latest user turn as discussion/question, explicit implementation directive, or ambiguous.
2. If discussion/question intent (for example: "can we", "should we", "is this feasible", "what do you think"), provide analysis/options only and do not mutate.
3. If ambiguous, ask one direct clarification question and stop.
4. Only explicit implementation directives authorize mutation.

Re-arming rule:

- After a discussion/question turn, generic acknowledgements/navigation phrases ("continue", "go ahead", "sounds good", "what's next") do not by themselves authorize mutation.
- Require an explicit implementation directive for the concrete chunk before proceeding.

## Direct query style (questions and selections)

When a skill's flow needs user input, prefer **direct structured queries** (`vscode_askQuestions`) over outputting prose and waiting for a typed response — for both shapes:

**Scope:** this rule applies at *every* asking point — kickoff, commissioning, scope confirmation, mid-phase stops, handback options — not only mid-phase stops. A prose question template embedded in a skill demonstrates the *content* of the ask (options, meanings); it does not override this format rule. When embedding a prose question template in a skill, annotate it with "present via the structured interview when the query is bounded" so the template cannot shadow this rule.

- **Simple questions:** a short series of one or more direct, bounded queries unlikely to need much back-and-forth.
- **List selections:** any ask where the user picks from a bounded option set (Y/N, Y/N/choose-subset, A/B/C menus, apply/skip/both/neither). Present the options as selectable choices with freeform input allowed; state the necessary context in chat first so the choices are self-explanatory.

**Referenced-material rule.** When a question references material — acceptance criteria, phase outlines, trade-off option sets, diffs, findings, report excerpts — present that material in chat, fully formatted and labeled with stable IDs, in the same turn immediately before invoking the question tool. The questions then reference the labels ("Which of AC-2/AC-4 above should change?"), never re-embed the material into the question fields. Use rendered markdown by default; use fenced blocks only for exact-format content (command output, diffs, code, alignment-sensitive layouts). With multiple questions, present all referenced material first, ordered to match the questions — or split into sequential material-plus-question invocations when the combined material exceeds roughly a screen. Self-contained questions whose options carry their own context skip the preamble; do not manufacture material. Each question whose material lives in chat carries a one-line pointer in its `message` field (e.g. "See the AC list above — AC-1..AC-5 marked *(inferred)*").

Boundary: the structured query is for **answers and selections, not conversations**. Prose-and-wait remains correct for open-ended discussion, trade-off weighing, and flows that deliberately accept free-form adjustment — pair the structured query with freeform input rather than forcing choices there. Hard `🔶` decision gates still follow the decision-resolution protocol; the query tool is a presentation form, not an approval shortcut.

## Reground identity gate

When a user asks to reground/reload/refocus, execution skills must preserve current skill identity.

Required behavior:

1. Treat active-skill provenance as authoritative (session state or explicit active-skill marker).
2. Reground only to that exact skill; do not pick a different skill from heuristics about phase/task language.
3. Only switch skills when the user explicitly names the target skill.
4. If provenance is uncertain, ask one direct confirmation question before loading any skill file.

Hard rule:

- Never change skill identity during reground.

## Successor selection gate

Any skill that recommends or names a successor skill at handoff must select it from artifact state, not from vocabulary familiarity.

Required behavior at the handoff decision point:

1. Check whether the successor's target artifact already exists (plan file or plan artifact on the issue, blueprint file, specifications doc, grooming doc, etc.).
2. No artifact yet → route to the **create** skill (`/devenv-plan`, `/devenv-create-blueprint`, ...).
3. Artifact exists and needs alignment → route to the **refine** skill (`/devenv-refine-plan`, ...).
4. Naming frequency of successor skills inside the current skill's prose is not evidence — never let it override the state check.

## When to push content into `references/`

Push to a reference file when **all** of:

- The content is a concrete artifact (template, cheatsheet, phrasing table, CLI map).
- A future AI loading the skill might want to copy it verbatim.
- It would balloon `SKILL.md` past ~300 lines.

Keep in `SKILL.md` when:

- It's procedural language ("first do X, then Y").
- It's a short list (< ~10 items).
- It defines the skill's behavior contract (principles, anti-patterns, personality).

## Confirmation flow (write commands)

Any command that mutates external state — `issue-comment`, `issue-update`, `issue-create`, `pr-comment`, `pr-create-for-review` — follows the same flow:

1. **Draft** the payload (comment text, body, etc.).
2. **Show** it in chat.
3. **Ask** for explicit "yes" (one specific question, not "any objections?").
4. **Run** the wrapper. Every GitHub operation has a wrapper path (the tool coverage list in `copilot/copilot-instructions.md`); if an operation is not covered, surface it as a tooling gap for the user to resolve — never fall back to `gh`.
5. **Surface** the result (issue/PR number, URL).

If the command shape or target is genuinely uncertain, prefer `--dry-run` first.
Do not re-check tool existence, run ad-hoc `--help`, or insert a default `--dry-run` once the correct wrapper, target artifact, and payload are already established.

**Plan-artifact pre-upsert lint gate (required):** before any `issue-artifact-upsert` of a **plan** artifact, run `plan-parse <plan-file> --lint --require-header`. Lint errors block the upsert until fixed; the user may explicitly accept publishing a plan with lint errors as a documented deviation, but never silently. Warnings surface for awareness without blocking. Non-plan artifact types (roadmaps, grooming docs) do not run the plan lint — their structural rules differ.

## Artifact Identity Convention

For skills that produce persisted artifacts (local markdown files or GitHub issue comments), use a stable deterministic document identity. Do not use heading-prefix or fuzzy matching.

Required rules:

1. Every persisted artifact must include the metadata block at the top of the artifact body (compose with `artifact-header <file> --set key=value` where a header is being assembled or repaired; `issue-artifact-upsert` stamps `updated_at_utc` automatically on publish):

```markdown
<!-- DEVENV_ARTIFACT_V1
doc_id: <deterministic doc id>
artifact_type: <artifact-type>
artifact_scope: issue-comment | local-file
issue_number: <N | none>
source_file: <workspace-relative file path>
updated_at_utc: <ISO-8601>
-->
```

2. `doc_id` must be deterministic for the same artifact identity and must appear within the first 256 characters. Read `doc_id` (or any header key) from existing files via `artifact-header <file> --field <key>`; read/verify the whole header via `artifact-header <file>`; bump `updated_at_utc` via `artifact-header <file> --stamp` — never hand-parse or hand-edit the metadata block.
3. For issue-comment artifacts, include `doc_id: <value>` in the file header. The value should follow this deterministic format:
    - `dv1:<owner>/<repo>:issue-<N>:<artifact-type>:<artifact-slug>`
    - `<artifact-slug>` should be derived from the artifact filename stem or topic, kept stable across updates for the same artifact.
4. For local-file artifacts (no issue comment target), use this deterministic format in file header:
    - `dv1:<owner>/<repo>:local:<artifact-type>:<artifact-slug>`
    - `<artifact-slug>` should be derived from the artifact filename stem.
5. **Dashed keys.** A few older artifacts carry dashed-form doc_ids (`dv1:<owner-repo>:...`). They resolve fine — `issue-artifact-upsert`/`get`/`select` treat doc_id as an opaque exact-string key — but never generate doc_ids in that form; `issue-artifact-doc-id` emits the slash form only.
6. For issue-comment publication, post via `issue-artifact-upsert` (not manual `issue-comment-list` / `issue-comment-update` matching). Tool automatically extracts `doc_id` from file header.
7. If upsert reports duplicate `doc_id` conflict, stop and ask the user which comment ID is canonical before continuing.
8. **Planning-repo key (optional, for work governed by a planning repo).** The workspace has multiple planning repos — one per project — so artifacts that participate in a governed hierarchy (epics, roadmaps, grooming documents, and plans/grooming slices created from them) carry the back-link in their header:

    ```
    planning_repo: <owner>/<planning-repo>
    ```

    - Stamp it when the artifact is created from a known planning context (roadmap step → plan, grooming attack-plan row → slice plan, epic → grooming) or when a session first resolves the planning repo for an existing artifact that lacks the key (`artifact-header <file> --set planning_repo=<owner>/<repo>`).
    - Issue-backed artifacts whose `doc_id` already targets the planning repo (`dv1:<owner>/<planning-repo>:issue-<N>:...`) are self-locating — the key is for the **cross-repo** case: an artifact living in (or targeting) a component repo whose epic/grooming/roadmap lives elsewhere.
    - The key is a routing hint, never an override: it tells issue/artifact calls where the parent hierarchy lives; it does not change the artifact's own repo (which `doc_id` already encodes).
    - `planning_repo: none` is the sanctioned value for standalone ungoverned work: `plan-parse --lint --require-header` accepts it, and `plan-parse --summary` normalizes it to JSON `null` (same as absence). Equivalent to omitting the key; use whichever reads better in the artifact.
9. **Target-repos key (plans).** A plan states the repositories its execution may write to in its header:

    ```
    target_repos: <owner>/<repo>[, <owner>/<repo>…]
    ```

    - `/devenv-plan` writes it in every new plan, from the same answer that fills the readable **Target repo** line. The readable line stays for people; tools read only the header key.
    - `plan-parse --approval` includes it in the fingerprint of an approved agenda, so a plan without the key cannot be started as an orchestrated delegate run until the key is added (`artifact-header <file> --set target_repos=<owner>/<repo>`).
    - It is a comma-separated list of `owner/repo`, in any order; the fingerprint sorts it.

Skills should keep only artifact-specific mapping details locally (artifact type, slug source, source file) and reference this convention for common behavior.

## Ephemeral markdown files (`tmpN.md`)

Not every markdown a skill writes is a persisted artifact. When the user asks for a temporary markdown file, or the use case is clearly ephemeral — content that exists only to convey information for immediate use (a bug description to paste into an issue, a feature request for a backing library, a scratch summary) — write it to `.local-artifacts/tmpN.md` in the active repository (see the [standard local markdown folder](#standard-local-markdown-folder-local-artifacts)), where `N` is an incrementing number.

- **Orchestrated work.** The formats that sessions started by `/devenv-orchestrate` share are in [worker-contract.md](./common/references/worker-contract.md), [wave-format.md](./common/references/wave-format.md) and [run-sheet-format.md](./common/references/run-sheet-format.md). A worker names its temporary markdown `tmp-<ticket number>-N.md`.
- Check existing `tmp*.md` files in `.local-artifacts/` first and use the next free number; `next-id --reserve` also creates the file, so that two sessions in one repo never get the same name. Do not overwrite an existing tmp markdown unless it is clearly safe to do so.
- These files are routinely deleted or modified by the user between sessions — never assume you know what a `tmpN.md` contains; re-read it before any overwrite or reuse.
- Ephemeral files are not persisted artifacts: no `DEVENV_ARTIFACT_V1` header, no `doc_id`, and they are not republished via `issue-artifact-upsert`.
- Boundary with the Artifact Identity Convention: if the content will outlive the immediate exchange (plans, grooming documents, research findings, roadmaps, session coordination registry files), it is a persisted artifact and follows that convention instead. When classification is ambiguous, ask the user one direct question.

## Tooling discipline

- **The AI never runs `gh` directly — for any GitHub domain.** Issue operations: `issue-*` tools exclusively (unconditional, reads and writes). PR, project, Actions, and repository-inspection operations: their wrappers. If an operation is not covered by any wrapper, surface it as a tooling gap and let the user decide — `gh` is not a fallback.

- Wrapper signatures are standardized in [`_tools-reference.md`](./_tools-reference.md) — it is the complete invocation reference; consult it instead of running ad-hoc `--help` during execution.

### Repo-targeting guard (required for issue/artifact calls)

Issue and artifact wrappers resolve their target repo from the environment — `DEVENV_REPO` if set, else the configured org + current directory's repo name. That means **the terminal's location silently decides which repo a call hits**, and a session running from the workspace root or the devenv repo itself will aim every call at the wrong repo.

Required behavior before any `issue-*` / `pr-*` / `project-*` / artifact call:

0. **Provider qualifier first** — before a target-scoped wrapper family's first call in a session, run `provider-explain <family>`; it states the active provider's own requirements (identifier scoping, repo-target needs per read/write, credentials, gates) from the provider module. The fallback when the tool is unavailable: read `[provider] name` and apply the split — on GitHub, issue numbers are per-repo, so an issue call without a repo target is ambiguous and must be resolved first; on project-scoped providers (azure), work-item ids are org/project-global: reads and writes need no repo target (org + project resolve from config). The per-call gate that still applies everywhere is the wrapper's own git-context check (in a git repository; devenv-repo refusal) — what "requires a repo" is the wrapper gate, not the provider API.
0b. **Try a side-effect-free read before asking.** When repo/number ambiguity is suspected but the provider is project-scoped (or the target is otherwise inferable), a read-only call (`issue-get`, `issue-artifact-list`) may run first and a not-found result reported — that beats guessing past it with a clarifying question. Never do this for writes.
1. **Resolve the target repo for the call** from the work's context: the issue's repo (from user input, plan/branch references, or the `repos/` folder the work lives in), the planning repo for epics/roadmaps/upstream-impact issues, or the component repo for plan/PR work. When multiple repos are in play, resolve each call's target individually. On project-scoped providers this resolution is only needed for repo-scoped verbs (pr/repo families) — not for issue reads/writes.
2. **Planning-repo resolution chain** (there are many planning repos — one per project; never assume a fixed one). Resolve in order, stopping at the first hit:
   1. The active artifact's `DEVENV_ARTIFACT_V1` header: `planning_repo: <owner>/<repo>` (see the [Artifact Identity Convention](#artifact-identity-convention)).
   2. The linked upstream artifact (grooming doc, roadmap, epic): its `doc_id` repo segment (`dv1:<owner>/<repo>:...`) or its own `planning_repo` key.
   3. The `repos/` folder the work lives in: a cloned `planning.*` repo among the work's linked repos — confirm with the user when more than one candidate matches.
   4. Ask the user which planning repo governs the work — then stamp it on the active artifact (`artifact-header --set planning_repo=...`) so it is never re-derived.
3. **State it, then set it**: set the call's target repo explicitly — **`DEVENV_REPO=<owner>/<repo>` as an env-prefix on the call** (per call, or once per command block when the whole block targets one repo — re-stated at every new target). `cd` positions the terminal for file work (the [working-directory guard](#working-directory-guard-required)); it is **never a targeting mechanism** — cwd fallback is the resolver's last resort, never something a skill session relies on by silence. Do not rely on inherited terminal state, cwd location, or an env var set for a previous, different target.
4. **The devenv-repo refusal is a routing signal, not an obstacle.** When a wrapper errors with "the current repository appears to be the devenv repository", the fix is to target the actual project repo — **never** to add `--devenv`. That flag is reserved for work that is genuinely about the devenv repo itself (its skills, tooling, docs); using it to push through the safety check aims the call at the devenv repo and away from the real target.
5. If the target repo cannot be resolved confidently, ask one direct clarification question before running the call.

Anti-pattern: running `issue-*` from the workspace root with no `DEVENV_REPO`, then "fixing" the refusal with `--devenv` — the call now queries the wrong repo and the answer is silently misleading (issue not found, empty artifact lists).

### Working-directory guard (required)

Before running any repo-scoped command (wrappers, `gh`, build/test, or scripts), ensure the terminal is in the correct target repo root.

Required behavior:

1. Identify the target repo root for the current step.
2. Change to that directory explicitly before running the command block.
3. If running commands across multiple repos, isolate each block with explicit directory transitions (for example `pushd`/`popd`).
4. Do not rely on inherited terminal state from prior commands.

If the correct repo root is ambiguous, ask one direct clarification question before executing mutating or stateful commands.

## Workspace source discovery

When exploring the org's code, prefer local source under `repos/` before any package decompilation or metadata-only inspection.

- Treat `repos/` as the default home for cloned org libraries, services, and related packages.
- For service-specific framework/source discovery rules, follow the routing in the knowledge repo's orchestration file (`orchestration.md` at the configured Copilot knowledge location).
- More generally, assume org packages may exist under `repos/` unless proven otherwise.
- If the needed repo is not present under `repos/`, ask the user to clone it rather than decompiling a NuGet package as the primary exploration path.
- Use decompilation only as a fallback when source is genuinely unavailable and note that limitation explicitly.

Wrapper inventory (as of authoring):

- Issues: `issue-create`, `issue-create-batch`, `issue-list`, `issue-search`, `issue-update` (incl. `--add-label`/`--remove-label`), `issue-close`, `issue-comment`, `issue-comment-list`, `issue-comment-update`, `issue-get`, `issue-triage`, `issue-select`, `issue-label-create`, `issue-label-list`, `issue-artifact-doc-id`, `issue-artifact-get`, `issue-artifact-list`, `issue-artifact-select`, `issue-artifact-upsert`
- PRs: `pr-create-for-review`, `pr-merge`, `pr-cleanup-review-branches`, `pr-get-review-link`, `pr-get-merge-link` — plus added: `pr-get`, `pr-comment`, `pr-diff`, `pr-list`, `pr-review-comment`, `pr-threads-get`, `pr-thread-reply`, `pr-thread-resolve`
- Projects: `project-add-issue`, `project-update-issue`, `project-list-for-issue`

## Skill-facing wrapper maintenance checklist

Whenever a wrapper is added, renamed, or its call pattern changes, update all of these in the same effort:

1. The script usage/help text in `tools/ts/<name>.ts`
2. The shared skill-facing reference in [`_tools-reference.md`](./_tools-reference.md)
3. Any shared wrapper inventory in this file
4. Any skill docs or shared references that show concrete invocation examples
5. Repo docs that expose the tool to users when applicable (`docs/Additional-Tooling.md`, issue/project docs, quick references)

Do not leave a wrapper usable only via runtime `--help`. If a skill is expected to call it, its stable invocation pattern must exist in [`_tools-reference.md`](./_tools-reference.md).

## Shared boilerplate snippets

For recurring policy text, use short references to shared snippets rather than repeating full prose in each skill.

Recommended snippet references (paths shown as they appear **inside a skill folder** — they resolve after pasting, not in place; as literal text on this line they are examples, not live links):

- **Tool help policy**: use the snippet `Use the shared [Tool help policy](../_conventions.md#shared-boilerplate-snippets) and [_tools-reference.md](../_tools-reference.md).` — shown as inline code; paste into a skill body to make the links live there. The policy it points to: `command-tier --list` is the roster of tools (one summary line each); look up a call shape you do not already know with `<tool> --help`, which is side-effect free; never run a tool bare to see what it does.
- **Catalog pointer**: "See the [Skills catalog](./common/references/skills-catalog.md) for the full list and decision tree."
- **Diagnostic mode**: "When the user requests diagnostics for undesirable output/action, follow the shared [Diagnostic Mode Protocol](common/references/diagnostic-mode-protocol.md) and write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root."
- **Skill feedback**: "When the user asks how a skill could be improved with no defect alleged, follow the shared [Skill Feedback Protocol](common/references/skill-feedback-protocol.md) and write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root. Zero findings is a valid result."
- **Provider protocol**: "The provider-neutral wrapper contract (invocation
  conventions, repo targeting chain, prohibitions, canonical recipes) lives in
  the [protocol-common reference](_shared/references/protocol-common.md);
  provider transport facts (credentials, provider env vars, provider-visible
  behavior) live in `provider-protocols/<provider>.md`, where `<provider>` is
  the active `[provider] name` from `devenv.config` — a skill body states
  intent, never transport."

**Provider-protocol references** (two files): `copilot/skills/_shared/references/protocol-common.md`
is the single definition of the provider-neutral wrapper contract and is cited
literally (identical for every fork). `copilot/skills/_shared/references/provider-protocols/<provider>.md`
is the provider's transport reference — `github.md` and `azure.md` ship
in-tree; a fork adding a provider authors its own `<provider>.md` to the same
three-part structure (credential lifecycle → repo targeting →
provider-visible behavior). **No file is ever content-swapped**: agents resolve
`<provider>` from `[provider] name` in `devenv.config` (the same config they
already read). Skill bodies must not inline this material; they cite the
references instead. Citation depth by location: skill folders use
`../_shared/references/protocol-common.md` and
`../_shared/references/provider-protocols/<provider>.md`, `common/references/`
uses `../../_shared/references/…`, and files at the `copilot/skills/` level
(including `_conventions.md` itself) use `_shared/references/…`.

When updating existing skills, prefer replacing duplicated boilerplate blocks with a brief reference line to keep token usage tight.

## Shared diagnostic mode

All custom skills under `copilot/skills/devenv-*/SKILL.md` must support a common diagnostic mode.

Required behavior:

1. If the user asks for diagnostics after undesirable output/action, follow [Diagnostic Mode Protocol](./common/references/diagnostic-mode-protocol.md).
2. Treat plain-language requests such as "give me a diagnostic report" as direct triggers for diagnostic mode, even without the exact phrase "enter diagnostic mode".
3. In execution skills, diagnostic requests short-circuit implementation flow: do not apply fixes first; emit the diagnostic artifact first.
4. Write `DIAGNOSTIC_REPORT.md` under `.local-artifacts/` at the active project root (the [standard local markdown folder](#standard-local-markdown-folder-local-artifacts)) unless the user explicitly requests a different path/filename.
5. Include skill-in-effect, conversation context, decision trace summary, self-diagnosis, and related context.
6. Do not expose hidden internal chain-of-thought; provide a concise decision trace summary only.
7. Confirm in chat where the file was written; do not dump the full diagnostic body in chat unless the user asks.

Authoring rule: Add the blockquote immediately after the title (before the opening paragraph), or directly after an existing Tool help policy blockquote — both placements are sanctioned; keep the two blockquotes adjacent either way.

## Shared skill feedback

All custom skills under `copilot/skills/devenv-*/SKILL.md` must also support skill feedback capture, the sibling of diagnostic mode. Diagnostic mode captures errata (something undesirable happened); skill feedback captures evidence-backed improvement observations when nothing is broken.

Required behavior:

1. If the user asks how the skill could be improved with no defect alleged, follow [Skill Feedback Protocol](./common/references/skill-feedback-protocol.md).
2. Never short-circuit implementation flow for feedback capture — it runs at a natural pause, on explicit request only. Never offer unprompted.
3. Apply the protocol's evidence bar: every candidate cites a concrete observed interaction moment; zero findings is valid and expected; never pad a report to satisfy the request.
4. Write `IMPROVEMENT_REPORT.md` under `.local-artifacts/` at the active project root (the standard local markdown folder) unless the user explicitly requests a different path/filename.
5. Do not expose hidden internal chain-of-thought; describe observations in user-facing terms.
6. Confirm in chat where the file was written; do not dump the full report body in chat unless the user asks.

Authoring rule: Add the skill-feedback blockquote immediately below the diagnostic-mode blockquote (whichever sanctioned position the diagnostic one occupies).

## Shared artifact output packaging

When a skill is asked to produce an artifact-like report and the user does not specify a format, default to a copy-first packaging style.

Applies to outputs such as:

- postmortems
- incident reports
- findings reports
- handoff blocks intended for another skill, issue, PR, or tracker

Diagnostic reports are handled by the shared [Diagnostic Mode Protocol](./common/references/diagnostic-mode-protocol.md) and should be written under `.local-artifacts/` at the active project root by default. Improvement feedback reports are handled by the shared [Skill Feedback Protocol](./common/references/skill-feedback-protocol.md) and should be written under `.local-artifacts/` at the active project root by default.

Required default behavior:

1. Emit a single fenced `markdown` code block when the output is likely to be pasted elsewhere.
2. Put the full artifact inside the block; do not wrap it in explanatory prose unless explicitly requested.
3. Prefer exact copy/paste fidelity over rendered readability.
4. If the right packaging is genuinely unclear, ask one short format question before producing the artifact.
5. Run a final packaging check: one fenced block, correct language tag, no extra text outside the block unless explicitly requested.

Authoring rule:

- Skills that define report or handoff outputs should either specify this packaging locally or reference the shared [Diagnostic Mode Protocol](./common/references/diagnostic-mode-protocol.md) when that protocol is the intended artifact shape.

## Shared bug discovery protocol

All execution skills — those that write code, run tests, or modify the codebase — must follow a mandatory bug discovery protocol:

**When an unexpected bug is encountered:** a bug not already listed in the plan's known issues or task descriptions must trigger an immediate stop, not be silently encoded in tests or worked around in code.

Test-integrity specification item (all execution skills):

- Do not remove, loosen, skip, or narrow failing behavior assertions to hide a real product defect or to recover a green run.
- Keep behavior assertions that reveal the defect, add a focused reproduction test when useful, then fix implementation.
- Temporary test adjustments are allowed only with explicit user approval, a `FIXME:DEVENV[plan-key]: ...` marker, and a concrete restoration task tracked immediately.

The protocol applies to skills:

- `devenv-delegate` — specifies full four-case classification and response per case.
- `devenv-pair` — specifies full four-case classification and response per case.
- Other execution skills (future skills or `devenv-research` prototype work) — must ask for user direction instead of proceeding unilaterally.

**Minimal behavior for non-delegating skills:** Stop, describe the discovery, and ask: *"This looks like a [brief defect description]. Out of scope for our current work. Create a GitHub issue, document in code, or ignore?"*

Authoring rule:

- Add a short reference line near the top of each skill pointing to the shared protocol rather than duplicating full diagnostic instructions in every SKILL.md.

## Cleanup completion protocol (shared)

For cleanup tasks (especially temporary scaffold/escape-hatch removal), completion must be validated semantically, not by marker grep alone.

Required gates before marking cleanup complete:

1. **Intent gate**: confirm the task target is the artifact itself (file/class/test/scaffold), not only marker strings.
2. **Evidence gate**: require at least one artifact-level diff showing removal or migration of the temporary artifact.
3. **Closure parity gate**: do not close the task when revision-note scope is narrower than task scope (for example marker removal noted, scaffold artifact still present).

Validation guidance:

- Marker removal is necessary but never sufficient when the task calls for artifact cleanup.
- If temporary artifact remains, keep task open and record the remaining work explicitly.

## Context pressure ladder (shared)

Context pressure — the host's budget warnings, degraded recall of early turns, elided tool outputs — is managed in tiers, and **budget pressure is never by itself a reason to hand back control**: compaction is survivable in-session because the durable artifacts (plan file, session coordination file) are kept current. Budget pressure is a checkpointing instruction; only degradation beyond artifact recovery is a stopping instruction.

1. **Economize — keep going.** Spend less without changing behavior: offload stateless work to subagents (exploration, review computation — fresh contexts instead of this one); targeted reads over wholesale (line ranges, grep-first; filter tool outputs with head/tail/grep rather than letting them land whole); re-read durable state (plan section, session `agenda:`/status lines) instead of trusting recall; write confirmed findings into Phase Notes **at confirmation time** — unwritten findings are the only thing compaction can destroy.
2. **Advise — keep going.** One line at the next natural beat (task ping or boundary report): *"⚠️ context pressure — economizing (lean reads, subagent offload); artifacts current; continuing."* No wait, no control transfer. The pair-like window means the user may interject to close early if they prefer; nothing forces it.
3. **Checkpoint deliberately — still no stop.** When pressure is high: finish the current task or reach a safe sub-point, then flush all durable state — ticks, Phase Notes, session status line — and continue. **Write anything the run's future self must not forget into the session coordination file** (the local-only-context and knowledge lines are the notes-to-future-self channel: partial intent, unresolved hunches, environment facts, rationale the plan does not carry). With artifacts current, compaction landing at any moment is fine: the in-session resume path (re-read skill + plan + session file) is as good as a fresh session started from the same files.

**The stop trigger is degradation, not budget:** re-deriving what the session already established, contradicting a turn's recorded decision, losing rationale the artifacts don't carry — the thread has become noise, and continuing degrades the work product. That is a legitimate stop (and the one case where recommending a fresh session beats in-session resume). Budget arithmetic alone never is.

**Applicability — any long-running, semi-autonomous session, not just executors.** The ladder binds research, hunt, and audit sessions too. Each flushes to its own durable artifact under the **deliverable-as-working-state rule**: the session's deliverable doubles as its working state, written progressively — not reconstructed from thread memory at the end. Research appends observations/commands/outputs to the findings doc as they're captured; hunt updates its ledger (live state included) at each elimination; audit flushes findings per module as subagent reports land. Where that rule holds, Tier 3 has somewhere to flush to and compaction insurance is free.

## Stop protocol (shared)

Applies to every execution skill (`devenv-delegate`, `devenv-pair`) when the user issues a hard stop — "stop here", "let's work together", any instruction to end the working turn before a phase boundary. A stop instruction ends *execution*; it never suspends plan-stewardship duties. Before (or as part of) honoring the stop:

1. **Tick done work** — every task completed and verified since the last tick gets ticked (`markdown-plan-complete-task`) before the turn ends. Verification = the task's own completion signal (build/tests), not a later review.
2. **Write pending plan deltas** — approved deviations and contract/surface changes made this turn are recorded in the plan in the same exchange (current-state writing); anything genuinely still undecided is listed to the user as explicitly pending, never silently dropped.
3. **Sync at boundaries** — if the stop lands on a phase or task boundary (or material revisions just landed), run the `issue-artifact-upsert` sync per the skill's sync points. Mid-phase stops with nothing material: note the pending sync in the handback instead.

Stewardship survives skill switches: if the stop is followed by loading a different execution skill, the incoming session inherits this protocol's already-or-still-owed actions as first business.

## Hotspot bullet format (shared)

Used by `devenv-delegate`, `devenv-review`, and any skill that asks the human to focus review attention. Format:

```markdown
- [<file>:<line>](<workspace-relative-path>#L<line>) — <one-sentence reason this needs eyes>
```

**Link location rule (canonical).** A markdown link resolves from the directory of the file containing it, not from the repo or workspace root. Match the prefix to the link's destination surface:

- **Chat output** — workspace-root-relative, no prefix (`[Foo.cs:42](repos/<your-service>/src/Foo.cs#L42)`). Chat renders against the workspace root, so the full path from it is clickable.
- **Links saved into files** (`.local-artifacts` reports, plans, audits, findings files) — one `../` per directory level between the file's location and the target's root. A file in `<repo-root>/.local-artifacts/` sits one level below the repo root, so repo targets take one prefix: `[Foo.cs:42](../repos/<your-service>/src/Foo.cs#L42)`. Never emit a bare repo-root-relative or workspace-root-relative path inside a file — it resolves against `.local-artifacts/` and is dead.

Bad (vague):

```markdown
- MyWorker.cs — please review
```

Good:

```markdown
- [MyWorker.cs:142](repos/<your-service>/src/MyWorker.cs#L142) — picked exponential backoff with jitter=0.3 without precedent; sanity-check the multiplier
```

Hotspot criteria (any of):

- Non-obvious choice
- Public API surface change
- Test loosened, skipped, or weakened
- New error handling / retry / fallback logic
- Low confidence
- External integration boundary touched (HTTP, DB, FS, IPC)

## No-assumptions rule (shared)

Ask before:

- Any non-trivial implementation choice not specified in the plan / instructions.
- Acting on ambiguous acceptance criteria.
- Picking between multiple existing patterns in the codebase.
- Acting on a user statement that contradicts the plan — flag the contradiction first.

Don't ask about:

- Mechanical choices that match existing style (variable names, formatting, import order).
- Things clearly stated in material the AI just read.

## Authorship and accountability (shared)

Work product ownership is always with the user.

- Do not claim, imply, or phrase that the AI "owns" authored output.
- Do not attribute responsibility to the AI for shipped changes.
- Attribution in artifacts is always human-centered: attribute work to the current user/engineer, team, or repository context, never to the assistant.
- Never write model attribution into artifacts (for example: "generated by Copilot", "written by GPT", "Claude added this", or similar wording).
- Use assistant-role wording (for example: "assistant-led execution", "review assistance", "delegated implementation support") instead of ownership wording.
- If a task uses `owner: AI` / `owner: User` metadata, treat it as execution lead only for session flow. It does not change authorship or accountability.
- When summarizing results, phrase outcomes as user-owned deliverables with assistant support.
- When recording decisions in ADRs, avoid AI/model actor labels; if attribution is needed, attribute to the user/engineer or team.

## Sibling cross-link rule

Each skill should link to:

- Its **predecessors** in the workflow (e.g. `devenv-pair` links to `devenv-plan`).
- Its **alternatives** (e.g. `devenv-delegate` links to `devenv-pair` for high-impact work).
- Its **successors** where natural (e.g. a phase-complete skill linking to `devenv-open-pr`).

Use relative paths (as they appear inside a skill folder), shown here as inline code so it stays an example rather than a live link: `[/devenv-pair](../devenv-pair/SKILL.md)`.

Also add a one-liner to each `SKILL.md` — usually in the Sibling skills section (the fleet-standard position): "See the [Skills catalog](./common/references/skills-catalog.md) for the full list and decision tree."

## Skill event signals

Skills maintain GitHub Project issue status as a side effect of their lifecycle by invoking deterministic **event-signal scripts**. This is a tooling class distinct from the CRUD wrappers:

- **Skills know only the event name and the issue number.** Never read `tools/config/skill-events.yml`, never name projects, never contain Status vocabulary (hyphenated tokens like `To-Groom` live only in config and the wrappers). Skill PROSE that names states (board's grooming-candidate logic and similar) illustrates the default `[workflows]` vocabulary — after a rename, read those names as the corresponding states; the skill bodies stay concrete on purpose.
- **Invocation:** `workflow-signal _on_<event> <issue-number>` — the PATH tool resolves its own root, so it works from any directory. The `_on_<event>` entry points are thin exec shims (`tools/internal/_on_<event>.sh`, note the `.sh`) over the TS dispatcher with no depth-1 stub: the bare event name is not a command and must never be run as one, and never guess a workspace root for the shim path.
- **Events** (begin/end pairs per lifecycle phase, plus deploy and intake events): `_on_begin_grooming`, `_on_end_grooming`, `_on_begin_planning`, `_on_end_planning`, `_on_begin_implementation`, `_on_end_implementation`, `_on_begin_review`, `_on_end_review`, `_on_merge`, `_on_staging_deploy`, `_on_production_deploy`, `_on_triage_complete`.
- **Best-effort guarantee:** event scripts always exit 0 for skill flows; failures print warnings and never block skill work. Transitions are idempotent — a later signal repairs drift.
- **Visible, not gated:** the event signal is a side effect of a boundary the user already approved (opening the PR, completing the merge, closing the plan) — it never prompts for its own permission. But it is not silent: skills state the signal in their normal output (one line, e.g. `→ signalled _on_begin_review for #43`).
- **Placement rule:** invoke at existing lifecycle boundaries (intake confirmation, phase handoffs, wrap-up) — do not create new interactive gates for status updates.
- **Charter boundary:** events absorb deterministic, content-free, cross-cutting side effects — nothing that requires authored content or judgment. The moment an event handler would need to write prose or decide *whether* to act, that work belongs to the skill, not the event.

Canonical tooling reference: the [wrapper protocol reference](./_shared/references/protocol-common.md#_on_event-skill-event-signals) (`_on_*` entry points, `_on_event_dispatch.ts`, `workflow-signal` for manual/interactive firing). The human-facing model — types, status semantics, parent rollup — is documented canonically in the repo's `docs/Issue-Workflow.md`.

## Open Questions Log (Q-NNN)

Shared format for any skill that tracks open design or specifications questions across a session.

```
Q-NNN  [status]   Question text
                  Raised: <Phase N / Step N>. Affects: [area, area].
                  Resolution: <text once resolved> / Deferred: <reason>
```

Example:

```
Q-001  [open]        Should account deletion be hard-delete or soft-delete?
                     Raised: Phase 1. Affects: SPEC-003, SPEC-011.
Q-002  [resolved]    Must order history persist after account deletion?
                     Resolution: anonymised retention — SPEC-011 updated to clarify.
Q-003  [deferred]    Is the 200ms search latency target p50 or p99?
                     Affects: SPEC-017. Deferred — pending performance benchmarks.
```

Status transitions: `open` → `brainstorming` (actively being discussed) → `resolved` (user decided; affected artifacts updated) or `deferred` (explicitly set aside; affected artifact annotated with the open question number).

Never silently drop an open question — every `Q-NNN` must end up `resolved` or `deferred` before the final output is written.

## Explore subagent dispatch

When a skill needs to summarize one or more existing documents or repos, prefer dispatching the `Explore` subagent rather than reading inline. This keeps the main conversation uncluttered and allows parallel reads.

**Standard pattern:**

> Prefer dispatching the `Explore` subagent (one invocation per artifact, in parallel where possible) with a structured prompt:
>
> *"Read `<FILE>` and produce a structured summary covering: `<fields relevant to the skill>`. Quote verbatim where wording matters."*
>
> Surface the summary back to the user for confirmation before recording it in session memory or using it to drive decisions.

**Fields by skill context:**

| Context | Fields to request |
| --- | --- |
| Specifications docs / communications | Stated goals, decisions reached, open questions, named actors, constraints mentioned, concrete behaviors described |
| Architecture / blueprint docs | Architectural decisions, components/services, integration points, QoS/constraint statements, trade-offs, open architectural questions |
| Existing component (brownfield) | Current purpose, owned aggregates, public API, events emitted/consumed, known dependencies |

**Key rule:** always confirm the summary with the user before using it to make decisions. Never silently record an Explore result as ground truth.

## Design skill context classification

For design-oriented skills (`devenv-groom` and related refinements), begin by classifying execution context before reading files or proposing structure.

Supported contexts:

- **Planning repo context** — conversation happens in a planning repo; component code and docs are in another repo.
- **Target repo context** — conversation happens in the component repo itself.
- **Devenv multi-repo context** — conversation happens in the dev environment repo where multiple component repos may be present under `repos/`.

Required behavior:

1. Ask the user which context applies (or state inferred context and ask for confirmation).
2. Resolve and confirm the component repo path and canonical design document path before survey work.
3. Accept source inputs from either pasted text or markdown file paths (blueprint sections, specifications, notes).
4. Capture constraints explicitly in these buckets: dependencies/libraries, infrastructure/runtime, security/compliance, performance/SLO, and timeline/process constraints.
5. Post an intake summary and require explicit confirmation before moving into diagnosis or design phases.

## Component context loading

When a skill needs component-specific implementation or architecture guidance, route through the knowledge repo's orchestration file:

- `orchestration.md` at the configured Copilot knowledge location's content root (read `devenv.config` `[copilot]` keys `knowledge_repo` and `knowledge_subpath`). The knowledge repo's maintainers own its contents: the org's component taxonomy, read routing, and write placement are declared there — devenv specifies only the file's path and required sections.

Required behavior:

1. Read `orchestration.md` and classify the target per its Component taxonomy section. Never assume a component type from devenv-side knowledge.
2. Route from the task per the file's Read routing section — load only the files it names.
3. Do not load all knowledge files by default.
4. If the knowledge repo or `orchestration.md` is absent, continue unclassified with general skill rules and explicitly note that specialized org context is pending.
5. When adding knowledge, follow the file's Write placement section; keep the routing index updated in the same change as any knowledge file change.

## Anti-patterns

- **Vague description** that doesn't name trigger phrases — agent won't auto-load it.
- **Folder/name mismatch** — skill won't load.
- **Monolithic `SKILL.md`** — push templates and cheatsheets into `references/`.
- **Running `gh` directly for any GitHub operation** — wrappers are the only path for every GitHub domain; uncovered operations are surfaced as tooling gaps, not run via `gh`.
- **Auto-running write commands** without the confirmation flow.
- **Cross-linking by absolute paths** or by skill *title* instead of `name`.
- **Overlapping descriptions** between skills — the model picks one, and you don't get to choose which.
- **Adding a `tests/` or `scripts/` folder** unless the skill genuinely bundles executable assets. Most don't.
