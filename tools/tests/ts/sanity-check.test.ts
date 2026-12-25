// Tests for .devcontainer/sanity-check.sh: the bootstrap run-time warning and the rebuild reminder.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canaryEnv } from "./harness/canary.ts";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

// ── sanity-check ───────────────
// sanity-check.sh is sourced by the generated shell rc at every shell start;
// its bootstrap run-time warning must appear only when the container's and
// the repo's run times really differ.

describe("sanity-check", () => {
  let root: string;
  let homeDir: string;

  function setup(): void {
    root = mkdtempSync(join(tmpdir(), "sanity-"));
    homeDir = join(root, "home");
    mkdirSync(join(root, ".devcontainer"), { recursive: true });
    mkdirSync(join(root, ".runtime"), { recursive: true });
    mkdirSync(join(root, "tools"), { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    copyFileSync(join(ROOT, ".devcontainer/sanity-check.sh"), join(root, ".devcontainer", "sanity-check.sh"));
    copyFileSync(join(ROOT, ".devcontainer/post-update.bash"), join(root, ".devcontainer", "post-update.bash"));
    // The update check is not under test here.
    writeFileSync(join(root, ".devcontainer", "check-update-devenv-repo.sh"), "#!/bin/bash\nexit 0\n");
    // The wrapper smoke check wants a working next-id; give it one.
    writeFileSync(join(root, "tools", "next-id"), "#!/bin/bash\nexit 0\n");
    chmodSync(join(root, ".devcontainer", "check-update-devenv-repo.sh"), 0o755);
    chmodSync(join(root, "tools", "next-id"), 0o755);
  }

  // Source the script the way the rc does, in a clean environment.
  function sourceSanity(): { status: number; out: string } {
    const r = spawnSync(
      "bash",
      ["-c", `source '${root}/.devcontainer/sanity-check.sh'; echo "rc=$?"`],
      { encoding: "utf8", env: { ...canaryEnv("/usr/bin:/bin"), HOME: homeDir, DEVENV_ROOT: root } },
    );
    return { status: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
  }

  it("matching bootstrap run times: no warning", () => {
    setup();
    writeFileSync(join(homeDir, ".bootstrap_container_time"), "1700000000\n");
    writeFileSync(join(root, ".runtime", ".bootstrap_run_time"), "1700000000\n");
    const r = sourceSanity();
    expect(r.out).not.toContain("WARNING");
    expect(r.out).toContain("rc=0");
  });

  it("neither run-time file present (fresh container): no warning", () => {
    setup();
    const r = sourceSanity();
    expect(r.out).not.toContain("WARNING");
  });

  it("differing bootstrap run times: warns to rebuild", () => {
    setup();
    writeFileSync(join(homeDir, ".bootstrap_container_time"), "1700000000\n");
    writeFileSync(join(root, ".runtime", ".bootstrap_run_time"), "1700009999\n");
    const r = sourceSanity();
    expect(r.out).toContain("bootstrap run time does not match");
    expect(r.out).toContain("rebuild");
  });

  it("sourcing it leaves no helper function or variable behind in the shell", () => {
    setup();
    // env -i: the leak check runs in a clean shell, so
    // the vitest process's own environment cannot contribute names. The inner
    // script goes through a temp file — no nested-quoting hazards.
    const inner = join(root, "leak-check.sh");
    writeFileSync(inner, [
      "before=$(compgen -A function; compgen -v)",
      `source '${root}/.devcontainer/sanity-check.sh' >/dev/null 2>&1`,
      "after=$(compgen -A function; compgen -v)",
      'diff <(echo "$before" | sort) <(echo "$after" | sort) \\',
      "  | grep '^>' | grep -v -E 'BASH_|_=|before|after|OLDPWD|PIPESTATUS|DEVENV_SANITY_CHECKED' || true",
    ].join("\n"));
    const r = spawnSync("bash", ["-c", `env -i HOME='${homeDir}' PATH=/usr/bin:/bin DEVENV_ROOT='${root}' bash '${inner}'`], {
      encoding: "utf8",
    });
    expect(r.stdout ?? "").toBe("");
  });

  it("a nested shell does not repeat the checks the parent already ran", () => {
    setup();
    writeFileSync(join(homeDir, ".bootstrap_container_time"), "1700000000\n");
    writeFileSync(join(root, ".runtime", ".bootstrap_run_time"), "1700009999\n");
    const r = spawnSync(
      "bash",
      ["-c", `source '${root}/.devcontainer/sanity-check.sh'; bash -c "source '${root}/.devcontainer/sanity-check.sh'"`],
      { encoding: "utf8", env: { ...canaryEnv("/usr/bin:/bin"), HOME: homeDir, DEVENV_ROOT: root } },
    );
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    expect(out.match(/bootstrap run time does not match/g)).toHaveLength(1);
  });

  // Source the script in an interactive shell, as a new terminal does.
  function openTerminal(env: Record<string, string> = {}): string {
    const r = spawnSync(
      "bash",
      ["--norc", "--noprofile", "-i", "-c", `source '${root}/.devcontainer/sanity-check.sh'`],
      { encoding: "utf8", env: { ...canaryEnv("/usr/bin:/bin"), HOME: homeDir, DEVENV_ROOT: root, ...env } },
    );
    return (r.stdout ?? "") + (r.stderr ?? "");
  }

  it("after an update every new terminal asks for a rebuild, until the home folder is replaced", () => {
    setup();
    expect(openTerminal()).not.toContain("MUST BE REBUILT");
    const update = spawnSync("bash", ["-c", `source '${root}/.devcontainer/post-update.bash'; devenv_post_update`], {
      encoding: "utf8",
      env: { ...canaryEnv("/usr/bin:/bin"), HOME: homeDir },
    });
    expect(update.stderr).toContain("Dev Containers: Rebuild Container");
    expect(openTerminal()).toContain("MUST BE REBUILT");
    expect(openTerminal()).toContain("MUST BE REBUILT");
    homeDir = join(root, "home-after-rebuild");
    mkdirSync(homeDir);
    expect(openTerminal()).not.toContain("MUST BE REBUILT");
  });

  it("the reminder shows in a VS Code terminal, which starts with the once-only marker already set", () => {
    setup();
    writeFileSync(join(homeDir, ".devenv_rebuild_required"), "");
    expect(openTerminal({ DEVENV_SANITY_CHECKED: "1" })).toContain("MUST BE REBUILT");
  });

  it("a script that sources the check gets no reminder", () => {
    setup();
    writeFileSync(join(homeDir, ".devenv_rebuild_required"), "");
    expect(sourceSanity().out).not.toContain("MUST BE REBUILT");
  });

  it("the script has no backslash-escaped dollars (the eval-expansion pretense)", () => {
    // Plain source treats \$ as a literal dollar sign, which is what made the
    // run-time comparison compare two different literal strings.
    const r = spawnSync("grep", ["-nF", "\\$", join(ROOT, ".devcontainer/sanity-check.sh")], { encoding: "utf8" });
    expect(r.status).toBe(1);
  });
});
