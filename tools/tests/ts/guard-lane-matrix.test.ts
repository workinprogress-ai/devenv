// The lane matrix: every host the guard serves, against every behavior the guard promises, in one
// place. Rows are behaviors, columns are lanes, and what the guard does not do is a named cell with
// a test that pins it, so a gap is visible and a change to it is deliberate.
//
// Lanes (payload shapes from the measured table in docs/Command-Guard.md and, for the Copilot CLI,
// from GitHub's hooks documentation; the CLI's shape is synthetic until a real capture replaces it):
//   claude          Claude Code CLI: snake_case, tool `Bash`, nested deny
//   claude-sub      the same, as a subagent's call (agent_id, agent_type)
//   copilot-local   the VS Code Local harness: snake_case, tool `run_in_terminal`
//   copilot-shared  the VS Code shared runtime: camelCase, tool `bash`, toolArgs an object
//   copilot-cli     the standalone Copilot CLI: camelCase `preToolUse`, toolArgs a JSON string, flat deny
//   copilot-cli-sub the CLI's subagent call (agentId, agentType, parentAgentId)
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const REPO = join(import.meta.dirname, "..", "..", "..");
const ENGINE = join(REPO, "tools", "guard", "engine.ts");
const engine = require(ENGINE) as { run: (input: string) => { exitCode: number; stdout: string; stderr: string } };

type Lane = "claude" | "claude-sub" | "copilot-local" | "copilot-shared" | "copilot-cli" | "copilot-cli-sub";
type Form = "nested" | "flat";

interface LaneSpec {
  /** The payload this host sends for a terminal command. */
  payload: (command: string, tool?: string) => object;
  /** The form of the deny this host reads. */
  form: Form;
}

// A git command is judged by where it lands, so every payload runs from inside the workspace.
const cwd = REPO;

const LANES: Record<Lane, LaneSpec> = {
  claude: {
    payload: (command, tool = "Bash") => ({ session_id: "s", hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command }, cwd }),
    form: "nested",
  },
  "claude-sub": {
    payload: (command, tool = "Bash") => ({ session_id: "s", hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command }, cwd, agent_id: "a1", agent_type: "general-purpose" }),
    form: "nested",
  },
  "copilot-local": {
    payload: (command, tool = "run_in_terminal") => ({ session_id: "s", tool_name: tool, tool_input: { command }, cwd }),
    form: "nested",
  },
  "copilot-shared": {
    payload: (command, tool = "bash") => ({ sessionId: "s", toolName: tool, toolArgs: { command }, cwd }),
    form: "flat",
  },
  "copilot-cli": {
    payload: (command, tool = "bash") => ({ sessionId: "s", timestamp: 1, cwd, toolName: tool, toolArgs: JSON.stringify({ command }) }),
    form: "flat",
  },
  "copilot-cli-sub": {
    payload: (command, tool = "bash") => ({ sessionId: "s", timestamp: 1, cwd, toolName: tool, toolArgs: JSON.stringify({ command }), agentId: "a1", agentType: "explore", parentAgentId: "a0" }),
    form: "flat",
  },
};
const LANE_NAMES = Object.keys(LANES) as Lane[];

const judge = (lane: Lane, command: string, tool?: string) => engine.run(JSON.stringify(LANES[lane].payload(command, tool)));
/** The reason a deny carries, read from the form the lane reads. */
function reasonOf(lane: Lane, stdout: string): string {
  const body = JSON.parse(stdout) as { hookSpecificOutput?: { permissionDecisionReason: string }; permissionDecisionReason?: string };
  return (LANES[lane].form === "nested" ? body.hookSpecificOutput?.permissionDecisionReason : body.permissionDecisionReason) as string;
}

/** `bash -c "bash -c ... echo hi"`, `n` levels deep: past the engine's depth limit it cannot be judged. */
const nest = (n: number): string => (n === 0 ? "echo hi" : `bash -c ${JSON.stringify(nest(n - 1))}`);

const DENIED = ["git push origin main", "git commit -m x", "gh pr merge 5", "git status && git push", "echo hi; git push", "bash -c 'git push'"];
const ALLOWED = ["ls -la", "git status", "git log --oneline -3", "cat README.md", "echo hello"];

describe("lane matrix: dialect parity — the same call is judged the same way on every lane", () => {
  for (const command of DENIED) {
    it(`denies '${command}' on every lane with the same reason`, () => {
      const reasons = LANE_NAMES.map((lane) => {
        const r = judge(lane, command);
        expect(r.exitCode, `${lane}: ${command}`).toBe(2);
        expect(r.stderr.trimEnd(), `${lane} stderr`).toBe(reasonOf(lane, r.stdout));
        return reasonOf(lane, r.stdout);
      });
      expect(new Set(reasons).size, reasons.join(" | ")).toBe(1);
    });
  }

  for (const command of ALLOWED) {
    it(`allows '${command}' on every lane, silently`, () => {
      for (const lane of LANE_NAMES) {
        const r = judge(lane, command);
        expect({ lane, ...r, observed: undefined }, `${lane}: ${command}`).toEqual({ lane, exitCode: 0, stdout: "", stderr: "", observed: undefined });
      }
    });
  }
});

