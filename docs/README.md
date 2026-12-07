# Documentation Index

Complete documentation for the Devenv project organized by topic and use case.

## 🤖 Copilot Skills

A suite of skills covering the full development lifecycle — from thinking and specification through planning, execution, review, and PR handoff. The suite grows; the catalog below is the living reference.

- **[Skills Catalog](./Skills.md)** — full reference:
  - [Decision tree](./Skills.md#decision-tree) — fastest way to pick a skill
  - [Principle skills](./Skills.md#principle-skills) — detailed write-ups of the backbone skills
  - [All skills — quick reference](./Skills.md#all-skills--quick-reference) — every skill in compact tables
  - Each skill's `SKILL.md` frontmatter (`copilot/skills/<name>/`) is authoritative; the catalog summarizes
- **[Skill Handoff Protocol](../copilot/skills/common/references/skill-handoff-protocol.md)** — what carries over when you move from one skill to another: your words and artifacts do, a prior skill's conclusions and consent never do
- **[Workflow Guide](./Workflow.md)** — end-to-end methodology guide with ASCII flowcharts and skill mapping notes
- **[Progress Reporting](./Progress-Reporting.md)** — how progress is derived from plans/issues/git, the `Progress:` snapshot line, and `/devenv-board`
- **[Knowledge & Engineering Patterns](./Knowledge-and-Engineering-Patterns.md)** — how skills consult copilot knowledge and the configurable engineering-standards repo

**Not sure which to use, or how something here works?** Say `/devenv-help`.

## 🚀 Quick Start

**New to Devenv?** Start here:

1. [Dev Container Environment](./Dev-container-environment.md) - Set up and run the dev container
2. [Additional Tooling](./Additional-Tooling.md) - Overview of available scripts
3. [Issues Quick Reference](./Issues-Quick-Reference.md) - Common issue/PR commands

## 📋 Issues & Project Management

Complete workflow for managing issues, projects, and sprints (as-built on GitHub, provider-neutral by design):

- **[Issues Quick Reference](./Issues-Quick-Reference.md)** — canonical command lookup
  - Fast lookup for common commands
  - Filtering and status cheatsheet
  - Workflow examples
  - Common issues and solutions
- **[Issues Management](./Issues-Management.md)** — workflow & concepts
  - Issue types and hierarchy (Epic, Feature, Bug, Task)
  - Status workflow (TBD → Production)
  - Sprint planning and grooming
  - Development workflow examples
  - Best practices and conventions
- **[Issue Workflow](./Issue-Workflow.md)** — canonical card mechanics: the status pipeline, signals that advance cards, forcing rules, and who moves what

**Key Scripts:**

- `issue-create` - Create new issues
- `issue-list` - List/filter issues
- `issue-update` - Update issue fields
- `issue-select` - Interactive issue picker
- `issue-triage` - Backlog grooming wizard
- `pr-get` / `pr-list` - Fetch PR data as JSON
- `pr-comment` - Add comment to a PR
- `pr-diff` - Get unified diff for PR or local refs
- `project-add-issue` - Add issues to projects
- `project-update-issue` - Update project fields

## 🛠️ Tools & Scripts

- **[Additional Tooling](./Additional-Tooling.md)** — comprehensive command reference
  - Repository management (clone, update, web URLs)
  - Git extensions (graph, wip, prune, etc.)
  - Pull request management
  - Container and database tools
  - Build and development tools
  - Networking and utilities
  - Complete command reference

**Devenv-specific conventions (still in this repo):**

- **[Tooling Standards](./Tooling-Standards.md)**
  - How to write tools for the `tools/` suite (TypeScript, `toolCli`, strict argument parsing)
  - TypeScript standards, library layering and module catalog
  - The bash that remains (container bootstrap only)
  - Exit-code contract, CLI contract (`--help`/`--version`, misuse exits 2)
  - Testing requirements and common pitfalls
  - Command descriptors — the caution-tier vocabulary and the four-layer resolution cascade that `command-tier`/`ops-orient` read
- **[Command Guard](./Command-Guard.md)**
  - How the guard decides which commands the AI may run: tiers, grants, the unlisted-command setting, state protections, and the rule-test evaluation harness
- **[Commit Conventions](./Commit-Conventions.md)**
  - The canonical contract for commit messages: types, rebase-merge policy, `WIP:` rules

- **[Rebase Commit Guide](./Rebase-Commit-Guide.md)**
  - Day-to-day rebase workflow: commit shaping, worked scenarios, costs and mitigations

- **[Function Naming Conventions](./Function-Naming-Conventions.md)**
  - TypeScript naming rules (functions, constants, modules, tools)
  - The short bash bootstrap section
  - Good vs bad examples

- **[Tooling Standards — Logging & error handling](./Tooling-Standards.md#logging-and-error-handling)**
  - Logging levels (DEBUG, INFO, WARN, ERROR, FATAL)
  - Log function usage
  - Output formatting
  - Best practices

## 🔌 Providers & Tests

Reference material that lives next to the code it describes:

- **[Provider library](../tools/lib/providers/README.md)** — the facade, how a call flows, adding a verb or a provider, the bash bootstrap surface
  - [Provider contract](../tools/lib/providers/CONTRACT.md) — the verb inventory and the coverage table of both providers
  - [Facade boundary](../tools/lib/providers/facade/README.md) — the import rule and the facade checklist
  - [Azure DevOps mapping](../tools/lib/providers/azure/MAPPING.md) — how GitHub concepts map onto Azure DevOps
- **Live smoke suites** (on demand, never in the regular run):
  [GitHub](../tools/lib/providers/github/SMOKE.md) and
  [Azure DevOps](../tools/lib/providers/azure/SMOKE.md)
- **[Test suite guide](../tools/tests/README.md)** — the hermetic vitest suite, the shared harness, the manual-only live lane

## 🏗️ Infrastructure & Setup

- **[Dev Container Environment](./Dev-container-environment.md)**
  - Container architecture
  - Bootstrap process
  - Environment variables
  - SSH agent forwarding
  - VS Code configuration
- **[Release Channels](./Channels.md)**
  - The canary / beta / master channel model
  - Updating within a channel and switching channels
  - Running multiple channels side by side
  - Channel promotion (maintainers)
- **[Bootstrap Customization](./Bootstrap-Customization.md)**
  - Bootstrap task runners and override patterns
  - User-custom startup scripts
  - Configuration functions
- **[Developing Devenv Itself](./Nested-Devenv-Development.md)**
  - Nested-clone workflow (repos/devenv)
  - Self-locating scripts and test resolution
  - Targeting devenv with issue/PR tools
  - Troubleshooting

- **[Tailscale VPN Setup](./Tailscale-Setup.md)**
  - DigitalOcean infrastructure setup
  - Gateway droplet configuration
  - Tailscale admin console setup
  - Dev container installation
  - SOCKS5 proxy configuration
  - Verification and troubleshooting

- **[Port Forwarding](./Port-forwarding.md)**
  - SSH tunnel examples
  - Docker port forwarding
  - VS Code remote debugging
  - Database access patterns

## 🔍 Find Documentation By Topic

### I want to

**...understand how to track work**
→ [Issues Management](./Issues-Management.md)

**...understand how the Copilot skills fit together**
→ [Workflow Guide](./Workflow.md) or [Skills Catalog](./Skills.md)

**...configure the knowledge and engineering-standards sources skills use**
→ [Knowledge & Engineering Patterns](./Knowledge-and-Engineering-Patterns.md) — including [how devenv relates to the sub-repos](./Knowledge-and-Engineering-Patterns.md#how-devenv-relates-to-the-sub-repos) — and [Forking Guide](./Forking.md)

**...quickly look up a command**
→ [Issues Quick Reference](./Issues-Quick-Reference.md) or [Additional Tooling](./Additional-Tooling.md)

**...set up my development environment**
→ [Dev Container Environment](./Dev-container-environment.md)

**...create or publish a library**
→ See repository-specific documentation

**...set up logging in my script**
→ [Tooling Standards — Logging & error handling](./Tooling-Standards.md#logging-and-error-handling)

**...name functions, modules and tools correctly**
→ [Function Naming Conventions](./Function-Naming-Conventions.md)

**...write a new tool for the tools/ suite**
→ [Tooling Standards](./Tooling-Standards.md)

**...write a commit message**
→ [Commit Conventions](./Commit-Conventions.md)

**...understand how rebase merging works day-to-day**
→ [Rebase Commit Guide](./Rebase-Commit-Guide.md)

**...save unfinished work safely (WIP commits)**
→ [WIP-commit convention](./Additional-Tooling.md#the-wip-commit-convention) — lifecycle and constraints in the [Rebase Commit Guide](./Rebase-Commit-Guide.md#the-escape-hatch-wip-commits)

**...add or change a provider verb, or add a provider**
→ [Provider library](../tools/lib/providers/README.md) and [Provider contract](../tools/lib/providers/CONTRACT.md)

**...run the tests, or validate a provider against a real backend**
→ [Test suite guide](../tools/tests/README.md); smoke suites: [GitHub](../tools/lib/providers/github/SMOKE.md), [Azure DevOps](../tools/lib/providers/azure/SMOKE.md)

**...access remote services**
→ [Port Forwarding](./Port-forwarding.md)

## 📝 How Documentation is Organized

1. Start with [Dev Container Environment](./Dev-container-environment.md) to understand the setup
2. Read the [Workflow Guide](./Workflow.md) to understand the delivery methodology
3. Bookmark [Issues Quick Reference](./Issues-Quick-Reference.md) for daily use
4. Reference [Additional Tooling](./Additional-Tooling.md) as needed

## 🔗 Related Resources

- **GitHub CLI Documentation**: <https://cli.github.com/manual/>
- **VS Code Dev Containers**: <https://code.visualstudio.com/docs/devcontainers/containers>
- **Docker Documentation**: <https://docs.docker.com/>
- **Podman Documentation**: <https://docs.podman.io/>
- **Git Documentation**: <https://git-scm.com/doc>

## 📞 Getting Help

- Check the relevant documentation section above
- Use script `--help` flags: `issue-create --help`
- Ask in team chat or create an issue

## 📄 Documentation Standards

All documentation in Devenv follows these principles:

- **Clarity**: Clear, concise language with examples
- **Completeness**: Covers normal use and edge cases
- **Organization**: Logical structure with clear sections
- **Examples**: Real-world examples for every major feature
- **Links**: Cross-references to related documents — verified, never stale (CI link-checks changed markdown)
- **Maintenance**: Updated in the same PR as the behavior change; no manually-synced counts, sizes, or timestamps in these pages

### Maintenance contract

- **Same-PR rule**: a change to tools, skills, or configuration that invalidates a doc statement updates that doc in the same PR.
- **No rot-prone facts**: pages don't carry hand-synced counts, byte sizes, or "last updated" stamps — git history answers those. Point at living references (the skills catalog, `--help` output) instead of restating them.
- **Links are CI-gated**: the `lint-markdown` job runs `markdown-link-check` on changed markdown; broken links fail the check (and were the single largest source of docs debt before it existed).
- **The index stays structural**: this page organizes and links; it does not summarize contents in ways that go stale when a target page changes.
