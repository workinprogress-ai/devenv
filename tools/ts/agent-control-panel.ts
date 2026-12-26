#!/usr/bin/env node
// agent-control-panel.ts - Follow the workers of a run and open them
// Version: 1.0.0
// Description: Keeps the list of workers on the screen, shows what the
//   highlighted one last reported, and opens it here or in VS Code.
// Requirements: Node >= 23.6 (native type-stripping execution)

import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { writeAnswer } from "../lib/domain/agents/answers.ts";
import { relayedAnswer } from "../lib/domain/agents/brief.ts";
import { deliver, NewReportError } from "../lib/domain/agents/delivery.ts";
import { startLooking, type Look } from "../lib/domain/agents/look.ts";
import type { WorkerRow } from "../lib/domain/agents/overview.ts";
import { askAgain, newPanel, panelView, press, rowId, sent, withRows, workerText, type PanelAction, type PanelLine, type PanelState } from "../lib/domain/agents/panel.ts";
import { assertAgentName, withAgentsLock, type WorkerRecord } from "../lib/domain/agents/records.ts";
import { formatQuestion, isApproval, lastTurnReport, readReport, reportNumbers, withoutTicket, type Report, type ReportNote } from "../lib/domain/agents/reports.ts";
import { agentContext, openReports, parsed, refuseAgentCaller, requireRecord, runAgentTool, text, vscodeSteps } from "../lib/domain/agents/tool-support.ts";
import { openInTerminal, startOpeningInVscode } from "../lib/domain/agents/user-session.ts";
import { openScreen, type ScreenLayout } from "../lib/ui/screen.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const TOOL_NAME = "agent-control-panel";
const REFRESH_MS = 5000;
/** A worker that has just reported ends its turn within a moment; the screen stands still for it no longer than this. */
const TURN_END_MS = 5000;

function showUsage(): never {
  console.log(`Usage: ${TOOL_NAME} [--run RUN]

For: you, in a terminal of your own. An agent cannot run it.

Follow the workers, open them, and answer them. The list refreshes every ${REFRESH_MS / 1000} seconds. The workers
that need you come first, the longest waiting on top; then those that run, then
the rest. Below the list stands what the highlighted worker last reported.

Keys:
    Up, Down, a number    Choose a worker. It keeps its number while the panel runs
    Enter                 Open it in this terminal, without stopping it. Leave it with
                          Ctrl+Z, and the panel comes back
    v                     Open it in a tab of the VS Code window on its repo, or of a new
                          window. This stops the worker first; if it is in the middle of a
                          turn, the panel asks before it cuts that turn off. The panel
                          stays usable while the window opens
    a                     Answer what it asks, in one line. It goes to the worker exactly as
                          you typed it. Esc goes back without sending
    p                     Approve the document it asks you to approve, after a second key
    PgUp, PgDn            Scroll the report
    e                     Show or hide the ended workers of tickets that are released
    q, Ctrl+C             End the panel. The workers go on

While you have a worker open, the orchestrating session sends it nothing. It
hears when you leave, and it hears what you answer here. A "yes" typed as an answer
approves no document.

Options:
    --run RUN                   Only this run (default: all runs)
${usageCommonFlags({ noDryRun: true, noDevenv: true })}

Exit Codes:
    0 you ended the panel
    2 invalid arguments
    3 called by an agent or without a terminal
`);
  process.exit(0);
}

