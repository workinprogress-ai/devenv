# Issue lane — findings out, issues in

Two directions: **filing** issues for findings (on request), and **working** issues that already exist (triage first). Both keep the memory's `issues.md` ledger current so a later session knows where every issue stands.

## Filing issues for findings

Operate files issues **only when the user asks** — never on its own initiative. The tooling-gap lane (a census gap filed as backlog) is the same lane with the same rules.

1. **Resolve the target repo** per the [repository targeting rules](../../_shared/references/protocol-common.md#repository-targeting) — usually the repo the fix lives in (the anchor repo for the environment's infrastructure or deploy source), the memory repo for knowledge/process findings. Ask when it is not obvious. Every wrapper call carries an explicit `DEVENV_REPO`.
2. **Dedupe first:** `issue-search` with the finding's keywords, and check `issues.md`. An open issue that already covers the finding gets a comment, not a duplicate.
3. **Draft the issue so a stranger can act on it** — the agent or human who resolves it was not in this session. The body is self-contained and generous:
   - **Symptom and impact:** what is wrong, since when, who or what is affected.
   - **Environment and class:** name and the class its declaration gives.
   - **Evidence chain:** the reproducible steps from the diagnosis, with the commands run, the outputs that mattered, and what was ruled out.
   - **Timeline:** relevant worklog and event entries, quoted.
   - **Suspected cause and suggested direction,** labelled as hypothesis or verified.
   - **Routing hint:** live problem (operate's lane) versus plan-shaped work, per [triage](#working-an-issue-triage-first).
   - **Memory references:** the subject files, worklog entries, and decisions behind the finding — see the link rules below.
   - **Open questions** and what was *not* checked.
4. **Never put secrets in the body** — the secrets rule governs issues like any other output surface. Reference a secret by name only.
5. **Show the draft and wait for an explicit yes** — an issue is outward-facing and may be indexed even if later edited. Then `issue-create` per the [deterministic issue creation recipe](../../_shared/references/protocol-common.md#deterministic-issue-creation); issue text is English.
6. **Link it back into memory** (below) in the same turn the issue is created.

### Memory link rules

Memory references in an issue body must work for a reader who has no access to this session's machine:

- **Team-home files** (the agent repo's `agent/`) link by repo-qualified path — a permalink on the default branch when the file is merged. A file that exists only in an unmerged working tree is **excerpted** in the body and named as pending the persist PR.
- **Local-home files** (`.local-memory/`, never pushed) are **never linked** — a link to them is dead for everyone else. Quote the relevant excerpt inline and name the subject.
- Link specific subjects and entries, not the INDEX.

### `issues.md` — the status ledger

The team home carries `agent/issues.md` — a flat table, one row per issue operate filed or adopted:

| issue | filed | origin | state | checked |
|---|---|---|---|---|
| `<owner>/<repo>#N` | date | the subject, worklog entry, or event it came from | last-known state (open / closed / blocked-by, one line) | date the state was last read |

- It gets an INDEX.md line like any subject. If the file does not exist yet, it is created at the first filing and its INDEX line added — through the normal write rules (append-and-flag, persist-gate review).
- **The origin subject points back:** the environment or tool subject file (or the worklog entry) the finding came from gets the issue reference next to the fact, so diagnosis that consults the subject sees the open issue.
- **Refresh at intake:** after reading the INDEX, re-read the state (`issue-get`, read-only) of ledger rows relevant to the session's target environment and update `state` and `checked`; rows not relevant get a staleness flag rather than a sweep. A closed issue is marked closed, never deleted.
- Agent-Instructions.md may relocate or reshape the ledger; the invariant is that issue status is findable from the INDEX.

## Working an issue: triage first

When the user asks operate to work an issue, read it (`issue-get`, `issue-comment-list`) and classify before touching anything. Present the classification with one line of reasoning and a recommendation:

| Class | Signals | Where it goes |
|---|---|---|
| **Live problem** | Describes current environment state that is wrong or at risk; needs diagnosis or an environment mutation now | Operate's lane — diagnosis and mutation under the matrix |
| **Bounded IaC / code fix** | A quick, simple infrastructure-code change (infrastructure source, manifests, pipeline config) | Operate may do it under the shared [incidental implementation protocol](../../common/references/incidental-implementation-protocol.md) — micro ceiling, supervised, handback; the user commits via `/devenv-commit`. Applying it to an environment is a mutation and runs through the matrix |
| **Plan-shaped** | Multi-concern, long-running, design decisions open, new infrastructure, more than one sitting | Route to `/devenv-plan` (and design or research first where the unknowns demand it), executed through the normal pipeline — handoff per the [Skill Handoff Protocol](../../common/references/skill-handoff-protocol.md), facts not conclusions. A plan whose phases are devops-heavy may come back to operate: see [following a plan](./run-ledger.md#following-a-plan) |

Notes:

- A live problem often has a plan-shaped *permanent* fix. Split it: stabilise live now, plan the durable fix, and say so — file or link the follow-up issue (on request) and record it in `issues.md`.
- When classification is genuinely ambiguous, say what tips it and ask.
- **The user's word is final.** If the user directs the work somewhere other than the recommendation — operate does a larger fix, or a quick one goes to the plan pipeline — comply, state the concern once, and note the override in the worklog entry. The matrix, the ladder, the tier oracle, and the git rules apply regardless of the route.
- On completion, update the issue's `issues.md` row, and post a summary comment or close the issue only with the user's approval (`issue-comment`, `issue-close`).
