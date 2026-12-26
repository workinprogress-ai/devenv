// answers.ts — what the user answered or approved in the control panel, as
// numbered files in the run folder. The worker has it already; agent-wait passes
// it to the orchestrator, which would otherwise go on asking.
//
//   <agents dir>/<run>/answers/<worker>/NNN.json
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertAgentName, writeFileAtomic } from "./records.ts";

export interface PanelAnswer {
  number: number;
  at: string;
  /** The report that it belongs to. */
  report: number;
  /** The question of the report that it answers, counted from 1; null for the whole report. */
  question: number | null;
  /** What the user typed; empty for an approval. */
  words: string;
  /** The requests that the user approved, as the worker wrote them. */
  approved: string[];
}

const dirOf = (agents: string, run: string, worker: string): string => {
  assertAgentName("run", run);
  assertAgentName("worker", worker);
  return join(agents, run, "answers", worker);
};

/** All answers after a number, in order. */
export function readAnswersAfter(agents: string, run: string, worker: string, after: number): PanelAnswer[] {
  const dir = dirOf(agents, run, worker);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((n) => Number(/^(\d+)\.json$/.exec(n)?.[1] ?? 0))
    .filter((n) => n > after)
    .sort((a, b) => a - b)
    .map((n) => JSON.parse(readFileSync(join(dir, `${String(n).padStart(3, "0")}.json`), "utf8")) as PanelAnswer);
}

/** Call it under the agents lock. */
export function writeAnswer(agents: string, run: string, worker: string, answer: Omit<PanelAnswer, "number" | "at">): PanelAnswer {
  const number = (readAnswersAfter(agents, run, worker, 0).at(-1)?.number ?? 0) + 1;
  const written: PanelAnswer = { number, at: new Date().toISOString(), ...answer };
  const dir = dirOf(agents, run, worker);
  mkdirSync(dir, { recursive: true });
  writeFileAtomic(join(dir, `${String(number).padStart(3, "0")}.json`), `${JSON.stringify(written, null, 2)}\n`);
  return written;
}