await runAgentTool(async () => {
  const cli = parsed(() => toolCli({ rejectEmptyValues: true, allowPositionals: false, name: TOOL_NAME, version: SCRIPT_VERSION, noDryRun: true, options: { run: { type: "string" } } }));
  if (cli.common.help) showUsage();
  const ctx = agentContext(import.meta.url);
  const run = text(cli, "run");
  if (run !== "") assertAgentName("run", run);
  refuseAgentCaller(ctx.agents, "an orchestrating session waits with agent-wait");

  let state: PanelState = newPanel();
  let rows: WorkerRow[] = [];
  let title = "Looking at the workers…";
  let trouble = "";
  let place: ScreenLayout = { lines: [], scroll: 0, page: 0, cursor: null };
  /** The newest report of the highlighted worker that waits for an answer. */
  let asked: Report | null = null;
  let deaf = false;
  let quit: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    quit = resolve;
  });

  /** The reports of the highlighted worker that wait for an answer, or else its last one. */
  const reported = (row: WorkerRow, record: WorkerRecord): Report[] => {
    // Read now, not with the list, so that a report that has just come is there at once.
    const open = openReports(ctx.agents, record);
    asked = open.at(-1) ?? null;
    const last = lastTurnReport(ctx.agents, row.run, row.worker);
    return open.length > 0 ? open : last === 0 ? [] : [readReport(ctx.agents, row.run, row.worker, last)];
  };
  const found = (row: WorkerRow): ReportNote[] => reportNumbers(ctx.agents, row.run, row.worker).flatMap((n) => readReport(ctx.agents, row.run, row.worker, n).notes.filter(withoutTicket));
  const about = (row: WorkerRow | undefined): PanelLine[] => {
    asked = null;
    if (row === undefined) return [];
    try {
      const record = requireRecord(ctx.agents, row.run, row.worker);
      const steps = !state.opening.has(rowId(row)) && record.openedIn === "vscode" && row.state !== "with-user" ? vscodeSteps(record, record.sessionId, false) : [];
      return workerText(row, reported(row, record), record.repo, steps, Date.now(), found(row));
    } catch (e) {
      return [{ text: errorMessage(e) }];
    }
  };
  const draw = (): void => {
    const text = about(rows.find((r) => rowId(r) === state.selected));
    const view = panelView(state, rows, text, title, Date.now(), asked);
    place = screen.draw({ ...view, message: [trouble, view.message].filter((m) => m !== "").join("\n") });
  };
  const say = (message: string): void => {
    state = { ...state, message };
    draw();
  };

  /** Send an answer or an approval, by the rules of agent-send, and note it for the orchestrator. */
  const send = (action: PanelAction & { do: "answer" | "approve" }, record: WorkerRecord): void => {
    const { run, worker } = record;
    const { questions } = readReport(ctx.agents, run, worker, action.report);
    const older = openReports(ctx.agents, record).filter((r) => r.number < action.report).map((r) => r.number);
    say(`Sending to ${worker}…`);
    const named = action.question === null ? "" : `question ${action.question} of `;
    const words = action.do === "answer" ? action.words : "";
    const approve = action.do === "approve" ? [{ report: action.report, question: action.question }] : [];
    const relayed = action.do === "answer" ? [relayedAnswer(words, `${named}your report ${action.report}${action.question === null ? "." : `: ${questions[action.question - 1]!.text}`}`)] : [];
    const warnings: string[] = [];
    let done: string[];
    try {
      done = deliver(ctx, record, { relayed, approve, others: [], takeBack: true }, { tool: TOOL_NAME, approvedBy: "panel", seen: action.seen, turnEndMs: TURN_END_MS, warn: (line) => warnings.push(line) });
    } catch (e) {
      if (!(e instanceof NewReportError)) throw e;
      state = askAgain({ ...state, message: "" }, worker, action, e.report);
      return draw();
    }
    const approved = action.do === "approve" ? questions.filter((q, i) => isApproval(q) && (action.question === null || action.question === i + 1)).map(formatQuestion) : [];
    withAgentsLock(ctx.agents, () => writeAnswer(ctx.agents, run, worker, { report: action.report, question: action.question, words, approved }));
    const dialog = / \(.*\)$/.exec(done.at(-1) ?? "")?.[0] ?? "";
    const rest = action.question === null || questions.length < 2 ? "" : " It has to ask again for what you did not answer in this report.";
    const closed = older.length === 0 ? "" : ` Its earlier report${older.length === 1 ? "" : "s"} ${older.join(", ")} no longer wait${older.length === 1 ? "s" : ""} for an answer.`;
    state = sent(state, [...warnings, ...done.slice(0, -1), `${action.do === "answer" ? "Your answer was sent" : "Your approval was sent"} to ${worker}${dialog}.${rest}${closed}`].join("\n"));
    draw();
  };

  const act = (action: PanelAction): void => {
    if (action.do === "quit") return quit();
    const row = rows.find((r) => rowId(r) === action.id)!;
    try {
      const record = requireRecord(ctx.agents, row.run, row.worker);
      // The claim does not keep this process out, because it is its own.
      if (state.opening.has(action.id)) return say(`${row.worker} is being opened in VS Code; try again when that is done.`);
      if (action.do === "answer" || action.do === "approve") send(action, record);
      else if (action.do === "vscode") {
        const opening = (on: boolean): void => {
          const others = [...state.opening].filter((id) => id !== action.id);
          state = { ...state, opening: new Set(on ? [...others, action.id] : others) };
        };
        opening(true);
        say(`Opening ${row.worker} in VS Code. A new window takes about half a minute.`);
        startOpeningInVscode(ctx.agents, record, TOOL_NAME, action.cutOff, (result) => {
          opening(false);
          say("error" in result ? result.error : `${row.worker}: ${result.lines.join("\n")}`);
          looker.ask();
        });
      } else {
        openInTerminal(ctx.agents, record, TOOL_NAME, (attach, hint) => screen.suspend(() => {
          console.log(`${row.worker} (${row.ticket}, /${row.skill}). ${hint}`);
          return attach();
        }));
      }
    } catch (e) {
      say(errorMessage(e));
    }
    // The screen stood still meanwhile. A key pressed in that time was meant for what it showed before.
    // It is waiting already, so it arrives in the next round of the event loop, before the second callback.
    if (action.do === "answer" || action.do === "approve") {
      deaf = true;
      setImmediate(() => setImmediate(() => { deaf = false; }));
    }
    looker.ask();
  };

  const looker = startLooking(ctx.agents, run, (look: Look) => {
    if ("error" in look) trouble = `The list is not up to date: ${look.error}`;
    else {
      trouble = "";
      rows = look.rows;
      state = withRows(state, rows);
      title = `${run === "" ? "All runs" : `Run ${run}`}, ${new Date().toLocaleTimeString()}, refreshed every ${REFRESH_MS / 1000} s`;
    }
    draw();
  });
  const screen = openScreen({
    key(key) {
      if (deaf && key.name !== "interrupt") return;
      const pressed = press(state, rows, key, { scroll: place.scroll, page: place.page, now: Date.now(), asked });
      state = pressed.state;
      draw();
      if (pressed.action !== null) act(pressed.action);
    },
    end: () => quit(),
  });
  const timer = setInterval(() => looker.ask(), REFRESH_MS);
  try {
    draw();
    looker.ask();
    await ended;
  } finally {
    clearInterval(timer);
    looker.stop();
    screen.close();
  }
  return 0;
});
