// engine.ts — the command guard's hook entry point.
//
// One script serves every host (Claude Code, the Copilot Local harness, the shared
// Copilot runtime). It reads one hook payload on standard input, judges terminal
// commands with the policy's rules, and answers:
//   allow  exit 0, nothing written
//   deny   exit 2, the reason as one line of JSON on stdout (nested for Claude, flat for the
//          Copilot CLI and the shared runtime) AND as text on stderr, because no single
//          channel works on every host
// The I/O contract, with the measured behavior of each host, is docs/Command-Guard.md.
//
// No path exits 1. Two of the three hosts treat exit 1 as "the hook failed, run the
// command anyway", so a guard that crashes would silently turn itself off. Every
// failure — bad input, a bad policy, a rule that throws, a module that will not load
// — is therefore a deny with exit 2 and an explanation. Only Node's own fs and module
// built-ins are imported at load time; every guard module loads inside the guarded path
// through require(), so a sibling file that will not load is caught like any other error
// (a static import would fail the whole process with exit 1 instead). What the guard let through without being able to
// judge it (a program built at run time, a heredoc it cannot read) is appended to the observe
// log after the answer is written (observe.ts); the log can never change the answer.
//
// TypeScript run directly by Node (`node tools/guard/engine.ts`, type stripping, no build
// step), with no dependency outside this directory and the shared tier resolver: it runs in
// a hook process on every terminal command.

import { readFileSync, realpathSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Grant } from "./grants.ts";
import type { Observation, RuleContext, RuleModule } from "./rule.ts";
import type { Policy } from "./policy-schema.ts";
import type { RealPath, Workspace } from "./scope.ts";
import type { Snapshot } from "./tiers.ts";
import type { UnlistedSetting } from "./unlisted.ts";
import type * as AdapterClaudeModule from "./adapter-claude.ts";
import type * as AdapterCopilotModule from "./adapter-copilot.ts";
import type * as GrantsModule from "./grants.ts";
import type * as ObserveModule from "./observe.ts";
import type * as ParseModule from "./parse.ts";
import type * as PolicySchemaModule from "./policy-schema.ts";
import type * as ScopeModule from "./scope.ts";
import type * as TiersModule from "./tiers.ts";
import type * as UnlistedModule from "./unlisted.ts";

const require = createRequire(import.meta.url);

export const TERMINAL_TOOLS = ["Bash", "run_in_terminal", "bash"];

// The hook protocol's two answers. Exit 1 is deliberately not a constant here:
// it must be unreachable (see the header).
const EXIT_ALLOW = 0;
const EXIT_DENY = 2;

// Rule modules register here, in order; the first to deny wins. A rule module
// exports { name, evaluate(invocations, ctx) } and returns null to pass or
// { reason } to deny.
const RULE_MODULES = ["./rules-tiers.ts", "./heredoc.ts"];

/** The seams a test or the replay tool uses to drive the engine without the real policy, snapshot or file system. */
export interface RunOptions {
  policy?: Policy;
  tiers?: Snapshot;
  tiersFile?: string;
  grants?: Grant[];
  /** The unlisted-command setting; the real one is read from the user's config home. */
  unlisted?: UnlistedSetting;
  workspace?: Workspace | null;
  realpath?: RealPath;
  rules?: RuleModule[];
  /** A toolbox root to protect as it stands, with no clone mapping; without it the engine's own checkout (or the toolbox holding it, for a clone) is protected. */
  toolboxRoot?: string;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  observed: Observation[];
}

