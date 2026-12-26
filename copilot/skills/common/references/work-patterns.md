# Work Patterns

Ways to run a piece of work that is too large for one session and spans several repos. `/devenv-orchestrate` [advises](../../devenv-orchestrate/references/advising.md) from this file, and `/devenv-help` reads it when it is asked about large work. Each pattern says when it fits, the steps, what to agree first, what may run early, and the usual mistakes.

Both patterns share one rule: **dependency order.** A library is fixed and released before the repos that use it, because a fix there can make the one in a consumer unnecessary, or change how it has to look. The order is written down once, as a [wave table](./wave-format.md) on the epic.

**One ticket per repo from the start.** A ticket has one worker at a time, so the steps that run in all repos at once need a ticket for each repo: a small issue below the epic, or a local ticket file that the orchestrator writes. The tickets for the fixes come later.

Changing the patterns to the case at hand is expected. Leave out a step that has nothing to do.

## Audit and fix

**Fits when** the user wants to know what is wrong in a set of repos, and wants the important part of it repaired.

| Step | Skill | In parallel | The user is needed |
| --- | --- | --- | --- |
| 1. Agree the goal, the repos, their order and the rules below, on an epic | `/devenv-groom` | No | Yes |
| 2. Audit each repo | `/devenv-audit`, on the ticket of the repo | All repos | No |
| 3. Decide what is fixed: put findings that have the same cause together, and turn them into tickets with waves | `/devenv-groom`, on the epic | No, one session for all repos | Yes, this is the main decision |
| 4. Check suspected bugs before they are planned | `/devenv-hunt` | One per finding, one at a time per repo | For the expected behavior, and for experiments |
| 5. Plan each ticket | `/devenv-plan` | All tickets whose dependencies are planned | Yes, for the questions and the approval |
| 6. Execute, commit, and open the PR | `/devenv-delegate`, or `/devenv-pair` for risky parts, which leaves its changes to `/devenv-commit`; then `/devenv-open-pr` | One ticket per repo at a time, in dependency order | For the titles of the commits, and for pairing |
| 7. Merge and release, then update the consumers | The user, or the orchestrator on the user's word | In dependency order | Yes |

**Agree first:**

- What gets fixed: from which severity on, and what is only written down.
- What the audits look at. One focus for all repos makes the findings comparable.
- Whether a fix may change the public interface of a library.
- How much is in flight: how many repos are taken from finding to merge before the next ones begin.

**May run early:** all audits, because they only read. Planning can run ahead of releases. Fixes can start in repos that do not depend on another fix.

**Usual mistakes:**

- One ticket per finding. Findings with one cause belong in one ticket.
- Auditing everything and fixing months later. The findings go stale; audit in the order in which you can fix.
- Treating the "top bug risks" of an audit as confirmed bugs.
- Working around a fault of a library in each consumer.
- Planning every repo in detail before the first library is fixed.

## Bug sweep

**Fits when** one kind of bug is known, and may be in other places and repos too.

| Step | Skill | In parallel | The user is needed |
| --- | --- | --- | --- |
| 1. Confirm one real case: what is expected, what happens instead, a test that fails, and the cause | `/devenv-hunt` | No | Yes, for the expected behavior |
| 2. Agree on an epic what the bug looks like in code, how it is fixed, the repos and their order, and the rules below | `/devenv-groom` | No | Yes |
| 3. Look for it in each repo | `/devenv-audit`, with this bug as its focus, on the ticket of the repo | All repos | No |
| 4. Confirm the candidates that are not obvious | `/devenv-hunt`, on the ticket of the repo | One at a time per repo | For experiments |
| 5. One ticket per repo, with waves | `/devenv-groom`, on the epic | No | Yes |
| 6. Plan each ticket, with the failing test first | `/devenv-plan` | All tickets | Yes, short when the fix is the same everywhere |
| 7. Execute, commit, and open the PR | `/devenv-delegate`, then `/devenv-open-pr` | One ticket per repo at a time, in dependency order | For the titles of the commits |
| 8. Merge and release | The user, or the orchestrator on the user's word | In dependency order | Yes |

**Agree first:**

- What counts as the bug, and what looks like it but is fine.
- The one way it is fixed, and whether the fix belongs in a shared library.
- That each fix comes with a test that failed before.
- What happens to other bugs that the search turns up: written down, not fixed on the side.
- What to do where someone relies on the wrong behavior.

**May run early:** the search in all repos, once step 2 is agreed. A fix in a repo that does not use the shared library.

**Usual mistakes:**

- Searching before one case is understood. The search then finds what looks similar, not what is wrong.
- Counting search hits as bugs.
- Fixing the consumers first, and then the library.
- Letting each repo find its own fix.
- Adding other improvements to the tickets. The sweep then waits for their reviews.
