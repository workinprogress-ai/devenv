// Tests for .devcontainer/sanity-check.sh: the bootstrap run-time warning and the rebuild reminder.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync, copyFileSync } from "node:fs";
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

  describe("the toolbox left open", () => {
    const WARNING = "TOOLBOX IS NOT LOCKED";
    const state = (): string => join(root, ".runtime", "guard-lock");
    const modes = (rootMode: number, treeMode: number): void => {
      chmodSync(join(root, ".devcontainer"), treeMode);
      chmodSync(root, rootMode);
    };
    function hold(pid: number | undefined): void {
      mkdirSync(join(state(), "writer.lock.d"), { recursive: true });
      writeFileSync(join(state(), "writer.lock.d", "holder"), `${pid} 5\n`);
    }

    it("every new terminal warns with the relock command until it is locked", () => {
      setup();
      const first = openTerminal();
      expect(first).toContain(WARNING);
      expect(first).toContain("devenv-guard-lock lock --force");
      expect(openTerminal({ DEVENV_SANITY_CHECKED: "1" })).toContain(WARNING);
      modes(0o555, 0o555);
      expect(openTerminal()).not.toContain(WARNING);
      modes(0o755, 0o755);
    });

    it.each([["the root", 0o755, 0o555], ["a tree", 0o555, 0o755]])("warns when only %s is open, as a writer killed half way leaves it", (_name, rootMode, treeMode) => {
      setup();
      modes(rootMode, treeMode);
      expect(openTerminal()).toContain(WARNING);
      modes(0o755, 0o755);
    });

    it("says nothing while a writer is running, and warns once it is gone", () => {
      setup();
      hold(process.pid);
      expect(openTerminal()).not.toContain(WARNING);
      hold(spawnSync("true").pid);
      expect(openTerminal()).toContain(WARNING);
    });

    it("says nothing when a writer locked it during the check", () => {
      setup();
      mkdirSync(join(root, "bin"));
      // Answers like the real stat, then closes both folders, as a writer that finishes at that moment does.
      writeFileSync(join(root, "bin", "stat"), `#!/bin/bash\n/usr/bin/stat "$@"\nchmod 555 '${root}/.devcontainer' '${root}'\n`);
      chmodSync(join(root, "bin", "stat"), 0o755);
      expect(openTerminal({ PATH: `${root}/bin:/usr/bin:/bin` })).not.toContain(WARNING);
      modes(0o755, 0o755);
    });

    it("says nothing when the user unlocked it", () => {
      setup();
      mkdirSync(state(), { recursive: true });
      writeFileSync(join(state(), "user-unlocked"), "5\n");
      expect(openTerminal()).not.toContain(WARNING);
    });

    it.skipIf(spawnSync("zsh", ["--version"]).status !== 0)("works in zsh too", () => {
      setup();
      const zsh = (before = ""): string => {
        const r = spawnSync("zsh", ["-f", "-i", "-c", `${before}source '${root}/.devcontainer/sanity-check.sh'`], {
          encoding: "utf8",
          env: { ...canaryEnv("/usr/bin:/bin"), HOME: homeDir, DEVENV_ROOT: root, DEVENV_SANITY_CHECKED: "1" },
        });
        return (r.stdout ?? "") + (r.stderr ?? "");
      };
      expect(zsh()).toContain(WARNING);
      // This module replaces stat with a builtin that takes other options.
      expect(zsh("zmodload zsh/stat; ")).toContain(WARNING);
      hold(process.pid);
      expect(zsh()).toBe("");
      rmSync(state(), { recursive: true });
      modes(0o555, 0o555);
      expect(zsh()).toBe("");
      modes(0o755, 0o755);
    });

    it("says nothing in a clone under repos/, or in a script", () => {
      setup();
      expect(sourceSanity().out).not.toContain(WARNING);
      const outer = mkdtempSync(join(tmpdir(), "sanity-outer-"));
      mkdirSync(join(outer, ".devcontainer"));
      mkdirSync(join(outer, "repos"));
      const clone = join(outer, "repos", "devenv");
      spawnSync("cp", ["-r", root, clone]);
      expect(openTerminal({ DEVENV_ROOT: clone })).not.toContain(WARNING);
      rmSync(outer, { recursive: true, force: true });
    });
  });

  it("the script has no backslash-escaped dollars (the eval-expansion pretense)", () => {
    // Plain source treats \$ as a literal dollar sign, which is what made the
    // run-time comparison compare two different literal strings.
    const r = spawnSync("grep", ["-nF", "\\$", join(ROOT, ".devcontainer/sanity-check.sh")], { encoding: "utf8" });
    expect(r.status).toBe(1);
  });
});