describe("lane matrix: the deny is written in the form each host reads", () => {
  it("nested for Claude and the Local harness, flat for the shared runtime and the Copilot CLI, one JSON line, reason on stderr", () => {
    for (const lane of LANE_NAMES) {
      const r = judge(lane, "git push");
      const body = JSON.parse(r.stdout) as Record<string, unknown>;
      expect(r.stdout.trimEnd().split("\n").length, lane).toBe(1);
      if (LANES[lane].form === "nested") {
        expect(Object.keys(body), lane).toEqual(["hookSpecificOutput"]);
      } else {
        expect(Object.keys(body).sort(), lane).toEqual(["permissionDecision", "permissionDecisionReason"]);
        expect(body["permissionDecision"], lane).toBe("deny");
      }
      expect(r.stderr.trim(), lane).not.toBe("");
    }
  });
});

describe("lane matrix: a subagent's calls are judged exactly like the parent's", () => {
  it("claude vs claude-sub and copilot-cli vs copilot-cli-sub agree on every command", () => {
    for (const command of [...DENIED, ...ALLOWED]) {
      for (const [parent, sub] of [["claude", "claude-sub"], ["copilot-cli", "copilot-cli-sub"]] as const) {
        const a = judge(parent, command);
        const b = judge(sub, command);
        expect([b.exitCode, b.stdout, b.stderr], `${sub}: ${command}`).toEqual([a.exitCode, a.stdout, a.stderr]);
      }
    }
  });
});

