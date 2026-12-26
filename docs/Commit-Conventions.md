# Commit Conventions

This document is the canonical contract for commit messages across
repositories. Skills and tooling cite this page instead of restating the rules; when
this document and a skill disagree, this document wins and the skill gets fixed.

## The master-relative type

Every commit on a feature branch declares its type **relative to `master`**, not
relative to the sibling commits around it. A commit is a unit of change destined for
`master`: when it lands there via rebase, its type must still be true.

- `feat` means "this change is a feature, as seen from `master`" — even if it is the
  third of five commits building that feature.
- `fix` means "this change fixes something, as seen from `master`".
- A `chore` on the branch that is actually part of a feature's mechanics is a `feat`
  (or `fix`) relative to `master`.

Every commit must be **individually mergeable** to `master`: self-contained subject,
self-contained change, and a type that is true at the moment it lands. Commit
granularity follows mergeability, not phase boundaries. Plans may declare that granularity ahead of time — a plan whose header carries `commit_alignment: commit-aligned` marks its intended unit boundaries with `commit:` task metadata (doctrine owned by the plan skill) and shows them in one table, `## Commits`; declaring it early does not change the rule, only when it is decided. `/devenv-delegate` commits at those points while it runs on a ticket branch; both it and `/devenv-commit` follow the same [commit rules](../copilot/skills/common/references/commit-rules.md).

## Type enum

The allowed types are defined once, in the repo's `commitlint.config.js`
`type-enum` rule (severity `2`, `always` — at the workspace root), and every
enforcement surface derives from it:

| Surface | Mechanism |
| --- | --- |
| Local commitlint | `type-enum` in `commitlint.config.js` — the single source |
| Repository ruleset | `commit_message_pattern` in `tools/config/ruleset-default.json` — must equal the enum (no automated drift check exists; keep the two in step by hand) |
| Wrapper validation | `repo-commit` (TS) validates every message against the target repo's own commitlint config before git runs — the same enum, applied at commit time |
| CI | the `commit-messages` job in `.github/workflows/test.yml` runs commitlint (this enum) over every pull-request commit |
| Skills / prose | Skills cite this document; they do not restate type lists |

The enum is the conventional types plus the explicit bump types:

`build` · `chore` · `ci` · `docs` · `feat` · `fix` · `perf` · `refactor` ·
`revert` · `style` · `test` · `major` · `minor` · `patch`

## Body format

**The title alone is the normal message.** A commit without a body is a correct outcome, never a
deficiency.

**Bullets are for what a reader of the history must know and the title cannot say,** such as a
breaking change or a deliberate trade-off. Each is one short line, about 72 characters. The reasons,
the full list of changes, the rejected alternatives and how it was tested belong in the PR.

`repo-commit` refuses a message with more than 5 bullets, or with a bullet longer than 100
characters. A `BREAKING CHANGE:` footer and trailers do not count, and neither does a message you
wrote in the editor yourself.

Two things take no bullet: what the title already says, and what goes without saying, such as "tests
added" or a list of the changed files.

## Docs-first repos

In a docs-first repo — specs, ADRs, plans, conventions: the content is the
product — a plain `docs:` commit triggers no release. The explicit bump types
are the version driver there: the repo's `release.config.js` releaseRules map
`major`/`minor`/`patch` commits straight to releases (the `docs(README)` →
patch rule stands).

Which repos are docs-first is discoverable, not guessed (skills apply this
order): the repo's type in `tools/config/repo-types.yaml` carrying
`docs_first: true` — resolve the type from the repo name via
`detectRepoType` (`tools/lib/domain/repos/types.ts`), then read the
flag with `getTypeDocsFirst` (org-owned, fork-adjustable); then the
in-repo `package.json` `"docs-repo"` marker; then the `planning.*`/`docs.*`
name pattern.

Classification principle: can work that follows the old content safely keep
following it after this commit? `major` — no: live guidance reversed, removed,
or superseded; canonical paths or sections consumers reference moved or
renamed; deletion of live guidance. `minor` — yes, extended: new documents,
sections, or additive guidance. `patch` — yes, meaning preserved: rewordings,
clarifications, typo/grammar/link/format fixes, restructuring that keeps
everything findable. Known-breaking work declares it explicitly (`major!` or a
`BREAKING CHANGE:` footer); a commit qualifying at two levels takes the
higher; genuinely ambiguous after that — ask the author, since the
classification publishes a version.

## Breaking changes

Breaking changes are declared with a `!` before the colon (e.g. `refactor!: ...`)
or a `BREAKING CHANGE:` footer. Because every commit is individually mergeable, an
introduce-then-reverse breaking pair must be **restructured before merge**: squash
the pair locally (the user runs this), then merge the single corrected commit. An
introduce-then-reverse pair reaching `master` would momentarily break it.

## Change-Id trailer

