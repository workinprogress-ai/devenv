// records.ts — the run folder of orchestrated workers: one folder per run under
// .runtime/agents/, one JSON record per worker. Records are the machine's memory
// of what was started; the live state of a session always comes from its CLI.
//
// Layout:
//   <agents dir>/<run>/workers/<worker>.json     worker record
//   <agents dir>/<run>/reports/<worker>/NNN.md   numbered reports (reports.ts)
//   <agents dir>/<run>/answers/<worker>/NNN.json  the user's answers from the control panel (answers.ts)
//   <agents dir>/.lock                           serializes check-then-record
//
// Every write goes through a temporary file and a rename, so a reader never
// sees half a record. A record that does not parse is an error, never skipped:
// a launch check that silently ignored a record could start a second worker
// in an occupied repo.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getRepoRoot } from "../../core/git.ts";
import { acquireInstanceLock } from "../../core/instance-lock.ts";

export interface WorkerRecord {
  run: string;
  /** Worker ID within the run; also the record's file name. */
  worker: string;
  /** Session name of the orchestrator that started it. */
  orchestrator: string;
  /** owner/repo#N in lower case, or the resolved path of a local ticket file (normalizeTicket). */
  ticket: string;
  /** Skill directory name, e.g. devenv-plan. */
  skill: string;
  attended: boolean;
  changesCode: boolean;
  /** Absolute, symlink-resolved root of the repo the worker works in. */
  repo: string;
  cli: string;
  cliVersion: string;
  model: string;
  effort: string;
  /** The level of work the model was chosen for (standard, complex); empty when none was given, or the model was changed since. */
  level: string;
  /** The CLI's own session ID; empty while the start is under way, or when it was cut off. */
  sessionId: string;
  /** Display name of the session in the CLI. */
  name: string;
  startedAt: string;
  /** The session is over for good (stopped or finished); it sends and receives nothing more. */
  ended: boolean;
  /**
   * The ticket no longer holds its place. A documents worker releases when it
   * ends. A code-changing worker keeps the repo after it ends, until the
   * ticket's work is committed and its PR is open.
   */
  released: boolean;
  /** Highest report number the orchestrator has handled. */
  handledReports: number;
  /** Number of the worker's last report when it last got a message (or was started); a later report belongs to the current turn. */
  reportsAtSend: number;
  /** Highest report number that agent-wait has returned; only those can be marked as handled without naming a number. */
  shownReports: number;
  /** The silent condition (stopped, stalled, blocked) that agent-wait returned last, as its key; empty for none. */
  shownSilence: string;
  /** The silent condition the orchestrator has handled. Another condition, or the same one after new activity, is new. */
  handledSilence: string;
  /** When the worker was handed to the user (ISO time); empty while the orchestrator has it. */
  heldSince: string;
  /** The plan a delegate worker executes; empty for any other worker. */
  plan: string;
  /** When the model was last changed (ISO time); empty when it is still the one of the start. An older answer in the log does not show the model in use. */
  modelSince: string;
  /** A model chosen for the worker while it was busy; it takes effect with the next message. Empty for none. */
  nextModel: string;
  /** The effort to go with nextModel; empty keeps the one the worker has. */
  nextEffort: string;
  /** The process that is changing the worker or has it open right now, see claims.ts; empty for none. */
  claim: string;
  /** When a tool last saw the user leave the session (ISO time); empty when that never happened. */
  leftAt: string;
  /** The report, by number, for which agent-wait has returned that the user went on with the worker; empty for none. */
  shownActive: string;
  /** The one the orchestrator has handled. */
  handledActive: string;
  /** The highest number of the answers from the control panel that agent-wait has returned, and that the orchestrator has handled; empty for none. */
  shownAnswers: string;
  handledAnswers: string;
  /** What heldSince goes back to: "report" when the worker said that the user is there, empty when a tool handed it over. */
  heldBy: string;
  /** The process of the session that the user has open, see user-session.ts; empty for none. */
  userProcess: string;
  /** Since when the user has the session open (ISO time); empty while they do not. */
  userSince: string;
  /** "vscode" when the worker was handed over for VS Code and has not come back; empty otherwise. */
  openedIn: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export class AgentRecordError extends Error {}

/** A run or worker name is used as a file name, so it is restricted to safe characters. */
export function assertAgentName(kind: "run" | "worker", value: string): void {
  if (!NAME.test(value)) {
    throw new AgentRecordError(`${kind} name "${value}" is not valid: use letters, digits, dot, dash and underscore (at most 64, not starting with a symbol)`);
  }
}

/** The folder that holds all runs: DEVENV_AGENTS_DIR when set (tests, sandboxes), else <root>/.runtime/agents. */
export function agentsDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env["DEVENV_AGENTS_DIR"];
  return override !== undefined && override !== "" ? override : join(root, ".runtime", "agents");
}

export const runDir = (agents: string, run: string): string => join(agents, run);
const workersDir = (agents: string, run: string): string => join(agents, run, "workers");
export const recordPath = (agents: string, run: string, worker: string): string => join(workersDir(agents, run), `${worker}.json`);

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The root of the git repo a folder belongs to, symlinks resolved, so that every spelling of one repo and its subfolders compare equal. */
export const canonicalRepo = (folder: string): string => real(getRepoRoot(folder) ?? folder);

