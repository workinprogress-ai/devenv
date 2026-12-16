# AGENTS.md — devenv (workspace root)

The devenv dev-container workspace: custom AI skills, workspace tooling wrappers,
org repo clones, and the docs that govern how AI sessions work here. Thin
dispatcher — the authoritative guides live in `docs/`, this file routes.

## Commands

- Test (workspace suite): `pnpm test` (runs `tools/tests/run-devenv-tests.sh`)
- Lint (shell scripts): `pnpm lint`
- Lint (skills): `lint-skills`
- Refresh repo cache: `repo-cache-update`

## Layout

- `copilot/` — AI skills (`copilot/skills/`), conventions, knowledge and
  engineering imports
- `tools/` — workspace wrappers (`issue-*`, `pr-*`, `repo-commit`,
  `skill-orient`, …), their implementations in `tools/ts/` (TypeScript),
  libs, tests
- `docs/` — workflow and conventions documentation (see below)
- `repos/` — cloned org repos, including the `template.*` repos
- `setup/`, `.devcontainer/` — container bootstrap
- `playground/`, `tmp/`, `write_file/` — scratch areas

## Repo context

Start with `docs/README.md` (documentation index) and `docs/Workflow.md` (the
workflow: session discipline, planning, execution, review, commit). Skill
behavior and catalog: `docs/Skills.md` and
`copilot/skills/devenv-help/references/skills-registry.md`. Always read
`copilot/copilot-instructions.md` and `copilot/copilot-rules.md` before
editing: the binding conventions for AI sessions.

## Notes

- `docs/Skills.md` is a hardlink twin of `copilot/skills/_shared/docs/Skills.md`
  (same inode — one edit covers both); verify with `ls -i` before assuming sync.
- The repo cache under `tools/cache/` is machine-managed — never edit;
  it refreshes from committed HEAD via `repo-cache-update`.
- The AI never runs mutating git commands; commits go through `/devenv-commit`
  (the `repo-commit` tool).

## A running devenv is read-only

The devenv you are working in (the running workspace) is locked on purpose: its
code and rules (`tools/`, `copilot/`), the folders `.devcontainer/`, `.husky/`,
`.host/`, `.github/`, `.vscode/` and `docs/`, the root directory itself and every
file directly in it cannot be changed from inside it. A write that fails with
"permission denied", or a command the guard refuses on one of those paths, is
this lock working, not a fault. Do not look for another way in; tell the user.

Changes to devenv itself are made in a cloned copy of the devenv repository
(see `docs/Nested-Devenv-Development.md`), reviewed and merged, and reach the
running workspace through its normal update. Writable places in the running
workspace: `repos/`, `tmp/`, `playground/`, `write_file/`, `.runtime/`,
`.local-artifacts/` and the other runtime directories.
