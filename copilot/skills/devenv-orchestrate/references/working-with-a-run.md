# Working with a Run

Short answers for the user's "how do I …?" in a run. Read this page when they ask, and answer in a few lines with the command filled in. Give no tips unasked. If the answer is not here, say so and name `/devenv-help`. An answer changes nothing in the run.

`RUN` is the run's name, `ID` a worker's name, such as `plan-41`. Commands marked *terminal* are for the user to run in a terminal of their own; you cannot run them.

| The user wants to | Answer |
| --- | --- |
| Open a worker | *Terminal:* `agent-next --run RUN --worker ID`. The worker is not stopped |
| Leave a worker | Say "done" or "bye" in the session, so that it reports, then Ctrl+Z. After leaving without a word, the worker is asked to report by itself |
| Go through all workers that wait | *Terminal:* `agent-next --run RUN`. It opens the next one when the user leaves one; `s` skips, `q` quits. Several terminals can run it at once |
| Work in a VS Code tab | "Open ID in VS Code" here, or *terminal:* `agent-next --run RUN --vscode`. With `--stay` it offers the next one each time. The session opens only in a window on the worker's repo. Closing the tab ends a turn that is still running |
| Choose between terminal and VS Code | In a terminal the worker runs on, nothing is stopped, and the next one opens by itself. A VS Code tab has the editor and its links next to the chat |
| Comment on a draft | Write in the file below a question, or anywhere else, on a line that starts with `>>`, save it, and say so in the worker or here |
| Answer a question | Here, in their own words, or in the worker |
| Approve an outline, a plan, an agenda, a grooming document, a roadmap or a PR draft | Here, once the worker has asked for it, or in the worker. "Approve all" covers what was just shown |
| Approve a commit, a permission or a change of scope | Only in the worker's session |
| Approve a plan before it is written | Say so clearly, such as "write the plan, I approve it, no need to ask again", here or in the plan worker. The plan and its agenda are shown afterwards, and the approval can be taken back until the run starts |
| Tell something to another ticket | Say it here or in any worker; it is passed on |
| Follow the run | *Terminal:* `agent-list --run RUN --follow`. Ctrl+C ends it |
| Change a model | "Put ID on MODEL" here, or *terminal:* `agent-model --run RUN --worker ID --model MODEL`. The conversation is kept |
| Change tickets or the order | Say it here; see [Change a run](./run-sheet.md#change-a-run) |
| Pause | Say "start nothing new" here. Workers that run finish their turn and wait. To stop one in the middle of a turn, name it; that can cut off an edit |
| Resume | `/devenv-orchestrate resume RUN`, in this session or a new one |
| End the run | Say it here; see [End a run](./run-sheet.md#end-a-run) |
