# Commit Rules

What makes a good commit, and how one is made. Two skills commit and both follow this page: [`/devenv-commit`](../../devenv-commit/SKILL.md), and [`/devenv-delegate`](../../devenv-delegate/SKILL.md#commits-during-the-run) at the commit points of its plan. Each skill says itself when it asks the user. The contract for messages is [Commit Conventions](../../../../docs/Commit-Conventions.md).

## The division

One concern per commit, and each commit works on its own: org repos merge by rebase, so every one of them lands on master by itself ([Commit Conventions](../../../../docs/Commit-Conventions.md)). A pair that introduces something and takes it back becomes one commit.

**The division is clear** when all changes are one concern, or when every changed file belongs to exactly one commit, by the plan's `commit:` points or because the concerns are plainly separate, and each commit works on its own.

**It is not clear** in any other case, and when in doubt: one file has changes for two commits that do not come apart cleanly, a change fits two commits, commits only work together, or the changes do not match the declared points. Then nobody but the user decides it: never present or make one division as if it were settled.

**Changes that belong to an earlier commit.** `repo-commit --fold-window` lists the commits of this branch that have not landed, with their files, and names overlaps. When a change completes or corrects such a commit, and that commit is not pushed yet, it goes into that commit. For a pushed one, make a new commit, unless the user wants the rewrite; the force push is then theirs. An overlap in files alone is a hint, not a reason.

**The layout file.** For more than one commit, write the layout as a batch manifest in `.local-artifacts/`: `repo-batch-draft` drafts it, with `--plan` from the plan's `Files:` claims. A group may claim hunks of a file (`path @ 1-2,4`). Files that stay out go under `## excluded`. Check it with `repo-stage --batch <manifest>`.

## The message

**The title alone is the normal message.** Its type is one the repo's `commitlint.config.js` allows, and true relative to master: `fix` fixes something on master, not the previous commit. Imperative mood, no full stop, about 72 characters, at most 100. Add `(#N)` for a ticket the commit really belongs to. When the plan names the commit in a `commit:` point, start from that title; its `## Commits` table shows them all.

**Bullets are for what a reader of the history must know and the title cannot say,** such as a breaking change or a deliberate trade-off. One short line each, about 72 characters. The reasons and the full list of changes belong in the PR. Do not list files, tests that come with the change, or what the title already says.

**Only what stays true.** No plan or phase names, task numbers, `WIP`, report file names or "all tests pass". Never credit an AI or a model.

**In a docs-first repo** a `docs:` or `chore:` commit releases nothing: use `major`, `minor` or `patch`. How to recognize such a repo and choose is in [Commit Conventions](../../../../docs/Commit-Conventions.md#docs-first-repos). When two of them are really possible, ask, because the choice publishes a version.

**Check every message before showing its title:** `repo-commit --dry-run --file <message-file>`, with `--push` when it will push. It needs nothing staged, applies the repo's rules, and finds what would stop the commit or the push. Where the repo has a check of its own for messages, run that as well.

## Staging and committing

1. **Stage** with `repo-stage --batch <manifest> --group N`, or `repo-stage <path>...` for the files of a single commit. Raw `git add` stays forbidden. Stage exactly what belongs to the commit, and never a whole file because its hunks do not come apart. After a commit that took only some hunks of a file, the numbers of the rest change: renumber the manifest so that every group keeps its changes.
2. **Commit** with `repo-commit "<title>"`, or `--file <message-file>` when there is a body. For changes that go into an earlier commit: `--amend` for HEAD, `--fix <ref>` for an older one.
3. **Push** with `repo-commit --push`, only when the skill says so. It is the only way to push, never by force and never to a protected branch.

**Wait for the tool's own result.** The commit hooks can run for minutes. A timeout, a quiet terminal or an unchanged HEAD is no result; never guess one from them, and never start a second attempt while the first runs. Only `commit created` means that there is a commit.

**A failed hook means the content is wrong, not the hook.** Never change a hook, and never look for a way past one.

**A refused identity:** pass on what the tool says. A commit is made only under the user's own identity, and the commands it names are theirs to run.
