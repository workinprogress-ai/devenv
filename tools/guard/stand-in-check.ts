// stand-in-check.ts — the question a stand-in asks before the real program starts.
//
// stand-in.sh runs this as `node stand-in-check.ts <program> <arguments…>` once it knows that an agent
// typed the command. To refuse, this prints the reason and exits with EXIT_REFUSED. Any other exit
// code runs the real program, so an uncaught error, a missing table or an invalid policy lets the
// command through: this check only adds to the command guard, which has already read the text.

import { realpathSync } from "node:fs";
import { checkCommand } from "./command-check.ts";
import { grantsPath, readGrants } from "./grants.ts";
import { writeObservations } from "./observe.ts";
import { loadPolicy, type Policy, validatePolicy } from "./policy-schema.ts";
import { deriveWorkspaceRoot, gitSubcommand } from "./scope.ts";
import { loadSnapshot } from "./tiers.ts";

/** stand-in.sh reads this code as a refusal. Node itself never exits with it. */
export const EXIT_REFUSED = 77;

/** A harmless command that is always refused, so that a test can see the stand-ins work without running anything real. */
export const CANARY = "devenv-stand-in-canary";

/** Ends every refusal of a stand-in, which otherwise reads like the command guard's, so that the two can be told apart. */
export const STAND_IN_MARK = "(Refused by the command stand-in.)";

const refuses = (policy: Policy, program: string): boolean => policy.standIns.refuse === "all" || policy.standIns.refuse.includes(program);

const hostName = (env: NodeJS.ProcessEnv): string => (env.CLAUDECODE ? "claude" : env.COPILOT_AGENT ? "copilot-chat" : "copilot");

/** What the log calls a refused command: its program and form. Git is prohibited as a whole, with its reads
 *  listed as exceptions, so no form names what was refused; its subcommand does. */
function loggedName(program: string, args: readonly string[], unit: string): string {
  const sub = program === "git" && unit === program ? gitSubcommand(args) : null;
  return sub === null ? unit : `${unit} ${sub}`;
}

/** Why this command may not run, or null when it may. A prohibited command is logged whether or not it is
 *  refused, by its name alone (loggedName), never with its arguments. Throws when the guard's own files cannot be used. */
export function refusal(program: string, args: string[]): string | null {
  const policy = loadPolicy();
  const problems = validatePolicy(policy);
  if (problems.length > 0) throw new Error(`the guard policy is invalid: ${problems[0]}`);
  const tiers = loadSnapshot();
  if (program === CANARY) return `\`${CANARY}\` is always refused to agents: the stand-ins work. ${STAND_IN_MARK}`;

  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  const realpath = (p: string): string => realpathSync(p);
  const verdict = checkCommand(
    { program, args, env, cwd: null },
    {
      policy,
      tiers,
      grants: readGrants(grantsPath(process.env)),
      scope: { workspace: deriveWorkspaceRoot(import.meta.dirname, realpath), startDir: process.cwd(), policy: policy.scope, realpath },
    },
  );
  if (verdict.kind !== "refused") return null;
  const refuse = refuses(policy, program);
  writeObservations([{ kind: "stand-in", program: loggedName(program, args, verdict.unit), host: hostName(process.env), mode: refuse ? "refuse" : "log" }]);
  return refuse ? `${verdict.reason} ${STAND_IN_MARK}` : null;
}

if (import.meta.main) {
  const [program = "", ...args] = process.argv.slice(2);
  const reason = refusal(program, args);
  if (reason !== null) {
    process.stdout.write(`${reason}\n`);
    process.exitCode = EXIT_REFUSED;
  }
}