type Decision =
  | { action: "allow"; observed: Observation[] }
  | { action: "deny"; reason: string; rule: string; observed: Observation[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const messageOf = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return m.trim() === "" ? "unknown error" : m;
};

function denyDecision(reason: string, rule: string, observed: Observation[]): Decision {
  return { action: "deny", reason, rule, observed };
}

function dialectOf(payload: unknown): "snake" | "camel" | null {
  if (!isObject(payload)) return null;
  if ("tool_name" in payload || "tool_input" in payload) return "snake";
  if ("toolName" in payload || "toolArgs" in payload) return "camel";
  return null;
}

/** The user's valid grants right now. A file that cannot be read, or a store that will not load,
 *  grants nothing and never denies by itself: the command is judged as if no grant existed. */
function grantsNow(options: RunOptions): Grant[] {
  if (options.grants !== undefined) return options.grants;
  try {
    const store = require("./grants.ts") as typeof GrantsModule;
    return store.readGrants(store.grantsPath(process.env));
  } catch {
    return [];
  }
}

/** Events that run after a tool call; a command is already done by then, so there is nothing to refuse. Only
 *  these known names are let through uninspected: an unknown, misspelled or differently cased event is judged
 *  like a pre-call, because allowing on "anything that is not PreToolUse" would let a payload skip the guard
 *  by naming itself something else. */
const NON_PRE_EVENTS: ReadonlySet<string> = new Set(["posttooluse", "posttoolusefailure"]);
const normalizeEvent = (name: string): string => name.toLowerCase().replace(/[_-]/g, "");

/** Judge one parsed payload. Throws on internal failure; run() turns that into a deny. */
export function decide(payload: unknown, options: RunOptions): Decision {
  const observed: Observation[] = [];
  const dialect = dialectOf(payload);
  if (dialect === null || !isObject(payload)) {
    return denyDecision(
      "Unrecognized hook payload: expected snake_case tool_name and tool_input, or camelCase toolName and toolArgs, so the command cannot be checked and is not allowed.",
      "engine",
      observed,
    );
  }
  const event = dialect === "snake" ? payload["hook_event_name"] : undefined;
  if (typeof event === "string" && NON_PRE_EVENTS.has(normalizeEvent(event))) return { action: "allow", observed };
  const tool = dialect === "snake" ? payload["tool_name"] : payload["toolName"];
  if (!TERMINAL_TOOLS.includes(tool as string)) return { action: "allow", observed };

  let args: unknown = dialect === "snake" ? payload["tool_input"] : payload["toolArgs"];
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return denyDecision("The terminal tool's toolArgs is not valid JSON, so the command cannot be checked and is not allowed.", "engine", observed);
    }
  }
  if (!isObject(args) || typeof args["command"] !== "string") {
    return denyDecision("A terminal tool call without a string `command` cannot be checked, so it is not allowed.", "engine", observed);
  }
  const command = args["command"];

  const { parseCommand } = require("./parse.ts") as typeof ParseModule;
  const schema = require("./policy-schema.ts") as typeof PolicySchemaModule;
  const policy = options.policy !== undefined ? options.policy : schema.loadPolicy();
  const policyErrors = schema.validatePolicy(policy);
  if (policyErrors.length > 0) {
    return denyDecision(`The guard policy is invalid (${policyErrors[0]}), so commands are not allowed until it is repaired.`, "engine", observed);
  }

  // The tier snapshot is the guard's only source of command classification. One that
  // is missing, unreadable or invalid cannot be trusted, so nothing is allowed until it
  // is regenerated; the text is for the person who can repair it.
  const tiersModule = require("./tiers.ts") as typeof TiersModule;
  let tiers: Snapshot;
  try {
    tiers = options.tiers !== undefined ? options.tiers : tiersModule.loadSnapshot(options.tiersFile);
  } catch (e) {
    if (!(e instanceof tiersModule.TierSnapshotError)) throw e;
    return denyDecision(
      `The command tier snapshot cannot be used (${e.kind}: ${messageOf(e)}), so commands are not allowed until it is repaired. Tell the user: run \`node tools/internal/devenv-generate-descriptor-outputs.ts --write\` from the workspace.`,
      "tiers",
      observed,
    );
  }

  const parsed = parseCommand(command);
  if (parsed.problems.length > 0 && policy.parse.onProblem === "deny") {
    return denyDecision(`${policy.parse.problemDenyText} (${parsed.problems[0]})`, "parse", observed);
  }
  for (const inv of parsed.invocations) {
    if (inv.dynamic) observed.push({ kind: "dynamic-program", command });
  }

  // Where a git command lands is judged against the workspace, whose root is derived from
  // where this guard lives. `options.workspace` and `options.realpath` are the test and
  // replay seam: a fixed root and a file system that need not exist.
  const scopeModule = require("./scope.ts") as typeof ScopeModule;
  const realpath: RealPath = options.realpath !== undefined ? options.realpath : (p) => realpathSync(p);
  const workspace = options.workspace !== undefined ? options.workspace : scopeModule.deriveWorkspaceRoot(import.meta.dirname, realpath);
  const scope = { workspace, startDir: typeof payload["cwd"] === "string" ? payload["cwd"] : undefined, policy: policy.scope, realpath, toolboxRoot: options.toolboxRoot };

  const unlistedModule = require("./unlisted.ts") as typeof UnlistedModule;
  const unlisted = options.unlisted !== undefined ? options.unlisted : unlistedModule.readSetting(unlistedModule.unlistedPath(process.env));

  const rules = options.rules !== undefined ? options.rules : RULE_MODULES.map((m) => require(m) as RuleModule);
  const ctx: RuleContext = { policy, command, tiers, grants: grantsNow(options), scope, unlisted, observed };
  for (const rule of rules) {
    const verdict = rule.evaluate(parsed.invocations, ctx);
    if (verdict !== null && verdict !== undefined) {
      return denyDecision(verdict.reason, rule.name || "rule", observed);
    }
  }

  if (observed.some((o) => o.kind === "dynamic-program") && policy.parse.onDynamicProgram === "deny") {
    return denyDecision(policy.parse.dynamicDenyText, "parse", observed);
  }
  return { action: "allow", observed };
}

