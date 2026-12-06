// The copilot-cli install step run as a real process with stub `copilot` and `npm` commands on a
// PATH made only of fixture directories: the real npm registry and the real copilot are never reached.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..", "..", "..");
const STEP = join(REPO, "tools", "ts", "setup-steps", "copilot-cli.ts");
const scratch = mkdtempSync(join(tmpdir(), "copilot-cli-step-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function script(path: string, body: string): void {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
}

/** A fixture PATH: an optional pre-existing copilot, and an npm that logs its calls and, when
 * `npmInstalls` is set, drops a working copilot into the same directory. */
function fixture(opts: { copilot?: "working" | "broken"; npmInstalls: "working" | "broken" | "fails" }) {
  const dir = mkdtempSync(join(scratch, "case-"));
  const log = join(dir, "npm.log");
  if (opts.copilot === "working") script(join(dir, "copilot"), 'echo "GitHub Copilot CLI 9.9.9."');
  if (opts.copilot === "broken") script(join(dir, "copilot"), "exit 1");
  const written = opts.npmInstalls === "working" ? 'echo "GitHub Copilot CLI 1.0.120."' : "exit 1";
  script(
    join(dir, "npm"),
    [
      `echo "$@" >> "${log}"`,
      opts.npmInstalls === "fails" ? "exit 1" : `printf '#!/bin/bash\\n${written}\\n' > "${dir}/copilot"; /bin/chmod +x "${dir}/copilot"`,
    ].join("\n"),
  );
  const run = () => spawnSync(process.execPath, [STEP], { encoding: "utf8", env: { PATH: dir, HOME: dir } });
  return { run, log: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}

describe("copilot-cli step", () => {
  it("leaves a working copilot alone and does not call npm", () => {
    const f = fixture({ copilot: "working", npmInstalls: "working" });
    const r = f.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already present (GitHub Copilot CLI 9.9.9.)");
    expect(f.log()).toBe("");
  });

  it("installs the pinned package when copilot is absent, and reports the version", () => {
    const f = fixture({ npmInstalls: "working" });
    const r = f.run();
    expect(r.status).toBe(0);
    expect(f.log().trim()).toBe("install -g @github/copilot@1.0.120");
    expect(r.stdout).toContain("installed (GitHub Copilot CLI 1.0.120.)");
  });

  it("installs when the existing copilot is broken", () => {
    const f = fixture({ copilot: "broken", npmInstalls: "working" });
    const r = f.run();
    expect(r.status).toBe(0);
    expect(f.log()).toContain("@github/copilot@1.0.120");
  });

  it("is idempotent: a second run finds the installed command and does nothing", () => {
    const f = fixture({ npmInstalls: "working" });
    expect(f.run().status).toBe(0);
    const second = f.run();
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("already present");
    expect(f.log().trim().split("\n")).toHaveLength(1);
  });

  it("fails when the install leaves copilot unusable", () => {
    const f = fixture({ npmInstalls: "broken" });
    const r = f.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("still fails");
  });

  it("fails when npm fails", () => {
    const f = fixture({ npmInstalls: "fails" });
    expect(f.run().status).not.toBe(0);
  });
});