/** One spelling per ticket: "Acme/App#41" and "acme/app#41" are the same ticket, and so are two paths to one file. */
export function normalizeTicket(raw: string): string {
  const value = raw.trim();
  const m = /^([\w.-]+\/[\w.-]+)#0*([1-9]\d*)$/.exec(value);
  if (m && !value.startsWith("./") && !value.startsWith("../")) return `${m[1]!.toLowerCase()}#${m[2]!}`;
  if (value === "" || /[\n\r]/.test(value) || value.includes("://")) throw new AgentRecordError(`ticket "${value}" is not owner/repo#N or the path of a ticket file`);
  return real(value);
}

export function writeFileAtomic(path: string, content: string): void {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

const STRING_FIELDS = ["run", "worker", "orchestrator", "ticket", "skill", "repo", "cli", "cliVersion", "model", "effort", "sessionId", "name", "startedAt", "heldSince", "shownSilence", "handledSilence"] as const;
const BOOLEAN_FIELDS = ["attended", "changesCode", "ended", "released"] as const;
const COUNT_FIELDS = ["handledReports", "reportsAtSend", "shownReports"] as const;
/** Fields that records written by an earlier version of the tools do not have, with the value that stands for that. */
const LATER_FIELDS = { level: "", plan: "", modelSince: "", nextModel: "", nextEffort: "", claim: "", leftAt: "", shownActive: "", handledActive: "", shownAnswers: "", handledAnswers: "", heldBy: "", userProcess: "", userSince: "", openedIn: "" } as const;
/** The later fields of a new record. */
export const NO_LATER_FIELDS: { [K in keyof typeof LATER_FIELDS]: string } = LATER_FIELDS;

function parseRecord(text: string, path: string): WorkerRecord {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new AgentRecordError(`worker record ${path} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new AgentRecordError(`worker record ${path} is not an object`);
  const o: Record<string, unknown> = { ...LATER_FIELDS, ...raw };
  for (const k of [...STRING_FIELDS, ...(Object.keys(LATER_FIELDS) as (keyof typeof LATER_FIELDS)[])]) if (typeof o[k] !== "string") throw new AgentRecordError(`worker record ${path}: "${k}" is missing or not text`);
  for (const k of BOOLEAN_FIELDS) if (typeof o[k] !== "boolean") throw new AgentRecordError(`worker record ${path}: "${k}" is missing or not true/false`);
  for (const k of COUNT_FIELDS) {
    if (!Number.isInteger(o[k]) || (o[k] as number) < 0) throw new AgentRecordError(`worker record ${path}: "${k}" is missing or not a whole number`);
  }
  return o as unknown as WorkerRecord;
}

export function writeRecord(agents: string, record: WorkerRecord): void {
  assertAgentName("run", record.run);
  assertAgentName("worker", record.worker);
  mkdirSync(workersDir(agents, record.run), { recursive: true });
  writeFileAtomic(recordPath(agents, record.run, record.worker), `${JSON.stringify(record, null, 2)}\n`);
}

export function readRecord(agents: string, run: string, worker: string): WorkerRecord | null {
  const path = recordPath(agents, run, worker);
  if (!existsSync(path)) return null;
  return parseRecord(readFileSync(path, "utf8"), path);
}

/** Read, change and write one record. Throws when the record does not exist. */
export function updateRecord(agents: string, run: string, worker: string, change: (r: WorkerRecord) => void): WorkerRecord {
  const record = readRecord(agents, run, worker);
  if (record === null) throw new AgentRecordError(`no worker "${worker}" in run "${run}"`);
  change(record);
  writeRecord(agents, record);
  return record;
}

/** Forget a worker that never started. */
export function removeRecord(agents: string, run: string, worker: string): void {
  rmSync(recordPath(agents, run, worker), { force: true });
}

export function listRuns(agents: string): string[] {
  if (!existsSync(agents)) return [];
  return readdirSync(agents, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(workersDir(agents, e.name)))
    .map((e) => e.name)
    .sort();
}

export function listRecords(agents: string, run: string): WorkerRecord[] {
  const dir = workersDir(agents, run);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .map((n) => parseRecord(readFileSync(join(dir, n), "utf8"), join(dir, n)));
}

/** The records of every run on this machine; the launch rules hold across runs. */
export function listAllRecords(agents: string): WorkerRecord[] {
  return listRuns(agents).flatMap((run) => listRecords(agents, run));
}

/**
 * Release a ticket in every run: its work is committed and its PR is open, or it
 * was given up. A worker that has not ended keeps its place.
 */
export function releaseTicket(agents: string, ticket: string): number {
  let changed = 0;
  for (const r of listAllRecords(agents)) {
    if (r.ticket !== ticket || r.released || !r.ended) continue;
    r.released = true;
    writeRecord(agents, r);
    changed += 1;
  }
  return changed;
}

/**
 * Run fn while holding the agents lock, so that "check the records, then add
 * one" cannot interleave between two starts. Waits up to waitMs for a live
 * holder; a lock whose holder is gone is taken over by the lock itself.
 */
export function withAgentsLock<T>(agents: string, fn: () => T, waitMs = 15_000): T {
  mkdirSync(agents, { recursive: true });
  const lockPath = join(agents, ".lock");
  const deadline = Date.now() + waitMs;
  for (;;) {
    const got = acquireInstanceLock(lockPath);
    if (got.ok) {
      try {
        return fn();
      } finally {
        got.lock.release();
      }
    }
    if ("error" in got) throw new AgentRecordError(`cannot take the agents lock ${lockPath}: ${got.error}`);
    if (Date.now() >= deadline) {
      throw new AgentRecordError(`another agent tool holds ${lockPath}${got.ownerPid !== undefined ? ` (pid ${got.ownerPid})` : ""}; try again in a moment`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
  }
}