The `prepare-commit-msg` hook adds a `Change-Id` trailer (12 random base62 characters)
to every new commit. The ID is the commit's stable identity for `fork-export` (see
[Forking.md](Forking.md#commit-identity-fork-only-commits-and-the-skip-list)): it
survives amend, rebase and cherry-pick, and an existing ID is never replaced.
`tools/internal/commit-message-check` only warns about commits without one, locally (the
commit-msg hook) and in CI (the `commit-messages` job); it never fails them. A `Fork-Only: yes` trailer keeps a commit out of every `fork-export`.
A `WIP:` commit gets no `Change-Id`: it is temporary, and the commit made when it is
unwound with `git-unwip` receives one.

## Attribution

Every change is attributed to the human who owns it. A commit message never
credits an AI or a model: no `Co-Authored-By`, `Generated-By`, `Assisted-By`,
`Authored-By`, `Created-By` or `Signed-off-by` trailer that names an AI, and no
"Generated with …" or "Generated by …" footer. A human co-author is fine. No
commit type is exempt from the rule.

Only two line shapes are attribution, and both must start the line, so text that
merely discusses attribution passes:

- a trailer with one of those keys at column 0 whose value names an AI;
- a footer line that starts, after any emoji or punctuation, with a
  "generated, created, made, written, authored or assisted" phrase followed by
  "with", "by" or "using" and the name of an AI.

A value names an AI by its name part only, the text outside `<addresses>` and
(parentheses), so a person is not flagged for where they work. Copilot, ChatGPT,
Anthropic, OpenAI, Windsurf and GPT count anywhere in the name. Claude, Codex,
Gemini, Cursor, Aider and Devin are also people's names, so they count only when
the whole name is that word plus qualifiers such as Code, Agent or a version
("Claude Sonnet 5.5", "Cursor Agent"), and "Devin Smith" passes. An address on an
AI vendor's own domain counts whatever the name says.

Lines inside fenced or indented code, block quotes and inline code are never
matched, so quote an example to talk about it. A fence counts only when a
matching closing fence follows, so a stray opener does not hide the rest of a
text. A sentence that starts like a footer and ends with an AI's name ("Generated
by GitHub Copilot") is matched; reword it or quote it. The identity list and the
patterns live in one file, `tools/lib/core/attribution-patterns.ts`, and every
check below uses it.

The check is best-effort. It catches the shapes AI tools actually write, not every
disguise: a determined rewording gets past it, and the rule is what binds.
`git-wip` snapshots are committed without running the `commit-msg` hook by design,
so for them the CI job is the only check.

| Where | What it checks |
|---|---|
| `repo-commit` | The message it is given, before git runs. A rejection changes nothing: the index and your message file are untouched. |
| `commit-msg` hook | The final message, on any commit path. If it rejects one you typed in the editor, git keeps it in `COMMIT_EDITMSG` and `repo-commit` prints the path. |
| CI `commit-messages` job | Every commit in the pull request, so a clone without hooks cannot land one. |
| Body-posting tools | The body, before anything is posted, with exit code 2: `pr-create`, `pr-create-for-review`, `pr-comment`, `pr-thread-reply`, `pr-review-comment`, `issue-create`, `issue-update`, `issue-comment`, `issue-comment-update` and `issue-artifact-upsert`. |

To fix a rejected commit, remove the attribution lines. For a commit that already
exists, reword it with `repo-commit --reword` (or `--amend` for HEAD).

## Whose commit it is

A commit is made only under your own identity: the name and address in your **global** git config,
including the files it includes. Git itself prefers an identity from the repo's own `.git/config`,
or from `GIT_AUTHOR_*` and `GIT_COMMITTER_*`, over yours without saying so. A clone in which a test
left `t <t@t>` signs every commit with that.

| Where | What it checks |
|---|---|
| `repo-commit` (every lane), `git-wip` | The author and committer git would use. If one is not yours, nothing is changed, and the tool says where it is set and how you remove it. |
| `repo-commit --push`, `pr-create`, `pr-create-for-review` | The commits the branch adds. Refused is an identity that the repo's own config holds and that is not yours, or an address nobody can have: no real domain, or one under `example.com`, `.test`, `.invalid` and the like. Commits of other people pass. |
| `repo-commit --amend`, `--fix` | The author of the commit they change. When it is such an identity, they put yours in its place and say so. If the commit is already on the remote, you get the commands instead, because it needs a force push. |

No option skips the check, and no tool sets an identity for you. If you use another identity in some
repositories, say so in your global config with `includeIf`:

```ini
[includeIf "gitdir:~/work/"]
    path = ~/.gitconfig-work
```

## WIP commits

`WIP:` (anchored to the start of the subject, matching `git-unwip` detection) is the
escape-hatch commit for work-in-progress saves. WIP commits are temporary: they never
reach `master`. The merge tooling hard-rejects any merge range containing them; the
recovery is `git-unwip` (soft-reset to the last non-WIP commit) or finishing the work
into real commits. Only a WIP commit may follow a WIP commit (`tools/git-hooks/wip-gate.sh`
enforces this at commit time). The same hook entry point also refuses a commit made inside an
AI session that did not come through `repo-commit` (see the commit backstop in
[Command-Guard](Command-Guard.md)); a person's commit from a normal terminal is not affected.

## Merge policy

Merges to `master` are **rebase merges**. On protected branches the ruleset
offers rebase only — squash and merge-commit are withdrawn there. The wrapper
retains `--method squash|merge` flags for provider-level support on unprotected
targets, but org policy and the wrappers default to rebase. Whether an author may
merge their own pull request is set per repository type: see
[Merging your own pull requests](Forking.md#merging-your-own-pull-requests).
Rationale and
recovery guidance live in [Workflow.md](Workflow.md#merge-policy); day-to-day
guidance, worked scenarios, and cost mitigations live in the
[Rebase Commit Guide](Rebase-Commit-Guide.md).
