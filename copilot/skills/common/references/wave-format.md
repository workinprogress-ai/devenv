# Wave Format

One table that states the order of a set of tickets. `/devenv-groom`, the roadmap skills and `/devenv-orchestrate` write and read the same form, so output of one can be the input of another.

```markdown
| Wave | Ticket | Depends on |
| --- | --- | --- |
| 1 | acme/api#12 | |
| 1 | acme/web#7 | |
| 2 | acme/api#15 | acme/api#12 |
| 2 | acme/web#9 | acme/api#12, acme/web#7 |
```

Rules:

- **Ticket** is `owner/repo#N`. A ticket that does not exist yet is a short title in quotes, replaced by its number once it is created.
- **Depends on** lists tickets from this table or elsewhere, separated by commas. Empty means nothing.
- **Wave** is a whole number from 1. Every ticket a row depends on is in an earlier wave, or outside the table.
- One ticket per row, each ticket once. Aim for units of one ticket, one repo, one plan and one release.
- The table carries no reasons. They stay in the grooming document or roadmap around it.

A wave organizes dependencies; it is not a barrier. A ticket may start as soon as everything it depends on is cleared, even if other tickets of an earlier wave are still open.

## When a ticket is cleared

What "cleared" means depends on the work that waits for it:

| The waiting work | Needs of each ticket it depends on |
| --- | --- |
| Grooming | Groomed: a grooming document on the ticket with nothing pending |
| Planning | Planned: a plan on the ticket with no open questions |
| Execution | Executed: released, or merged where the repo has no releases, or closed where the ticket has no release of its own |

Grooming and planning can therefore run ahead of releases.

- **A ticket has no release of its own** when its work does not end in one release of one repo, such as a ticket in a planning repo that changes many repos.
- **A title in quotes is never cleared.** Nobody can look up its state. It counts once the ticket's number stands in its place.
- The state comes from the ticket, its plan, its PR and the release, not from the document around the table.
