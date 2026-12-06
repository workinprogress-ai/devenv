// The claude.sh install-extras script run with stub `claude` and `npm` commands first on the PATH:
// the real npm registry and the real claude are never reached.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(REPO, ".devcontainer", "install-extras", "claude.sh");
const scratch = mkdtempSync(join(tmpdir(), "claude-cli-extra-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function script(path: string, body: string): void {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
}

function fixture(withClaude: boolean) {
  const dir = mkdtempSync(join(scratch, "case-"));
  const log = join(dir, "npm.log");
  if (withClaude) script(join(dir, "claude"), 'echo "9.9.9 (Claude Code)"');
  script(
    join(dir, "npm"),
    `echo "$@" >> "${log}"\nprintf '#!/bin/bash\\necho "1.2.3 (Claude Code)"\\n' > "${dir}/claude"; /bin/chmod +x "${dir}/claude"`,
  );
  const run = () => spawnSync("/bin/bash", [SCRIPT], { encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir } });
  return { run, log: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
}

describe("install-extras claude.sh", () => {
  it("installs the pinned package when claude is absent", () => {
    const f = fixture(false);
    const r = f.run();
    expect(r.status).toBe(0);
    const pin = readFileSync(join(REPO, ".devcontainer", "tool-versions.bash"), "utf8").match(/^export CLAUDE_CLI_VERSION="([^"]+)"/m)![1];
    expect(f.log().trim()).toBe(`install -g @anthropic-ai/claude-code@${pin}`);
    expect(r.stdout).toContain("installed successfully");
  });

  it("leaves a working claude alone", () => {
    const f = fixture(true);
    const r = f.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("already installed (9.9.9 (Claude Code))");
    expect(f.log()).toBe("");
  });

  it("is safe to run twice", () => {
    const f = fixture(false);
    expect(f.run().status).toBe(0);
    const second = f.run();
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("already installed");
    expect(f.log().trim().split("\n")).toHaveLength(1);
  });
});
