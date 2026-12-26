// harness/gh-rulesets-stub.ts — a `gh` that keeps one repository's rulesets in
// a JSON file, so a test asserts the protection that results from a tool run
// and not just the calls it made. It answers the ruleset, branch-rule and
// workflow reads the way GitHub does (disabled rulesets are not in force,
// bypass_actors can be withheld) and applies POST and PUT to the state.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALLS_LOG_NAME, stubCli } from "./stubs.ts";

export interface StubRuleset {
  id: number;
  name: string;
  target?: string;
  enforcement?: string;
  conditions?: unknown;
  bypass_actors?: unknown[];
  rules: Array<{ type: string; parameters?: Record<string, unknown> }>;
  /** Set for a ruleset the repository inherits; default "Repository". */
  source_type?: string;
}

export interface GhRulesetsState {
  /** What `gh repo view` and the branch-rule source report. */
  repo: string;
  defaultBranch: string;
  rulesets: StubRuleset[];
  /** Workflow files on the default branch, by file name. */
  workflows: Record<string, string>;
  /** Names of the workflow files that are switched off. */
  disabledWorkflows?: string[];
  /** Answer rulesets without bypass_actors, as for a caller without admin. */
  hideBypass?: boolean;
  /** `gh repo view` fails until `gh repo create` has run. */
  repoMissingUntilCreated?: boolean;
  /** A call whose argv contains one of these fails with HTTP 500; `-X PUT`
   * joins the method and the path, as in "-X PUT repos/o/r/rulesets/1". */
  fail?: string[];
}

const SCRIPT = (file: string, log: string): string => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const line = args.join(" ");
fs.appendFileSync(${JSON.stringify(log)}, "gh " + line.replaceAll("\\n", " ") + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
const out = (v) => { process.stdout.write(typeof v === "string" ? v : JSON.stringify(v)); process.exit(0); };
if ((state.fail ?? []).some((f) => line.includes(f))) { console.error("gh: HTTP 500"); process.exit(1); }
if (args[0] === "repo" && args[1] === "create") {
  fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ ...state, repoMissingUntilCreated: false }));
  process.exit(0);
}
if (args[0] === "repo" && args[1] === "view") {
  if (state.repoMissingUntilCreated === true) { console.error("not found"); process.exit(1); }
  out(state.repo + "\\n");
}
if (args[0] === "pr" && args[1] === "list") out("[]");
if (args[0] !== "api") process.exit(0);
const path = args.find((a) => a.startsWith("repos/")) ?? "";
const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
const source = (r) => r.source_type ?? "Repository";
if (args[1] === "graphql") {
  const names = Object.keys(state.workflows);
  const entries = names.map((name) => ({ name, object: { text: state.workflows[name], isTruncated: false } }));
  out({ data: { repository: { object: names.length === 0 ? null : { entries } } } });
}
if (path.endsWith("/actions/workflows")) out((state.disabledWorkflows ?? []).map((f) => ".github/workflows/" + f + "\\n").join(""));
if (args.includes(".default_branch")) out(state.defaultBranch + "\\n");
if (path.includes("/rules/branches/")) {
  out([state.rulesets.filter((r) => (r.enforcement ?? "active") === "active").flatMap((r) =>
    r.rules.map((rule) => ({ ...rule, ruleset_id: r.id, ruleset_source_type: source(r), ruleset_source: source(r) === "Repository" ? state.repo : state.repo.split("/")[0] })))]);
}
const body = () => {
  const from = args[args.indexOf("--input") + 1];
  return JSON.parse(fs.readFileSync(from === "-" ? 0 : from, "utf8"));
};
const save = () => fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(state));
if (/\\/rulesets$/.test(path)) {
  if (method === "POST") {
    state.rulesets.push({ id: 1000 + state.rulesets.length, ...body() });
    save();
    out("{}");
  }
  out(state.rulesets.map(({ id, name, enforcement }) => ({ id, name, enforcement })));
}
const id = /\\/rulesets\\/(\\d+)$/.exec(path)?.[1];
if (id !== undefined) {
  const at = state.rulesets.findIndex((r) => String(r.id) === id);
  if (at < 0) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  if (method === "PUT") {
    state.rulesets[at] = { id: Number(id), ...body() };
    save();
    out("{}");
  }
  const { bypass_actors, ...rest } = state.rulesets[at];
  out(state.hideBypass === true ? rest : { bypass_actors: bypass_actors ?? [], ...rest });
}
process.exit(0);
`;

/** Install the stub in DIR; put DIR on PATH with pathWithStubs. Calls are
 * logged like every other stub's. */
export function stubGhRulesets(
  dir: string,
  initial: Partial<GhRulesetsState> = {},
): { state: () => GhRulesetsState; update: (change: Partial<GhRulesetsState>) => void } {
  const file = join(dir, "rulesets.json");
  const state = (): GhRulesetsState => JSON.parse(readFileSync(file, "utf8")) as GhRulesetsState;
  const write = (s: GhRulesetsState): void => writeFileSync(file, JSON.stringify(s));
  write({ repo: "test-org/svc", defaultBranch: "master", rulesets: [], workflows: {}, ...initial });
  stubCli(dir, "gh", SCRIPT(file, join(dir, CALLS_LOG_NAME)));
  return { state, update: (change) => write({ ...state(), ...change }) };
}
