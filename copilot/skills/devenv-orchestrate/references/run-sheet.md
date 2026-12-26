# Keeping the Run-Sheet

How a run-sheet is stored, changed, resumed and ended. Its content is defined in the [run-sheet format](../../common/references/run-sheet-format.md).

## Where it lives

- **With a root ticket** (the epic, feature or other ticket the work belongs to, whatever its type): as an artifact comment on it. Build the `doc_id` with `issue-artifact-doc-id --artifact-type run-sheet`, stamp it with `artifact-header`, and publish with `issue-artifact-upsert`. The yes to the run-sheet covers publishing it and keeping its states current, and no other write to the ticket.
- **Without one:** `.local-artifacts/Run-sheet-<run>.md` in the repo most tickets belong to, or in the workspace root. Say that it exists on this machine only.

Choose a short run name from the subject, such as `billing-export`. It names the folder `.runtime/agents/<run>/` and stands before the worker's name in the CLI's session list.

Update the states when a row changes, at most once per handled wait. A state is one of the words of the format and nothing else; reasons belong in the chat. The run-sheet has no history; the comment's edit history has. A note is entered as soon as it arrives, before you pass its report as handled.

## One run-sheet per ticket

Before a ticket goes on a run-sheet, look for it in two places:

- `agent-list` without `--run`: workers of any run on this machine that hold the ticket.
- Run-sheets on its parent tickets (`issue-artifact-list --artifact-type run-sheet`), and local `Run-sheet-*.md` files.

If it is on another active one, show both and let the user choose which keeps it. If it is to be this one, the other run-sheet gives it up first: its own session sets the row to `removed` and ends the worker, or, if that session is gone, the user has you take that run over. Add the ticket only after that; you never edit a run-sheet that another session drives. Say that a run on another machine without a published run-sheet cannot be seen.

A root ticket has at most one active run-sheet. A new commission for the same root ticket changes the existing one.

## Change a run

The user can add or remove tickets, reorder them, or change the commission while workers run. Update what the user asked for, and show the changed rows with everything you filled in yourself, such as the wave or the model. A row that the user has not seen in full does not start, and a change that you propose needs a yes first.

- **Added:** evaluate the ticket like the others first.
- **Removed, not started:** set the row to `removed`. A ticket that the user gives up after its start is `removed` too; `failed` is for work that could not be done.
- **Removed, running:** ask what happens to the worker: let it finish, or stop it. Stopping it in the middle of a turn needs `--force` and can cut off an edit; say so. Stopped code work also needs an answer about its changes.
- **An approval taken back:** when the user withdraws the approval of a plan's agenda, add the heading `## plan — approval withdrawn YYYY-MM-DDTHH:MMZ`, exactly in this form, at the end of the plan's session file (`session-state-<plan-stem>.md`). Ask whether a delegate worker that is already running should be stopped; the withdrawal alone does not stop it.
- **A split:** when grooming turns one ticket into several, propose the new ones with their waves. They are not part of the commission until the user says so.
- **Next kind of work:** when all rows of a kind are done, for example planning, offer the next kind as a change of the commission. Do not start it on your own.

## Resume or take over

After a break, a window reload, a context compaction, or in a new session:

1. Read the run-sheet and its **Orchestrator** line.
2. **Another session is named there,** which is the case whenever the session ID is not yours, or is missing and you did not write the line in this conversation. Ask before you touch anything: *"This run belongs to '<name>'. Take it over? Close or leave that session first; two sessions driving one run would answer the same workers."* Only on a yes, put this session there and publish. On a no, you may answer questions about the run, read-only.
3. **The run was started on another machine** (rows have started, but `agent-list --run RUN` shows no workers here): its workers, reports and approvals are not here. Say so. The rows can go on here with new workers; agendas have to be approved again.
4. Compare each row with what is true now: worker records (`agent-list --run RUN`), the ticket and its artifacts, the plan's ticks, the PR, the release. Where they differ, the live state wins; correct the row and tell the user in one line per difference.
5. For every worker that has not ended, read its last report in `.runtime/agents/RUN/reports/WORKER/`, and the ones that `agent-list` notes as `open report N`: these still wait for an answer, so show their questions. A worker noted as `reported done` still needs its result checked and its decisions shown. `agent-wait` does not return reports again that were handled before the break.
6. Compare the notes in the workers' reports (`state: note`) with the run-sheet's lists of notes and findings, and add what is missing. Deliver what is still open.
7. Run `agent-trust check` and `repo-branch status` for the repos of the rows that are still open, as in the evaluation of a new run. Finish the [branches](./running.md#branches) whose PR is merged.
8. Go on with [the run](./running.md): check the results of workers that are done and end them, start what is cleared, and start one new `agent-wait` if a worker has not ended. A wait that survived the break can be left to end on its own. Worker records keep the name of the session that started them; the tools do not depend on it.

## End a run

A run ends when all rows are `done`, `failed` or `removed`, or when the user ends it. It does not end while a [note](./running.md#pass-on-notes) is undelivered or a [finding](./running.md#findings-without-a-ticket) is `open`: deliver the note, or ask the user what happens to it.

1. Go through every point that is still open: notes, findings, what was not checked, tickets that came up. Each needs a [worker](./running.md#offer-a-worker-for-what-is-left-over), or the user declines it, or it is something only the user can do, such as revoking a token. The run does not end while a point has none of these.
2. Show per ticket: the result and where it is, decisions that workers made on their own and the user has not seen yet, and what was not checked.
3. Finish the [branches](./running.md#branches) whose PR is merged. Then name what is left over: uncommitted work, PRs that are still open and the branches they keep, occupied repos, workers that still run.
4. Set the run-sheet's states and publish it once more.
5. Offer to clean up, as one question that names each part: end the remaining workers (`agent-stop --run RUN --all`), remove the finished sessions from the CLI's list (`claude rm <session id>`, IDs from the worker records), delete the workers' `tmp-<ticket>-N.md` notes, and last delete the run folder `.runtime/agents/<run>/`. Do not offer to delete the folder while a ticket of the run still occupies a repo: its records are what keeps other code workers out. Delete only what the user agreed to, and only what belongs to this run. Removing a session takes it off the list of background sessions; its conversation stays on disk and can still be resumed.
