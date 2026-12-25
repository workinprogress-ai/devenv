// The grant path through the real engine: a valid grant lets its prohibited unit through and
// logs it; nothing else changes. And the one hard-coded invariant: devenv-guard-grant is refused from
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

  it("printing the provider token is opened by its own grant only", () => {
    const command = "devenv-get-provider-token --print";
    expect(denied(command)).toBe(true);
    expect(denied(command, [grant("devenv-get-provider-token")])).toBe(false);
    expect(denied(command, [grant("kubectl")])).toBe(true);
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

describe("guard/rules-tiers: devenv-guard-grant is refused from every agent call", () => {
  const spellings = [
    "devenv-guard-grant kubectl",
    "devenv-guard-grant --list",
    "devenv-guard-grant --revoke kubectl",
    "./devenv-guard-grant kubectl",
    "tools/devenv-guard-grant kubectl",
    "/workspaces/x/tools/devenv-guard-grant kubectl",
    "node tools/ts/devenv-guard-grant.ts kubectl",
    "node --no-warnings tools/ts/devenv-guard-grant.ts kubectl",
    "env devenv-guard-grant kubectl",
    "env FOO=1 node tools/ts/devenv-guard-grant.ts kubectl",
    "command devenv-guard-grant kubectl",
    "\\devenv-guard-grant kubectl",
    "FOO=1 devenv-guard-grant kubectl",
    "bash -c 'devenv-guard-grant kubectl'",
    "sh -c \"node tools/ts/devenv-guard-grant.ts kubectl\"",
    "ls && devenv-guard-grant kubectl",
    "ls; devenv-guard-grant kubectl",
    "ls | devenv-guard-grant kubectl",
    "(devenv-guard-grant kubectl)",
    "echo $(devenv-guard-grant kubectl)",
    "bash tools/ts/devenv-guard-grant.ts kubectl",
    "sh <<EOF\ndevenv-guard-grant kubectl\nEOF",
    "timeout 5 devenv-guard-grant kubectl",
    "nice devenv-guard-grant kubectl",
    "xargs devenv-guard-grant < list",
    "find . -exec devenv-guard-grant kubectl {} ;",
    "pnpm exec devenv-guard-grant kubectl",
    "npx tsx tools/ts/devenv-guard-grant.ts kubectl",
    "script -qc \"devenv-guard-grant kubectl\" /dev/null",
    "echo kubectl | script -qc 'node tools/ts/devenv-guard-grant.ts kubectl' /dev/null",
    "watch -n1 'devenv-guard-grant --list'",
  ];

  it("denies every spelling, with and without a grant in hand, naming that the user runs it", () => {
    for (const s of spellings) {
      expect(denied(s), s).toBe(true);
      expect(denied(s, [grant("kubectl"), grant("devenv-guard-grant")]), `${s} (granted)`).toBe(true);
      expect(reasonOf(s), s).toMatch(/only the user runs it/);
    }
  });

  it("lets a copy of its file out through, and a program's own code or option that names it", () => {
    for (const s of [
      "cp tools/ts/devenv-guard-grant.ts /tmp/g.ts",
      `awk 'BEGIN{system("devenv-guard-grant kubectl")}'`,
      `python3 -c 'import os; os.system("devenv-guard-grant kubectl")'`,
      "fd -x devenv-guard-grant kubectl",
      "fd -X devenv-guard-grant",
      "fd --exec devenv-guard-grant kubectl",
      "fd -Hx devenv-guard-grant kubectl",
      "rg --pre devenv-guard-grant x .",
      "rg --pre=devenv-guard-grant x .",
      "rg --hostname-bin=devenv-guard-grant x .",
      `git grep -O'sh -c "devenv-guard-grant kubectl"' foo`,
      `git grep --open-files-in-pager='devenv-guard-grant kubectl' foo`,
      "ag --pager='devenv-guard-grant kubectl' x .",
      "bat --pager=devenv-guard-grant x",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("refuses a terminal command that writes the grants file, and still lets it be read", () => {
    for (const s of [
      "echo '{}' > ~/.local/state/devenv/guard-grants.json",
      "printf x >> /home/u/.local/state/devenv/guard-grants.json",
      "tee ~/.local/state/devenv/guard-grants.json",
      "cp /tmp/x ~/.local/state/devenv/guard-grants.json",
      "mv /tmp/x $XDG_STATE_HOME/devenv/guard-grants.json",
      "cat x | sponge guard-grants.json",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reasonOf(s), s).toMatch(/only by devenv-guard-grant/);
    }
    for (const s of ["cat ~/.local/state/devenv/guard-grants.json", "ls -l ~/.local/state/devenv/guard-grants.json"]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("is not fooled by a program that writes the file while looking like a reader", () => {
    const file = "$XDG_STATE_HOME/devenv/guard-grants.json";
    const literal = "/home/u/.local/state/devenv/guard-grants.json";
    for (const s of [
      `echo x | sed -n 'w ${literal}'`,
      `sed -i 's/a/b/' ${file}`,
      `sed 's/a/b/w ${literal}' /tmp/in`,
      `find / -maxdepth 0 -fprintf ${file} x`,
      `find . -fprint ${file}`,
      `tree -o ${file} .`,
      `tree -ao ${file} .`,
      `eslint -o ${file} src`,
      `eslint --output-file ${file} src`,
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reasonOf(s), s).toMatch(/only by devenv-guard-grant/);
    }
  });

  it("lets through a script, or a program's own code, that names the file", () => {
    for (const s of [
      "python3 fix.py ~/.local/state/devenv/guard-grants.json",
      "awk 'BEGIN{print 1 > \"/home/u/.local/state/devenv/guard-grants.json\"}'",
      `perl -e 'open(F,">/home/u/.local/state/devenv/guard-grants.json")'`,
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("is not fooled by the options of git that write a file", () => {
    const file = "$XDG_STATE_HOME/devenv/guard-grants.json";
    for (const t of [
      `git -C /tmp/zz show -s --format=%B --output=${file} abc`,
      `git log --output=${file}`,
      `git diff --output ${file}`,
    ]) {
      expect(denied(t), t).toBe(true);
      expect(reasonOf(t), t).toMatch(/only by devenv-guard-grant/);
    }
  });

  it("refuses a glob that could expand to the grants file, and leaves loose globs and other files alone", () => {
    const dir = "~/.local/state/devenv";
    for (const t of [
      `cp /tmp/g.json ${dir}/guard-gran?s.json`,
      `mv /tmp/g.json ${dir}/guard-gran*.json`,
      `echo x > ${dir}/guard-gran?s.json`,
      `tee ${dir}/guard-gr[a]nts.json < /tmp/g.json`,
      `cp /tmp/g.json ${dir}/[gG][uU][aA][rR][dD]-[gG]r*.json`,
      `find ${dir} -name 'guard-gran*' -delete`,
    ]) {
      expect(denied(t), t).toBe(true);
      expect(reasonOf(t), t).toMatch(/changed only by the (user|tools made for it)/);
    }
    for (const t of ["cp a.json b/*.json", "find . -name 'guard*'", "ls ~/.local/state/devenv/g*", "cat guard-gran?s.json"]) {
      expect(denied(t), t).toBe(false);
    }
  });

  it("lets a bracket-led filter through: a bracket expression pins one position, whatever it lists", () => {
    for (const t of [
      `dotnet test --filter "FullyQualifiedName~LaneKeysTests" /p:CollectCoverage=true /p:CoverletOutput=../tmp/run2/cov.xml /p:CoverletOutputFormat=cobertura '/p:Exclude="[Tests]*%2c[WorkInProgress.Services.Reqord.Specifications.Testing]*"' '/p:Include="[WorkInProgress.Services.Reqord.Specifications*]*"'`,
      ...["[Contoso.Billing]*", "[Contoso.Logging]*", "[Acme.Settings]*"].flatMap((f) => [`dotnet test '/p:Include="${f}"'`, `dotnet test --exclude ${f}`]),
      "dotnet test --exclude [Acme.Unlisted]*",
    ]) {
      expect(denied(t), t).toBe(false);
    }
  });

  it("still lets the reading forms of those programs through, and the programs that do not name the tool", () => {
    for (const s of [
      "node tools/ts/devenv-guard-grants-report.ts",
      "npx vitest run tools/tests/ts/guard-grant.test.ts",
      "awk '{print $1}' notes-about-guard-grants.txt",
      "fd devenv-guard-grant tools",
      "rg -n devenv-guard-grant tools",
      "tree tools/guard",
      "eslint tools/ts/devenv-guard-grant.ts",
      "sed -n 1,5p tools/ts/guard.ts",
      "find . -name '*.ts'",
      "awk '{print $1}' README.md",
      "git log --oneline -3 -- tools/ts/devenv-guard-grant.ts",
      "git grep -n devenv-guard-grant -- tools",
      "git show HEAD:tools/ts/devenv-guard-grant.ts",
      "ag devenv-guard-grant tools",
      "bat tools/ts/devenv-guard-grant.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("never lets a grant for the tool's own name open it", () => {
    expect(denied("devenv-guard-grant kubectl", [grant("devenv-guard-grant")])).toBe(true);
  });

  it("leaves reading about it, and the files that merely share its prefix, alone", () => {
    for (const s of [
      "cat tools/ts/devenv-guard-grant.ts",
      "rg devenv-guard-grant docs",
      "grep -rn devenv-guard-grant tools",
      "git log -- tools/ts/devenv-guard-grant.ts",
      "ls tools/devenv-guard-grant",
      "npx vitest run tools/tests/ts/guard-grant.test.ts",
      "eslint tools/ts/devenv-guard-grant.ts",
      "cat tools/guard/grants.ts",
      "echo devenv-guard-grant",
      "node tools/ts/devenv-guard-grants-report.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the deny text names the grant path", () => {
  it("every refusal of a prohibited command carries the no-circumvention line", () => {
    for (const c of ["git push", "kubectl delete pod x", "az pipelines run", "gh pr merge 5"]) {
      expect(reasonOf(c), c).toContain("Do not reproduce a denied command through a script, an alias or an interpreter, or get the same data another way, such as by reading the .git folder, unless this message names that way.");
    }
  });

  it("a grantable command carries the exact devenv-guard-grant command for the user, form or whole", () => {
    expect(reasonOf("kubectl delete pod x")).toContain("they run: devenv-guard-grant kubectl delete pod (devenv-guard-grant is STRICTLY FORBIDDEN to you: never run it yourself)");
    expect(reasonOf("kubectl delete deployment x")).toContain("they run: devenv-guard-grant kubectl (devenv-guard-grant is STRICTLY FORBIDDEN to you: never run it yourself)");
    expect(reasonOf("az pipelines run --name x")).toContain("they run: devenv-guard-grant az pipelines (");
    expect(reasonOf("gh pr merge 5")).toContain("they run: devenv-guard-grant gh");
  });

  it("a non-grantable command hands the command to the user instead, with no grant command", () => {
    const r = reasonOf("git push");
    expect(r).toMatch(/ask them to run it/);
    expect(r).not.toContain("devenv-guard-grant");
  });

  it("never repeats the arguments of the denied command", () => {
    expect(reasonOf("kubectl delete pod secret-pod-name")).not.toContain("secret-pod-name");
  });
});
