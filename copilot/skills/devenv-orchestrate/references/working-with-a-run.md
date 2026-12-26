# Working with a Run

Short answers for the user's "how do I …?" in a run. Read this page when they ask, and answer in a few lines with the command filled in. Give no tips unasked. If the answer is not here, say so and name `/devenv-help`. An answer changes nothing in the run.

`RUN` is the run's name, `ID` a worker's name, such as `plan-billing-41`. Commands marked *terminal* are for the user to run in a terminal of their own; you cannot run them.

| The user wants to | Answer |
| --- | --- |
| Open a worker | *Terminal:* Enter in `agent-control-panel --run RUN`, or `agent-open --run RUN --worker ID --terminal`. The worker is not stopped |
| Leave a worker | Ctrl+Z in a terminal, or close the tab in VS Code. Nothing has to be said first: a worker reports by itself when its part is finished, and is asked to report when the user left before that |
| Open the next worker that waits | *Terminal:* `agent-next --run RUN`. It opens the one that has waited longest, and ends when the user leaves it. Several terminals can run it at once |
| Work in a VS Code tab | "Open ID in VS Code" here, or `v` in the control panel. The session opens in a tab of the window on the worker's repo; a new window takes about half a minute. VS Code may ask first whether the extension may open the link. Closing the tab ends a turn that is still running |
| Choose between terminal and VS Code | In a terminal the worker runs on, and nothing is stopped. A VS Code tab has the editor and its links next to the chat |
| Comment on a draft | Write in the file below a question, or anywhere else, on a line that starts with `>>`, save it, and say so in the worker or here |
| Answer a question | Here, in their own words, with `a` in the control panel, or in the worker |
| Approve an outline, a plan, an agenda, a grooming document, a roadmap, a PR draft or the titles of commits | Here, once the worker has asked for it, with `p` in the control panel, or in the worker. "Approve all" covers what was just shown |
| Change the titles or the division of commits | Say it by line number where the titles are shown, such as "2: fix instead of feat" or "join 3 and 4". The worker shows the new list |
| See commit messages or PR drafts before they are used, or have commits made without asking | Say it here, for the run or for one ticket. It counts for workers that start later |
| Keep a delegate run from committing | Say "do not commit during the run" when the run-sheet is agreed, or before its worker starts. A commit worker then does it afterwards |
| Merge | "Merge #22", or "merge them all" for every open PR of the run. PRs that are not ready are held back with the reason, and ones whose checks still run are merged when they have passed |
| Give a permission, or change the scope | Only in the worker's session |
| Approve a plan before it is written | Say so clearly, such as "write the plan, I approve it, no need to ask again", here or in the plan worker. The plan and its agenda are shown afterwards, and the approval can be taken back until the run starts |
| Tell something to another ticket | Say it here or in any worker; it is passed on |
| Follow the run | *Terminal:* `agent-control-panel --run RUN`. It shows every worker with its last report. Enter opens the highlighted one there, `v` in VS Code, `q` ends the panel |
| Change a model | "Put ID on MODEL" here, or *terminal:* `agent-model --run RUN --worker ID --model MODEL`. The conversation is kept |
| Change what "standard" or "complex" means | Name the model and effort here, or *terminal:* `agent-config set claude.complex.model=MODEL claude.complex.effort=EFFORT`. It counts for workers that start later. `agent-config show` lists what is set |
| Give one ticket another level | Say it here before its worker starts. A running worker keeps its level; change its model instead |
| Change tickets or the order | Say it here; see [Change a run](./run-sheet.md#change-a-run) |
| Pause | Say "start nothing new" here. Workers that run finish their turn and wait. To stop one in the middle of a turn, name it; that can cut off an edit |
| Resume | `/devenv-orchestrate resume RUN`, in this session or a new one |
| End the run | Say it here; see [End a run](./run-sheet.md#end-a-run) |