/** The deny answer in the dialect of the host that asked. Claude and the Local harness (snake_case)
 *  read the nested form; the Copilot CLI and the shared runtime (camelCase) read the flat form, so
 *  each gets its own; a payload nobody recognized gets both keys. Exit 2 and the reason on stderr
 *  go with every form. The adapters own the shapes; a failure to load one falls back to the nested
 *  form written inline, because a deny must never turn into anything else. */
function denyResult(reason: string, observed: Observation[], dialect: "snake" | "camel" | null = null): RunResult {
  let body: object = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  try {
    const claude = (require("./adapter-claude.ts") as typeof AdapterClaudeModule).claudeDenyBody(reason);
    const copilot = (require("./adapter-copilot.ts") as typeof AdapterCopilotModule).copilotDenyBody(reason);
    body = dialect === "snake" ? claude : dialect === "camel" ? copilot : { ...copilot, ...claude };
  } catch {
    // The inline nested form above stands.
  }
  return { exitCode: EXIT_DENY, stdout: `${JSON.stringify(body)}\n`, stderr: `${reason}\n`, observed };
}

/**
 * Judge hook input text and return what the process should do. Pure: it writes
 * nothing and exits nothing, so tests can drive it; main() performs the I/O.
 */
export function run(inputText: string, options?: RunOptions): RunResult {
  const opts = options || {};
  let payload: unknown;
  try {
    payload = JSON.parse(inputText);
  } catch {
    return denyResult("The hook input is not valid JSON, so the command cannot be checked and is not allowed.", []);
  }
  const dialect = dialectOf(payload);
  try {
    const d = decide(payload, opts);
    if (d.action === "allow") return { exitCode: EXIT_ALLOW, stdout: "", stderr: "", observed: d.observed };
    return denyResult(d.reason, d.observed, dialect);
  } catch (e) {
    return denyResult(`Guard error: ${messageOf(e)}. The command is not allowed until the guard is repaired; tell the user.`, [], dialect);
  }
}

function write(fd: number, text: string): void {
  if (text === "") return;
  try {
    let buf = Buffer.from(text);
    for (let tries = 0; buf.length > 0 && tries < 1000; tries++) {
      try {
        const n = writeSync(fd, buf);
        buf = buf.subarray(n);
      } catch (e) {
        if (!e || (e as NodeJS.ErrnoException).code !== "EAGAIN") return;
      }
    }
  } catch {
    // A closed pipe cannot be reported anywhere; the exit code still carries the verdict.
  }
}

function emergency(e: unknown): never {
  write(2, `Guard error: ${messageOf(e)}. The command is not allowed until the guard is repaired; tell the user.\n`);
  process.exit(EXIT_DENY);
}

function main(): void {
  process.on("uncaughtException", emergency);
  process.on("unhandledRejection", emergency);
  let code = EXIT_DENY;
  try {
    let input = "";
    try {
      input = readFileSync(0, "utf8");
    } catch {
      // Unreadable input is handled as invalid JSON, which denies.
    }
    const r = run(input);
    write(1, r.stdout);
    write(2, r.stderr);
    code = r.exitCode;
    // The observe log is best effort and never touches the verdict: it runs after the answer is
    // written, and every failure inside it is swallowed.
    try {
      (require("./observe.ts") as typeof ObserveModule).writeObservations(r.observed);
    } catch {
      // Nothing to report: a log that cannot be written changes nothing the host sees.
    }
  } catch (e) {
    emergency(e);
  }
  process.exit(code);
}

// Run when started as the hook command, never when imported. A host that did not run main()
// would answer nothing, which every host reads as allow, so an engine that cannot tell it was
// started directly (import.meta.main is not set before Node 24.2) falls back to comparing paths.
const startedDirectly =
  import.meta.main ?? (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url));
if (startedDirectly) main();
