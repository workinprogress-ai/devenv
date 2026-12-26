// delivery.ts — giving a worker its next message, for agent-send and for the
// control panel. The rules are here once: whether the worker can take a message
// now, what an approval needs, and what is recorded before and after.
import { existsSync, readFileSync } from "node:fs";
import { errorMessage } from "../../core/logging.ts";
import { adapterFor, AgentCliError } from "./adapter.ts";
import { requestFingerprint } from "./approval.ts";
import { relayedApproval } from "./brief.ts";
import { updateRecord, withAgentsLock, type WorkerRecord } from "./records.ts";
import { formatQuestion, isApproval, lastTurnReport, reportNumbers, type ReportQuestion } from "./reports.ts";
import { AgentRefusal, changeModel, liveStateAfterReport, markHandled, openAt, openReports, requireRecord, stopIfEnded, withClaim, type AgentContext } from "./tool-support.ts";
import { workerEnv } from "./worker-env.ts";

export interface ApprovalOf {
  report: number;
  /** One question of the report, counted from 1; null for every approval it asks for. */
  question: number | null;
}

export interface Message {
  /** The parts of the message, each with its prefix; approvals come after the first `relayed` ones. */
  relayed: string[];
  approve: ApprovalOf[];
  others: string[];
  /** The user is done with a worker that was handed to them. */
  takeBack: boolean;
}

export interface DeliveryOptions {
  tool: string;
  dryRun?: boolean;
  /** Who says yes: the words next to the approval, which the orchestrator passes on, or the user in the control panel, who has the request before them. */
  approvedBy?: "words" | "panel";
  /** The number of the worker's last report that the user has seen. When it has another one by the time of sending, NewReportError says so and nothing is sent. */
  seen?: number;
  /** How long a worker that has just reported may take to end its turn. */
  turnEndMs?: number;
  /** Gets what went differently on the way, also when the message fails afterwards. */
  warn: (line: string) => void;
}

/** The worker reported again before the message went out. */
export class NewReportError extends Error {
  readonly report: number;
  constructor(worker: string, report: number) {
    super(`worker ${worker} has reported again (report ${report})`);
    this.report = report;
  }
}

/** The approval part of the message, after checking that each request is open, was shown, and still stands for the same thing. */
function approvals(agents: string, record: WorkerRecord, wanted: ApprovalOf[], by: "words" | "panel"): string[] {
  const open = openReports(agents, record);
  const byReport = new Map<number, Set<ReportQuestion>>();
  for (const { report: number, question } of wanted) {
    const report = open.find((r) => r.number === number);
    if (report === undefined) throw new AgentRefusal(`report ${number} of worker ${record.worker} is not waiting for an answer (open: ${open.map((r) => r.number).join(", ") || "none"})`);
    if (by === "words" && number > Math.max(record.shownReports, record.handledReports)) throw new AgentRefusal(`agent-wait has not returned report ${number} yet, so the user cannot have seen it`);
    const requests = question === null ? report.questions.filter(isApproval) : report.questions.slice(question - 1, question);
    if (requests.length === 0 || !requests.every(isApproval)) throw new AgentRefusal(`report ${number} has no request for approval${question === null ? "" : ` as question ${question}`}`);
    byReport.set(number, new Set([...(byReport.get(number) ?? []), ...requests]));
  }
  return [...byReport].map(([number, requests]) => {
    for (const q of requests) {
      const now = existsSync(q.file!) ? requestFingerprint(q.kind as "approve" | "approve-agenda", q.text, readFileSync(q.file!, "utf8")) : null;
      if (now === null || !now.ok || now.fingerprint !== q.fingerprint) {
        throw new AgentRefusal(`${q.file} is not what worker ${record.worker} asked about in report ${number} any more; have the worker look at it and ask again`);
      }
    }
    return relayedApproval(number, [...requests].map(formatQuestion), by);
  });
}