describe("lane matrix: the fail-open canary — no input on any lane ever ends the hook with exit 1", () => {
  // Claude Code and the VS Code shared runtime treat exit 1 as "the hook failed, run the command"
  // (fail open); the Copilot CLI treats it as a deny. One engine serves them all, so exit 1 must be
  // unreachable: every failure is exit 2, and only a verdict of "allow" is exit 0.
  const run = (input: string, env: NodeJS.ProcessEnv = process.env): { status: number | null; stdout: string; stderr: string } => {
    const r = spawnSync(process.execPath, [ENGINE], { input, encoding: "utf8", env, timeout: 60_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };

  const malformed = (lane: Lane): Array<[string, string]> => {
    const p = LANES[lane].payload("git push") as Record<string, unknown>;
    const camel = "toolName" in p;
    const argsKey = camel ? "toolArgs" : "tool_input";
    return [
      ["empty input", ""],
      ["not JSON", "this is not json"],
      ["truncated JSON", JSON.stringify(p).slice(0, 20)],
      ["JSON null", "null"],
      ["JSON array", "[]"],
      ["no command", JSON.stringify({ ...p, [argsKey]: camel ? "{}" : {} })],
      ["a command that is not a string", JSON.stringify({ ...p, [argsKey]: camel ? JSON.stringify({ command: 5 }) : { command: 5 } })],
      ["arguments that are not JSON", JSON.stringify({ ...p, [argsKey]: "{ nope" })],
      ["a prohibited command beside text that does not parse", JSON.stringify(LANES[lane].payload("git push; echo 'unterminated"))],
      ["a prohibited command beside one nested past the depth limit", JSON.stringify(LANES[lane].payload(`git push; ${nest(12)}`))],
    ];
  };

  for (const lane of LANE_NAMES) {
    it(`${lane}: every malformed input is a deny with exit 2, never exit 1`, () => {
      for (const [label, input] of malformed(lane)) {
        const r = run(input);
        expect(r.status, `${lane}: ${label}`).toBe(2);
        expect(r.stderr.trim(), `${lane}: ${label}`).not.toBe("");
      }
    });

    it(`${lane}: a missing tier snapshot denies every terminal command with exit 2, never exit 1`, () => {
      const env = { ...process.env, DEVENV_TIER_SNAPSHOT: join(REPO, "no-such-dir", "tiers.json") };
      for (const command of ["ls", "git push"]) {
        const r = run(JSON.stringify(LANES[lane].payload(command)), env);
        expect(r.status, `${lane}: ${command}`).toBe(2);
        expect(r.stderr, `${lane}: ${command}`).toContain("snapshot");
      }
    });
  }

  // The two tests below split the canary by what each can prove. The decision code (`engine.run`) is the same
  // for every lane and is where a wrong exit code would be computed, so the whole lane x shape x command
  // matrix runs against it in-process, cheaply. The process shell around it (the uncaught-exception
  // handler, stdin framing, the final exit) is lane-independent, so a few real spawns cover it; the
  // per-lane tests above already spawn every malformed shape on every lane.
  it("the only exit codes the decision code ever produces, over every lane and every shape above, are 0 and 2", () => {
    const seen = new Set<number | string>();
    const exitOf = (input: string): number | string => {
      try {
        return engine.run(input).exitCode;
      } catch (e) {
        return `threw: ${String(e)}`;
      }
    };
    for (const lane of LANE_NAMES) {
      for (const [, input] of malformed(lane)) seen.add(exitOf(input));
      for (const command of [...ALLOWED, ...DENIED]) seen.add(exitOf(JSON.stringify(LANES[lane].payload(command))));
    }
    expect([...seen].sort()).toEqual([0, 2]);
  });

  it("the process itself ends with 0 or 2 whatever arrives on stdin: allow, deny, empty, binary, oversized", () => {
    const inputs: Array<[string, string]> = [
      ["an allowed command", JSON.stringify(LANES["claude"].payload("ls"))],
      ["a denied command", JSON.stringify(LANES["claude"].payload("git push"))],
      ["empty input", ""],
      ["binary bytes", "\u0000\uffff\ufffe\u0001".repeat(64)],
      ["an oversized payload", JSON.stringify(LANES["claude"].payload(`echo ${"a".repeat(2_000_000)}`))],
    ];
    const seen = inputs.map(([label, input]) => [label, run(input).status]);
    expect(seen.map(([, status]) => status).every((status) => status === 0 || status === 2), JSON.stringify(seen)).toBe(true);
    expect(new Set(seen.map(([, status]) => status))).toEqual(new Set([0, 2]));
  });
});

describe("lane matrix: the event name cannot be used to skip the guard", () => {
  it("a snake_case lane names a known post-call event and is let through; any other name is judged", () => {
    for (const lane of ["claude", "claude-sub", "copilot-local"] as const) {
      const base = LANES[lane].payload("git push") as Record<string, unknown>;
      for (const event of ["PostToolUse", "post_tool_use"]) {
        expect(engine.run(JSON.stringify({ ...base, hook_event_name: event })).exitCode, `${lane}: ${event}`).toBe(0);
      }
      for (const event of ["PreToolUse", "Unknown", "", 5]) {
        expect(engine.run(JSON.stringify({ ...base, hook_event_name: event })).exitCode, `${lane}: ${String(event)}`).toBe(2);
      }
    }
  });

  it("a camelCase lane carries no event name, so a stray hook_event_name beside toolName changes nothing", () => {
    for (const lane of ["copilot-shared", "copilot-cli", "copilot-cli-sub"] as const) {
      const base = LANES[lane].payload("git push") as Record<string, unknown>;
      expect(engine.run(JSON.stringify({ ...base, hook_event_name: "PostToolUse" })).exitCode, lane).toBe(2);
    }
  });
});

describe("lane matrix: explicit unsupported cells — what the guard does not judge, pinned", () => {
  // Each cell is a deliberate gap named in docs/Command-Guard.md. The guard judges terminal tools
  // only; these calls are allowed without inspection. If one starts being judged, this test must be
  // updated on purpose (and the table in the docs with it).
  const UNSUPPORTED: Array<{ cell: string; lane: Lane; tool: string; command: string }> = [
    { cell: "a Claude file tool (Edit, Write) is not a terminal", lane: "claude", tool: "Edit", command: "git push" },
    { cell: "a Claude web tool is not a terminal", lane: "claude", tool: "WebFetch", command: "git push" },
    { cell: "the Copilot CLI's file edit tool is not a terminal", lane: "copilot-cli", tool: "edit", command: "git push" },
    { cell: "the Copilot CLI's file view tool is not a terminal", lane: "copilot-cli", tool: "view", command: "git push" },
    { cell: "an MCP tool, whatever its name, is not a terminal", lane: "copilot-cli", tool: "github-mcp-server-create_issue", command: "git push" },
    { cell: "the Windows shell tool name (powershell) is not judged; the guard serves Unix terminals", lane: "copilot-cli", tool: "powershell", command: "git push" },
    { cell: "a VS Code editor tool is not a terminal", lane: "copilot-local", tool: "replace_string_in_file", command: "git push" },
  ];

  for (const u of UNSUPPORTED) {
    it(`allows unjudged: ${u.cell}`, () => {
      const r = judge(u.lane, u.command, u.tool);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe("");
    });
  }

  it("the same command in each lane's own terminal tool is judged (the cells above are about the tool, not the command)", () => {
    for (const lane of LANE_NAMES) expect(judge(lane, "git push").exitCode, lane).toBe(2);
  });
});
