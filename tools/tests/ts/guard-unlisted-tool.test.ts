// devenv-guard-unlisted: the user's tool for choosing what the guard does with programs no descriptor
// describes. Driven with a fake terminal; the refusal paths are checked to write nothing. The real
// process is run once with no terminal. Every file lives under a temp config home.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readSetting } from "../../guard/unlisted.ts";
import { runGuardUnlisted as run, type UnlistedIo } from "../../lib/domain/guard-unlisted.ts";

const scratch = mkdtempSync(join(tmpdir(), "guard-unlisted-tool-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Fake {
  io: UnlistedIo;
  out: string[];
  err: string[];
  asked: string[];
}
function fake(opts: { terminal?: boolean; answer?: string | null; existing?: string } = {}): Fake {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const file = join(mkdtempSync(join(scratch, "config-")), "devenv", "devenv-guard-unlisted");
  if (opts.existing !== undefined) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, opts.existing);
  }
  return {
    out,
    err,
    asked,
    io: {
      hasTerminal: () => opts.terminal !== false,
      ask: (p) => {
        asked.push(p);
        return opts.answer === undefined ? null : opts.answer;
      },
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      file,
    },
  };
}

describe("devenv-guard-unlisted: changing the setting", () => {
  it("writes the word after a typed confirmation, creating the directory", () => {
    const f = fake({ answer: "deny" });
    expect(run(["deny"], f.io)).toBe(0);
    expect(readFileSync(f.io.file, "utf8")).toBe("deny\n");
    expect(readSetting(f.io.file)).toEqual({ mode: "deny", problem: null });
    expect(existsSync(`${f.io.file}.part`)).toBe(false);
    expect(f.asked[0]).toMatch(/Set unlisted programs to 'deny'/);
  });

  it("flips back to allow", () => {
    const f = fake({ answer: "allow", existing: "deny\n" });
    expect(run(["allow"], f.io)).toBe(0);
    expect(readSetting(f.io.file).mode).toBe("allow");
  });

  it("repairs an invalid file and names the problem in the prompt", () => {
    const f = fake({ answer: "allow", existing: "maybe\n" });
    expect(run(["allow"], f.io)).toBe(0);
    expect(f.asked[0]).toMatch(/invalid file/);
    expect(readSetting(f.io.file)).toEqual({ mode: "allow", problem: null });
  });

  it("refuses with no terminal, asks nothing and writes nothing", () => {
    const f = fake({ terminal: false, answer: "deny" });
    expect(run(["deny"], f.io)).toBe(1);
    expect(f.asked).toEqual([]);
    expect(f.err.join("")).toMatch(/needs a terminal/);
    expect(existsSync(f.io.file)).toBe(false);
  });

  it("refuses a wrong, empty or unreadable answer and leaves the file as it was", () => {
    for (const answer of ["allow", "yes", "", " DENY ", null]) {
      const f = fake({ answer, existing: "allow\n" });
      expect(run(["deny"], f.io), String(answer)).toBe(1);
      expect(readFileSync(f.io.file, "utf8")).toBe("allow\n");
    }
  });

  it("accepts the word with surrounding whitespace", () => {
    const f = fake({ answer: "  deny \n" });
    expect(run(["deny"], f.io)).toBe(0);
  });

  it("is a usage error for no word, two words or an unknown word, and writes nothing", () => {
    for (const words of [[], ["allow", "deny"], ["off"], ["--yes"]]) {
      const f = fake({ answer: "deny" });
      expect(run(words, f.io), words.join(" ")).toBe(2);
      expect(f.asked).toEqual([]);
      expect(existsSync(f.io.file)).toBe(false);
    }
  });

  it("reports a write failure as a refusal", () => {
    const f = fake({ answer: "deny" });
    // A file where the directory should be makes the write fail.
    mkdirSync(dirname(dirname(f.io.file)), { recursive: true });
    writeFileSync(dirname(f.io.file), "not a directory");
    expect(run(["deny"], f.io)).toBe(1);
    expect(f.err.join("")).toMatch(/cannot write/);
  });
});

describe("devenv-guard-unlisted: status", () => {
  it("needs no terminal and says allow when the file is missing", () => {
    const f = fake({ terminal: false });
    expect(run(["status"], f.io)).toBe(0);
    expect(f.out.join("")).toMatch(/^allow:/);
    expect(existsSync(f.io.file)).toBe(false);
  });

  it("shows deny, and names the repair for an invalid file", () => {
    const d = fake({ terminal: false, existing: "deny\n" });
    expect(run(["status"], d.io)).toBe(0);
    expect(d.out.join("")).toMatch(/^deny:/);
    const bad = fake({ terminal: false, existing: "x\n" });
    expect(run(["status"], bad.io)).toBe(0);
    expect(bad.out.join("")).toMatch(/invalid.*devenv-guard-unlisted allow/s);
  });
});

describe("devenv-guard-unlisted: the real process", () => {
  const tool = join(__dirname, "..", "..", "ts", "devenv-guard-unlisted.ts");

  it("prints usage and refuses an unknown word", () => {
    const help = spawnSync(process.execPath, [tool, "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage: devenv-guard-unlisted");
    const bad = spawnSync(process.execPath, [tool, "off"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
  });

  it("refuses with no terminal and writes nothing, even when the confirmation is piped in", () => {
    const config = mkdtempSync(join(scratch, "proc-"));
    const r = spawnSync(process.execPath, [tool, "deny"], {
      input: "deny\n",
      encoding: "utf8",
      env: { ...process.env, XDG_CONFIG_HOME: config },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/needs a terminal/);
    expect(existsSync(join(config, "devenv", "devenv-guard-unlisted"))).toBe(false);
  });

  it("shows the status without a terminal", () => {
    const config = mkdtempSync(join(scratch, "proc-"));
    const r = spawnSync(process.execPath, [tool, "status"], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: config } });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^allow:/);
  });
});