/** Send the message, or throw an AgentRefusal that says why not. Returns what happened, one line each. */
export function deliver(ctx: AgentContext, target: WorkerRecord, message: Message, options: DeliveryOptions): string[] {
  const { run, worker } = target;
  if (target.ended) throw new AgentRefusal(`worker ${worker} was ended with agent-stop; it takes no more messages`);
  const give = (record: WorkerRecord): string[] => {
    const live = liveStateAfterReport(ctx.agents, record, options.turnEndMs);
    if (live.state === "working") throw new AgentRefusal(`worker ${worker} is working (${live.detail}); wait for its report, or stop it first`);
    if (live.state === "with-user") throw new AgentRefusal(`worker ${worker} is open in a session of the user, and a message now would start a copy of it. It is open ${openAt(record, live)}`);
    if (live.state === "missing") throw new AgentRefusal(`${record.cli} does not know the session of worker ${worker} (${live.detail})`);
    // Looked at last: its turn is over now, so no report can come between this and the message.
    const last = lastTurnReport(ctx.agents, run, worker);
    if (options.seen !== undefined && last !== options.seen) throw new NewReportError(worker, last);
    if (record.heldSince !== "" && !message.takeBack) {
      throw new AgentRefusal(`worker ${worker} was handed to the user at ${record.heldSince}; send with --take-back once the user says they are done`);
    }
    const text = [...message.relayed, ...approvals(ctx.agents, record, message.approve, options.approvedBy ?? "words"), ...message.others].join("\n\n");
    if (options.dryRun === true) return [`would send to worker ${worker} (${live.state}):\n${text}`];

    const done: string[] = [];
    const env = workerEnv(process.env, { run, worker, toolsDir: ctx.toolsDir });
    // Record the new turn first: the worker can report before this tool gets to run
    // again, and that report belongs to the new turn. Undo it if the message did not arrive.
    withAgentsLock(ctx.agents, () =>
      markHandled(ctx.agents, record, (r) => {
        r.reportsAtSend = reportNumbers(ctx.agents, run, worker).at(-1) ?? 0;
        r.handledSilence = "";
        Object.assign(r, { heldSince: "", userProcess: "", userSince: "", openedIn: "", leftAt: "" });
      }),
    );
    // A model chosen while the worker was busy goes with this message. If that fails, the
    // message goes out on the old model, and the choice stays for the next one.
    const withNextModel = (): boolean => {
      if (record.nextModel === "") return false;
      try {
        changeModel(ctx, record, live.sessionId, record.nextModel, record.nextEffort || record.effort, text);
        done.push(`worker ${worker} now uses ${record.nextModel}`);
        return true;
      } catch (e) {
        // Only when no other session can have the message; a second one would do the work twice.
        if (!(e instanceof AgentCliError) || e.leftover !== "none") throw e;
        options.warn(`worker ${worker} keeps its model for now, changing to ${record.nextModel} failed: ${errorMessage(e)}`);
        return false;
      }
    };
    try {
      if (!withNextModel()) adapterFor(record.cli).send(live.sessionId, record.repo, text, env.launchEnv);
    } catch (e) {
      // Cut off in the middle, the message may have arrived; then the new turn stands.
      if (e instanceof AgentCliError && e.leftover === "unclear") {
        throw new AgentCliError(`${e.message}\nThe message may or may not have arrived. Look at the worker before you send it again.`, "unclear");
      }
      withAgentsLock(ctx.agents, () =>
        updateRecord(ctx.agents, run, worker, (r) => {
          const { handledReports, reportsAtSend, handledSilence, heldSince, openedIn, leftAt } = record;
          Object.assign(r, { handledReports, reportsAtSend, handledSilence, heldSince, openedIn, leftAt });
        }),
      );
      throw e;
    }
    stopIfEnded(ctx.agents, record, requireRecord(ctx.agents, run, worker).sessionId || live.sessionId);
    done.push(`sent to worker ${worker}${live.state === "asking" || live.state === "permission" ? " (an open dialog in the worker was closed by this)" : ""}`);
    return done;
  };
  return options.dryRun === true ? give(target) : withClaim(ctx.agents, target, options.tool, give);
}
