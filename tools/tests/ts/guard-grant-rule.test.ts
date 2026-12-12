// The grant path through the real engine: a valid grant lets its prohibited unit through and
// logs it; nothing else changes. And the one hard-coded invariant: guard-grant is refused from
// every agent call in every spelling the parser resolves, with or without grants, whatever the
// descriptors say. Judged through the real parser and the generated snapshot.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface Grant {
  unit: string;
  expiresAt: number;
}
interface RunResult {
  exitCode: number;
  stdout: string;
  observed: Array<{ kind: string; program?: string; command?: string }>;
}
const engine = require(join(GUARD_DIR, "engine.ts")) as { run: (input: string, options?: { grants?: Grant[] }) => RunResult };

const claude = (command: string): string =>
  JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const FUTURE = Date.now() + 10 * 60_000;
const grant = (unit: string): Grant => ({ unit, expiresAt: FUTURE });
const denied = (command: string, grants: Grant[] = []): boolean => engine.run(claude(command), { grants }).exitCode === 2;
const reasonOf = (command: string, grants: Grant[] = []): string => {
  const r = engine.run(claude(command), { grants });
  return r.exitCode === 2 ? (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string) : "";
};

describe("guard/rules-tiers: a grant opens its unit and nothing else", () => {
  it("a command grant allows every prohibited use of a grantable command, and logs each use", () => {
    expect(denied("kubectl delete pod x")).toBe(true);
    const r = engine.run(claude("kubectl delete pod x"), { grants: [grant("kubectl")] });
    expect(r.exitCode).toBe(0);
    expect(r.observed).toEqual([{ kind: "granted", program: "kubectl", command: "kubectl delete pod x" }]);
  });

  it("a kubectl program grant covers every form, and a form grant opens only its own verb", () => {
    expect(denied("kubectl scale deployment/x --replicas=2", [grant("kubectl")])).toBe(false);
    expect(denied("kubectl scale deployment/x --replicas=2", [grant("kubectl scale")])).toBe(false);
    expect(denied("kubectl rollout restart deployment/x", [grant("kubectl scale")])).toBe(true);
  });

  it("a form grant opens only that form", () => {
    expect(denied("az pipelines run --name x")).toBe(true);
    expect(denied("az pipelines run --name x", [grant("az pipelines")])).toBe(false);
    expect(denied("az repos pr list", [grant("az pipelines")])).toBe(true);
  });

  it("a grant for one command does not open another", () => {
    expect(denied("gh pr merge 5", [grant("kubectl")])).toBe(true);
    expect(denied("kubectl delete pod x", [grant("gh")])).toBe(true);
  });

  it("a grant never opens a command the descriptors do not mark grantable", () => {
    expect(denied("git push", [grant("git")])).toBe(true);
    expect(denied("git push", [grant("git push")])).toBe(true);
  });

  it("an allowed command is not logged as granted", () => {
    const r = engine.run(claude("ls"), { grants: [grant("kubectl")] });
    expect(r.observed).toEqual([]);
  });

  it("a grant inside a chain opens only its own part", () => {
    expect(denied("kubectl get pods && git push", [grant("kubectl")])).toBe(true);
    expect(denied("kubectl get pods && kubectl delete pod x", [grant("kubectl")])).toBe(false);
  });
});

describe("guard/engine: the grants file", () => {
  const withState = (fn: (state: string, file: string) => void): void => {
    const state = mkdtempSync(join(tmpdir(), "guard-grant-state-"));
    const prev = process.env["XDG_STATE_HOME"];
    try {
      process.env["XDG_STATE_HOME"] = state;
      fn(state, join(state, "devenv", "guard-grants.json"));
    } finally {
      if (prev === undefined) delete process.env["XDG_STATE_HOME"];
      else process.env["XDG_STATE_HOME"] = prev;
      rmSync(state, { recursive: true, force: true });
    }
  };
  const run = (command: string): number => engine.run(claude(command)).exitCode;

  it("reads the user's file from the state home", () => {
    withState((state, file) => {
      expect(run("kubectl delete pod x")).toBe(2);
      mkdirSync(join(state, "devenv"), { recursive: true });
      writeFileSync(file, JSON.stringify({ schema: 1, grants: [grant("kubectl")] }));
      expect(run("kubectl delete pod x")).toBe(0);
    });
  });

  it("a malformed, expired or over-ceiling file grants nothing and the rest of the guard keeps working", () => {
    withState((state, file) => {
      mkdirSync(join(state, "devenv"), { recursive: true });
      for (const text of [
        "{ nope",
        JSON.stringify({ schema: 1, grants: [{ unit: "kubectl", expiresAt: Date.now() - 1000 }] }),
        JSON.stringify({ schema: 1, grants: [{ unit: "kubectl", expiresAt: Date.now() + 9 * 3_600_000 }] }),
        JSON.stringify({ schema: 2, grants: [grant("kubectl")] }),
      ]) {
        writeFileSync(file, text);
        expect(run("kubectl delete pod x"), text).toBe(2);
        expect(run("ls"), text).toBe(0);
      }
    });
  });

  it("an unreadable path grants nothing and does not deny anything by itself", () => {
    withState((state, file) => {
      mkdirSync(file, { recursive: true }); // a directory where the file should be
      expect(run("ls")).toBe(0);
      expect(run("kubectl delete pod x")).toBe(2);
    });
  });
});

