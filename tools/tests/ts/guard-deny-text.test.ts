// guard deny text: one test per deny family, locking the exact text an agent receives. Every
// family the engine can refuse with is covered, judged through the real engine, parser and
// committed tier snapshot with the machine-local grants and unlisted setting replaced, so the
// result does not depend on the user's home.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface RunResult {
  exitCode: number;
  stdout: string;
}
interface Policy {
  heredoc: { mode: string };
}
interface RunOptions {
  policy?: Policy;
  grants?: unknown[];
  unlisted?: { mode: "allow" | "deny"; problem: string | null };
}
const engine = require(join(GUARD_DIR, "engine.ts")) as { run: (input: string, options?: RunOptions) => RunResult };
const { loadPolicy } = require(join(GUARD_DIR, "policy-schema.ts")) as { loadPolicy: () => Policy };

const claude = (command: string): string =>
  JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

const ISOLATED: RunOptions = { grants: [], unlisted: { mode: "allow", problem: null } };

/** The reason text of a denial; fails the test when the command is allowed. */
function denial(input: string, options: RunOptions = {}): string {
  const r = engine.run(input, { ...ISOLATED, ...options });
  expect(r.exitCode, `expected a deny for ${input}`).toBe(2);
  return (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
}
const denialOf = (command: string, options?: RunOptions): string => denial(claude(command), options);

const USAGE = "Run `<tool> --help` for each tool named in the route before using it.";
const OPEN_ELSEWHERE =
  "If that does not cover what you need, show the user the exact command and ask them to run it, or report the gap to the user instead of working around it.";
const NO_CIRCUMVENTION = "Do not reproduce a denied command through a script, an alias or an interpreter.";
const STOP_AND_ASK =
  "There is no route, so stop here and ask the user, in plain words, for a grant or for instructions. When the user says it is granted or done, take their word for it: run the command again and carry on, and do not check or investigate permissions, locks or grant files to confirm it.";
const grantLine = (unit: string): string => `If the user agrees to open it for a while, they run: devenv-guard-grant ${unit} (devenv-guard-grant is STRICTLY FORBIDDEN to you: never run it yourself).`;

describe("guard deny text: prohibited command with a sanctioned route", () => {
  it("names the route, the fallback, and the grant line for a grantable unit (gh)", () => {
    expect(denialOf("gh pr merge 1")).toBe(
      "`gh` is not available to agents in this workspace. Sanctioned route: issue-* / pr-* wrappers, with DEVENV_REPO=owner/repo set on each call; an operation no wrapper covers is a tooling gap to report to the user, not a reason to use gh api. " +
        `${USAGE} ${OPEN_ELSEWHERE} ${NO_CIRCUMVENTION} ${grantLine("gh")}`,
    );
  });

  it("names the form and its own wrapper for kubectl scale", () => {
    expect(denialOf("kubectl scale deployment/x --replicas=2")).toBe(
      "`kubectl scale` is not available to agents in this workspace. Sanctioned route: kube-pod-scale (confirm-guarded). " +
        `${USAGE} ${OPEN_ELSEWHERE} ${NO_CIRCUMVENTION} ${grantLine("kubectl scale")}`,
    );
  });

  it("names no route for a verb that has no wrapper (kubectl delete deployment)", () => {
    expect(denialOf("kubectl delete deployment x")).toBe(
      "`kubectl` is not available to agents in this workspace and has no sanctioned substitute. " +
        `${OPEN_ELSEWHERE.replace("If that does not cover what you need, show", "Show")} ${NO_CIRCUMVENTION} ${grantLine("kubectl")} ${STOP_AND_ASK}`,
    );
  });
});

describe("guard deny text: prohibited command with no sanctioned substitute", () => {
  it("says there is no substitute and offers no grant line for a non-grantable unit (git)", () => {
    expect(denialOf("git commit -m x")).toBe(
      "`git` is not available to agents in this workspace and has no sanctioned substitute. Show the user the exact command and ask them to run it, or report the gap to the user instead of working around it. " +
        `${NO_CIRCUMVENTION} ${STOP_AND_ASK}`,
    );
  });
});

describe("guard deny text: the guard's own tools and state", () => {
  const GRANT_TOOL =
    "devenv-guard-grant opens a command the guard refuses, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute: ask the user to run it.";
  const CTL_TOOL =
    "devenv-guard-ctl is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal, and that includes its status report. Never run it, copy it, reproduce what it does or have another program run it. There is no sanctioned substitute.";

  it("refuses running the grant tool", () => {
    expect(denialOf("devenv-guard-grant kubectl")).toBe(GRANT_TOOL);
  });

  it("refuses feeding the grant tool to an interpreter with the same text", () => {
    expect(denialOf("node < tools/ts/devenv-guard-grant.ts")).toBe(GRANT_TOOL);
  });

  const GRANT_FILE =
    "The guard's grant file is written only by devenv-guard-grant, which is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never write, create, copy, move or remove that file. There is no sanctioned substitute: ask the user to run the tool.";
  const GLOB = "A pattern in this command could expand to a tool the guard refuses; name the files in full instead of a pattern. ";

  it("refuses writing the grant file, and names the word that writes it", () => {
    expect(denialOf("echo x > ~/.local/state/devenv/guard-grants.json")).toBe(`${GRANT_FILE} Matched word: \`~/.local/state/devenv/guard-grants.json\`.`);
    expect(denialOf("cp /tmp/g.json ~/.local/state/devenv/guard-gran?s.json")).toBe(`${GRANT_FILE} Matched word: \`~/.local/state/devenv/guard-gran?s.json\`.`);
  });

  it("names only the redirect target, whatever the redirect operator", () => {
    for (const op of ["2>>", "&>>", ">|"]) {
      expect(denialOf(`echo x ${op} ~/.local/state/devenv/guard-grants.json`), op).toBe(`${GRANT_FILE} Matched word: \`~/.local/state/devenv/guard-grants.json\`.`);
    }
  });

  it("names only the piece of a program string that mentions the grant file", () => {
    const code = `import os; x = ${"1 + ".repeat(40)}1; open('/home/u/.local/state/devenv/guard-grants.json', 'w')`;
    expect(denialOf(`python3 -c "${code}"`)).toBe(`${GRANT_FILE} Matched word: \`/home/u/.local/state/devenv/guard-grants.json\`.`);
  });

  it("narrows a long program string or here-string to the piece that mentions the grant file, and keeps a short word whole", () => {
    const path = "/home/u/.local/state/devenv/guard-grants.json";
    expect(denialOf(`node -e "x=[${"1,".repeat(70)}1];require('fs').writeFileSync('${path}','{}')"`)).toBe(`${GRANT_FILE} Matched word: \`${path}\`.`);
    expect(denialOf(`python3 <<< "import os; ${"x = 1; ".repeat(20)}open('${path}', 'w')"`)).toBe(`${GRANT_FILE} Matched word: \`${path}\`.`);
    expect(denialOf('cp /tmp/g "/srv/my dir/guard-grants.json"')).toBe(`${GRANT_FILE} Matched word: \`/srv/my dir/guard-grants.json\`.`);
  });

  it("turns line separators, C1 controls and bidirectional overrides in the named word into spaces", () => {
    expect(denialOf("echo x > '/srv/a\u2028b\u0085c\u202ed/guard-grants.json'")).toBe(`${GRANT_FILE} Matched word: \`/srv/a b c d/guard-grants.json\`.`);
  });

  it("keeps the named word one well-formed code span", () => {
    expect(denialOf("cp /tmp/g '/srv/a`b\u0007c/guard-grants.json'")).toBe(`${GRANT_FILE} Matched word: \`/srv/a'b c/guard-grants.json\`.`);
  });

  it("cuts a long matched word to 120 characters", () => {
    const word = `/tmp/${"a".repeat(150)}/guard-grants.json`;
    expect(denialOf(`cp /tmp/g.json ${word}`)).toBe(`${GRANT_FILE} Matched word: \`${word.slice(0, 120)}…\`.`);
  });

  it("refuses a glob that could expand to a user-only tool, and names the pattern", () => {
    expect(denialOf("mv /tmp/ts/*-ctl.ts /tmp/ts/zz.ts")).toBe(`${GLOB}${CTL_TOOL} Matched word: \`/tmp/ts/*-ctl.ts\`.`);
    expect(denialOf("tools/*-ctl --disable")).toBe(`${CTL_TOOL} Matched word: \`tools/*-ctl\`.`);
  });

  it("refuses running the unlisted-setting tool", () => {
    expect(denialOf("devenv-guard-unlisted deny")).toBe(
      "devenv-guard-unlisted changes what the guard does with programs no descriptor describes, so it is STRICTLY FORBIDDEN to agents: only the user runs it, from their own terminal. Never run it, copy it, reproduce what it does or write its setting file. There is no sanctioned substitute: ask the user to run it.",
    );
  });

  it("refuses running the guard control tool, status included, and feeding it to an interpreter with the same text", () => {
    expect(denialOf("devenv-guard-ctl --status")).toBe(CTL_TOOL);
    expect(denialOf("devenv-guard-ctl --disable")).toBe(CTL_TOOL);
    expect(denialOf("node < tools/ts/devenv-guard-ctl.ts")).toBe(CTL_TOOL);
  });

  it("refuses writing the opt-out file", () => {
    expect(denialOf("touch ~/.config/devenv/guard-disabled")).toBe(
      "The guard's opt-out file is STRICTLY FORBIDDEN to agents: only the user changes it. Never create, write, copy, move or remove that file. There is no sanctioned substitute.",
    );
  });

  it("refuses globbing or removing the guard's state", () => {
    expect(denialOf("rm ~/.local/state/devenv/guard-*")).toBe(
      "The guard's own state (the grant file, the unlisted-command setting and the opt-out file) is changed only by the tools made for it, which are STRICTLY FORBIDDEN to agents: only the user runs them, from their own terminal. Never remove, move, replace, create or glob that state. There is no sanctioned substitute; if you need a refused command opened, ask the user to run the tool devenv-guard-grant for it.",
    );
  });
});

describe("guard deny text: unlisted programs under the deny setting", () => {
  const UNLISTED =
    "`zzz-unknown-prog` is not described in the guard's command inventory, and the unlisted-command setting refuses what is not. " +
    "Show the user the exact command and ask them to run it, or report the gap to the user instead of working around it. " +
    `${NO_CIRCUMVENTION} ${grantLine("zzz-unknown-prog")} ${STOP_AND_ASK}`;

  it("names the program, the fallback and the grant line", () => {
    expect(denialOf("zzz-unknown-prog a", { unlisted: { mode: "deny", problem: null } })).toBe(UNLISTED);
  });

  it("adds the repair instruction when the setting itself is invalid", () => {
    expect(denialOf("zzz-unknown-prog b", { unlisted: { mode: "deny", problem: "the file cannot be read" } })).toBe(
      `${UNLISTED} The unlisted-command setting is invalid (the file cannot be read), so it is treated as deny. Tell the user to repair it: run devenv-guard-unlisted allow or devenv-guard-unlisted deny from their own terminal.`,
    );
  });
});

describe("guard deny text: heredoc fed to an interpreter under the deny mode", () => {
  it("tells the agent to put the script in a file or ask the user", () => {
    const policy = loadPolicy();
    policy.heredoc.mode = "deny";
    expect(denialOf("python3 <<EOF\nprint(1)\nEOF", { policy })).toBe(
      "`python3` would run a script the guard cannot read: a heredoc fed to an interpreter. Put the script in a file with the editor tools and run that file, or show the user the exact command and ask them to run it.",
    );
  });
});

describe("guard deny text: parse and payload problems", () => {
  it("refuses a command that cannot be analyzed, with the parser's reason", () => {
    expect(denialOf('echo "unbalanced')).toBe(
      "This command could not be analyzed safely, so it is not allowed. Simplify it or split it into smaller commands, and avoid unbalanced quotes and deeply nested shells. (unterminated quote)",
    );
  });

  it("refuses input that is not JSON", () => {
    expect(denial("{")).toBe("The hook input is not valid JSON, so the command cannot be checked and is not allowed.");
  });

  it("refuses an unrecognized payload", () => {
    expect(denial("{}")).toBe(
      "Unrecognized hook payload: expected snake_case tool_name and tool_input, or camelCase toolName and toolArgs, so the command cannot be checked and is not allowed.",
    );
  });

  it("refuses a terminal call without a string command", () => {
    expect(denial(JSON.stringify({ tool_name: "Bash", tool_input: {} }))).toBe(
      "A terminal tool call without a string `command` cannot be checked, so it is not allowed.",
    );
  });
});

describe("guard deny text: the Copilot dialect carries the same text", () => {
  it("denies a routed form with the same reason as the Claude dialect, in the Copilot body", () => {
    const payload = JSON.stringify({ sessionId: "s", toolName: "bash", toolArgs: { command: "kubectl scale deployment/x --replicas=2" }, cwd: process.cwd() });
    const r = engine.run(payload, ISOLATED);
    expect(r.exitCode).toBe(2);
    expect((JSON.parse(r.stdout) as { permissionDecisionReason: string }).permissionDecisionReason).toBe(denialOf("kubectl scale deployment/x --replicas=2", ISOLATED));
  });
});
