# Advising

How to answer when the user describes a goal without naming tickets, or asks how to run something: "I want to audit all our libraries and fix what we find, how do I do that?". The answer is a recommendation. It starts no worker, changes no ticket, and does not work out the tickets.

**Who answers what.** Which skill fits a task: `/devenv-help`. How to run a large piece of work with several of them: here. What the tickets are: `/devenv-groom`. If one session with one skill is enough, say so, name the skill, and stop; most work needs no run.

## Answer

1. **Say in one line that it is a preview:** *"`/devenv-orchestrate`, which would run the parallel steps, is a preview."* No yes is needed for advice. The [preview notice](../SKILL.md) with its question is due as soon as you would read tickets or start anything.
2. **Read** the [work patterns](../../common/references/work-patterns.md), the [worker kinds](../../devenv-help/references/skills-registry.md#worker-kinds), and the chains in the same registry. Start from the pattern that fits. If none does, build the steps from the chains, and say that there is no tried pattern for it.
3. **Ask at most three questions,** all at once, and only those whose answer changes the steps. Usually: which repos it is about, what the user wants to decide themselves, and what must not happen, such as a release before a date. If nothing is unclear, ask nothing. Where an answer is missing, go on with an assumption and name it.
4. **Show the steps in one table:**

   | Step | Skill | In parallel | You are needed |
   | --- | --- | --- | --- |
   | 2. Audit each repo | `/devenv-audit` | All repos | No |
   | 3. Decide what is fixed | `/devenv-groom` | No, one session | Yes, for all findings |

5. **Below the table,** in a few lines:
   - **The bottleneck:** the step that decides how long the whole takes. It is usually the user's own time or a chain of releases, not the number of workers.
   - **To agree first:** the rules from the pattern that the user should settle before the first step, with your proposal for each.
   - **Not supported:** what the steps need and no skill or tool does, such as waking up when a release is out. Say what the user does instead.
   - **A small start,** when many repos are involved: one or two repos through all steps first.
6. **End with the block for the first step,** below. Do not offer to start the run yourself; there are no tickets yet.

The user can go on asking and change the steps. Show the table again when it changes. If they name tickets and want to start, go to the preview notice and then to the [procedure](../SKILL.md#procedure).

## The block for the first step

A [new-session block](../../common/references/skill-handoff-protocol.md#new-session-handoff-block) for the skill of step 1, with one field of its own: the steps. They are advice. The receiving skill checks them like any other input, and can write them into the epic once the user agrees there.

```markdown
/devenv-groom <the user's words about the work>

**Goal (user's words):** "<quote>"

**Artifacts:** <the epic or documents that the user named, or none>

**Advised steps** (from /devenv-orchestrate; advice, not agreed scope)
<the table, as shown>

**Settled by the user:** "<their words about the rules>", or nothing yet

**Owed obligations:** none

**Open for the receiving skill to decide:** the tickets, their size and their order
```

## Do not

- Read or judge tickets, or name how many there will be.
- Promise a duration. Say what it depends on.
- Recommend parallel work where the user has to be in every session at the same time.
- Save the advice to a file or a ticket.