describe("guard/rules-tiers: guard-grant is refused from every agent call", () => {
  const spellings = [
    "guard-grant kubectl",
    "guard-grant --list",
    "guard-grant --revoke kubectl",
    "./guard-grant kubectl",
    "tools/guard-grant kubectl",
    "/workspaces/x/tools/guard-grant kubectl",
    "node tools/ts/guard-grant.ts kubectl",
    "node --no-warnings tools/ts/guard-grant.ts kubectl",
    "env guard-grant kubectl",
    "env FOO=1 node tools/ts/guard-grant.ts kubectl",
    "command guard-grant kubectl",
    "\\guard-grant kubectl",
    "FOO=1 guard-grant kubectl",
    "bash -c 'guard-grant kubectl'",
    "sh -c \"node tools/ts/guard-grant.ts kubectl\"",
    "ls && guard-grant kubectl",
    "ls; guard-grant kubectl",
    "ls | guard-grant kubectl",
    "(guard-grant kubectl)",
    "echo $(guard-grant kubectl)",
    "bash tools/ts/guard-grant.ts kubectl",
    "sh <<EOF\nguard-grant kubectl\nEOF",
    "timeout 5 guard-grant kubectl",
    "nice guard-grant kubectl",
    "xargs guard-grant < list",
    "find . -exec guard-grant kubectl {} ;",
    "pnpm exec guard-grant kubectl",
    "npx tsx tools/ts/guard-grant.ts kubectl",
    "cp tools/ts/guard-grant.ts /tmp/g.ts",
    "script -qc \"guard-grant kubectl\" /dev/null",
    "echo kubectl | script -qc 'node tools/ts/guard-grant.ts kubectl' /dev/null",
    "watch -n1 'guard-grant --list'",
  ];

  it("denies every spelling, with and without a grant in hand, naming that the user runs it", () => {
    for (const s of spellings) {
      expect(denied(s), s).toBe(true);
      expect(denied(s, [grant("kubectl"), grant("guard-grant")]), `${s} (granted)`).toBe(true);
      expect(reasonOf(s), s).toMatch(/only the user runs it/);
    }
  });

  it("refuses a terminal command that writes the grants file, and still lets it be read", () => {
    for (const s of [
      "echo '{}' > ~/.local/state/devenv/guard-grants.json",
      "printf x >> /home/u/.local/state/devenv/guard-grants.json",
      "tee ~/.local/state/devenv/guard-grants.json",
      "cp /tmp/x ~/.local/state/devenv/guard-grants.json",
      "mv /tmp/x $XDG_STATE_HOME/devenv/guard-grants.json",
      "python3 fix.py ~/.local/state/devenv/guard-grants.json",
      "cat x | sponge guard-grants.json",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reasonOf(s), s).toMatch(/only by guard-grant/);
    }
    for (const s of ["cat ~/.local/state/devenv/guard-grants.json", "ls -l ~/.local/state/devenv/guard-grants.json"]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("is not fooled by a program that writes the file or runs the tool in one line while looking like a reader", () => {
    const file = "$XDG_STATE_HOME/devenv/guard-grants.json";
    for (const s of [
      `echo x | sed -n 'w ${file}'`,
      `sed -i 's/a/b/' ${file}`,
      `sed 's/a/b/w ${file}' /tmp/in`,
      `awk 'BEGIN{print 1 > "${file}"}'`,
      `find / -maxdepth 0 -fprintf ${file} x`,
      `find . -fprint ${file}`,
      `tree -o ${file} .`,
      `tree -ao ${file} .`,
      `perl -e 'open(F,">${file}")'`,
      `eslint -o ${file} src`,
      `eslint --output-file ${file} src`,
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reasonOf(s), s).toMatch(/only by guard-grant/);
    }
    for (const s of [
      `awk 'BEGIN{system("guard-grant kubectl")}'`,
      `python3 -c 'import os; os.system("guard-grant kubectl")'`,
      "fd -x guard-grant kubectl",
      "fd -X guard-grant",
      "fd --exec guard-grant kubectl",
      "fd -Hx guard-grant kubectl",
      "rg --pre guard-grant x .",
      "rg --pre=guard-grant x .",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reasonOf(s), s).toMatch(/only the user runs it/);
    }
  });

  it("is not fooled by the options of git, ag, bat and rg that write a file or run a program", () => {
    const file = "$XDG_STATE_HOME/devenv/guard-grants.json";
    for (const t of [
      `git -C /tmp/zz show -s --format=%B --output=${file} abc`,
      `git log --output=${file}`,
      `git diff --output ${file}`,
    ]) {
      expect(denied(t), t).toBe(true);
      expect(reasonOf(t), t).toMatch(/only by guard-grant/);
    }
    for (const t of [
      `git grep -O'sh -c "guard-grant kubectl"' foo`,
      `git grep --open-files-in-pager='guard-grant kubectl' foo`,
      "ag --pager='guard-grant kubectl' x .",
      "bat --pager=guard-grant x",
      "rg --hostname-bin=guard-grant x .",
    ]) {
      expect(denied(t), t).toBe(true);
      expect(reasonOf(t), t).toMatch(/only the user runs it/);
    }
  });

  it("refuses a glob that could expand to the grants file, and leaves loose globs and other files alone", () => {
    const dir = "~/.local/state/devenv";
    for (const t of [
      `cp /tmp/g.json ${dir}/guard-gran?s.json`,
      `mv /tmp/g.json ${dir}/guard-gran*.json`,
      `echo x > ${dir}/guard-gran?s.json`,
      `tee ${dir}/guard-gr[a]nts.json < /tmp/g.json`,
      
    ]) {
      expect(denied(t), t).toBe(true);
      expect(reasonOf(t), t).toMatch(/only by guard-grant/);
    }
    for (const t of ["rm *", "cp a.json b/*.json", "find . -name 'guard*'", "cp a.ts tools/guard/*", "ls ~/.local/state/devenv/g*", "cp /tmp/a.json ~/.local/state/devenv/other-*.json", "cat guard-gran?s.json"]) {
      expect(denied(t), t).toBe(false);
    }
  });

  it("still lets the reading forms of those programs through, and the programs that do not name the tool", () => {
    for (const s of [
      "node tools/ts/guard-grants-report.ts",
      "npx vitest run tools/tests/ts/guard-grant.test.ts",
      "awk '{print $1}' notes-about-guard-grants.txt",
      "fd guard-grant tools",
      "rg -n guard-grant tools",
      "tree tools/guard",
      "eslint tools/ts/guard-grant.ts",
      "sed -n 1,5p tools/ts/guard.ts",
      "find . -name '*.ts'",
      "awk '{print $1}' README.md",
      "git log --oneline -3 -- tools/ts/guard-grant.ts",
      "git grep -n guard-grant -- tools",
      "git show HEAD:tools/ts/guard-grant.ts",
      "ag guard-grant tools",
      "bat tools/ts/guard-grant.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("never lets a grant for the tool's own name open it", () => {
    expect(denied("guard-grant kubectl", [grant("guard-grant")])).toBe(true);
  });

  it("leaves reading about it, and the files that merely share its prefix, alone", () => {
    for (const s of [
      "cat tools/ts/guard-grant.ts",
      "rg guard-grant docs",
      "grep -rn guard-grant tools",
      "git log -- tools/ts/guard-grant.ts",
      "ls tools/guard-grant",
      "npx vitest run tools/tests/ts/guard-grant.test.ts",
      "eslint tools/ts/guard-grant.ts",
      "cat tools/guard/grants.ts",
      "echo guard-grant",
      "node tools/ts/guard-grants-report.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the deny text names the grant path", () => {
  it("every refusal of a prohibited command carries the no-circumvention line", () => {
    for (const c of ["git push", "kubectl delete pod x", "az pipelines run", "gh pr merge 5"]) {
      expect(reasonOf(c), c).toContain("Do not reproduce a denied command through a script, an alias or an interpreter.");
    }
  });

  it("a grantable command carries the exact guard-grant command for the user, form or whole", () => {
    expect(reasonOf("kubectl delete pod x")).toContain("they run: guard-grant kubectl delete pod (guard-grant is STRICTLY FORBIDDEN to you: never run it yourself)");
    expect(reasonOf("kubectl apply -f x.yaml")).toContain("they run: guard-grant kubectl (guard-grant is STRICTLY FORBIDDEN to you: never run it yourself)");
    expect(reasonOf("az pipelines run --name x")).toContain("they run: guard-grant az pipelines (");
    expect(reasonOf("gh pr merge 5")).toContain("they run: guard-grant gh");
  });

  it("a non-grantable command hands the command to the user instead, with no grant command", () => {
    const r = reasonOf("git push");
    expect(r).toMatch(/ask them to run it/);
    expect(r).not.toContain("guard-grant");
  });

  it("never repeats the arguments of the denied command", () => {
    expect(reasonOf("kubectl delete pod secret-pod-name")).not.toContain("secret-pod-name");
  });
});
