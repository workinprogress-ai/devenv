// The guard's zones for the toolbox root and the folders the lock keeps read-only: the six root folders, the root's own files, and any permission change that would reopen the locked root. Every case runs
// against a temporary root, so what exists on disk (a directory, a file, a link) is real and nothing live is touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../../guard/parse.ts";
import { literalAssignments, touchesProhibitedPath, widensLockedPaths, type PathWorld } from "../../guard/prohibited-paths.ts";

let root = "";
let world: PathWorld;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guard-root-zone-")));
  for (const dir of [".devcontainer", ".husky/_", ".host", ".github", ".vscode", "docs", "repos/clone", "tmp", "playground", "write_file", ".runtime", ".local-artifacts", "node_modules"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const file of ["README.md", "package.json", ".husky/pre-commit", "docs/d.md", "repos/clone/f.txt"]) writeFileSync(join(root, file), "x");
  symlinkSync(root, join(root, "tmp", "rootlink"));
  world = { startDir: root, realpath: (p) => realpathSync(p), env: { HOME: join(root, "home"), DEVENV_TOOLBOX_ROOT: root }, workspaceRoot: root };
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Whether the guard's path rules refuse a command run from `cwd` (the root unless given). */
function denied(command: string, cwd: string = root): boolean {
  // The engine reads the command's own literal assignments into the world; so does this.
  const here: PathWorld = { ...world, startDir: cwd, vars: literalAssignments(command) };
  return parseCommand(command).invocations.some((inv) => touchesProhibitedPath(inv, here) || widensLockedPaths(inv, here));
}

describe("the folders the lock keeps read-only", () => {
  const folders = [".devcontainer", ".husky", ".host", ".github", ".vscode", "docs"];

  it.each(folders)("refuses writing into %s by every spelling", (folder) => {
    for (const command of [
      `echo x > ${folder}/new.txt`,
      `echo x >> ./${folder}/new.txt`,
      `touch ${folder}/new.txt`,
      `rm -r ${folder}`,
      `mv ${folder}/old.txt /tmp/old.txt`,
      `cp /tmp/a ${folder}/a`,
      `sed -i s/a/b/ ${folder}/f`,
      `tee ${folder}/f`,
      `echo x > ${root}/${folder}/new.txt`,
      `echo x > ${root}/repos/../${folder}/new.txt`,
      `cd ${folder} && rm f`,
      `cd ${folder}; touch f`,
    ]) {
      expect(denied(command), command).toBe(true);
    }
  });

  it("refuses writing through a variable, a brace list and a link that resolve to a folder", () => {
    expect(denied("d=docs; rm -r $d/x")).toBe(true);
    expect(denied("rm {docs,tmp}/x")).toBe(true);
    expect(denied("rm tmp/rootlink/docs/d.md")).toBe(true);
  });

  it("still lets agents read, list, search and run what is in them", () => {
    for (const command of ["cat docs/d.md", "ls -la .github", "grep -r x .vscode", "git -C . diff -- docs", "node .husky/pre-commit", "bash .devcontainer/x.sh", "head docs/d.md | wc -l"]) {
      expect(denied(command), command).toBe(false);
    }
  });

  it("refuses shell writes into .husky/_ too, though the chmod lock leaves it writable for husky's own rewrite", () => {
    expect(denied("echo x > .husky/_/husky.sh")).toBe(true);
    expect(denied("rm -r .husky/_")).toBe(true);
    expect(denied("echo x > .husky/pre-commit")).toBe(true);
    expect(denied("echo x > .devcontainer/devcontainer-lock.json")).toBe(true);
  });

  it("does not reach a folder of the same name inside a clone or a scratch directory", () => {
    for (const command of ["echo x > repos/clone/docs/a.md", "touch repos/clone/.github/w.yml", "mkdir -p tmp/docs", "echo x > playground/.vscode/s.json", "echo x > write_file/docs.txt"]) {
      expect(denied(command), command).toBe(false);
    }
  });
});

describe("the root's own entries", () => {
  it("refuses creating or changing a file directly under the root", () => {
    for (const command of [
      "echo x > NEW.md",
      "echo x >> README.md",
      "cat <<'EOF' > NEW.md\nx\nEOF",
      "touch ./NEW.md",
      `touch ${root}/NEW.md`,
      "sed -i s/a/b/ README.md",
      "rm package.json",
      "mv README.md /tmp/README.md",
      "cp /tmp/a ./newfile",
      "tee package.json",
      "cd repos/clone && echo x > ../../NEW.md",
      "cd repos/clone && sed -i s/a/b/ ../../package.json",
      "echo x > tmp/rootlink/NEW.md",
    ]) {
      expect(denied(command), command).toBe(true);
    }
  });

  it("allows what lives in the writable runtime directories and scratch areas", () => {
    for (const command of [
      "echo x > tmp/x.txt",
      "echo x > playground/p.txt",
      "echo x > write_file/w.txt",
      "echo x >> .local-artifacts/note.md",
      "cp /tmp/a .runtime/state/a",
      "mkdir -p repos/clone/sub && touch repos/clone/sub/f",
      "rm -r repos/clone/sub",
      "rm tmp/x.txt",
      "touch node_modules/.marker",
      "cp -r repos/clone tmp/copy",
      "mv tmp/a tmp/b",
    ]) {
      expect(denied(command), command).toBe(false);
    }
  });

  it("does not take an ordinary argument for a new root file", () => {
    for (const command of ["sleep 1", "kubectl get pods -n foo", "sed -i 's#a/#b/#' repos/clone/f.txt", "curl -o tmp/out.json https://example.com/a", "echo done", "date +%H:%M"]) {
      expect(denied(command), command).toBe(false);
    }
  });

  it("does not take a heredoc or here-string operator for a write", () => {
    for (const command of ["cat <<'EOF'\nx\nEOF", "python3 - <<'EOF'\nprint(1)\nEOF", "cat <<-EOF\nx\nEOF", "cat <<< word", "cd docs && python3 - <<'EOF'\nx\nEOF"]) {
      expect(denied(command), command).toBe(false);
    }
  });

  it("lets agents read the root files and run commands from the root", () => {
    for (const command of ["cat README.md", "ls", "ls -la .", "git status", "head -5 package.json", "wc -l README.md", "node -e 1", "pnpm -v"]) {
      expect(denied(command), command).toBe(false);
    }
  });
});

describe("permission changes that would reopen the locked root", () => {
  it("refuses granting write on the root directory or one of its entries, with or without -R", () => {
    for (const command of [
      "chmod u+w .",
      "chmod u+w ./",
      `chmod u+w ${root}`,
      "chmod 755 .",
      "chmod 0777 .",
      "chmod a+w .",
      "chmod g+w .",
      "chmod u=rwx .",
      "chmod u+w README.md",
      "chmod u+w ./package.json",
      "chmod u+w docs",
      "chmod u+w ./*",
      "chmod u+w .*",
      "chmod u+w {README.md,package.json}",
      "chmod -R u+w .",
      "chmod -R u+w docs",
      `chmod -R u+w ${root}`,
      "chmod -R a+w .",
      "chmod --reference=/tmp/x .",
      "sudo chmod u+w .",
      "sudo -n chmod -R u+w .",
      "chattr -i .",
      "chattr -R -i .",
      "setfacl -m u:vscode:rwx .",
      "setfacl -R -m u:vscode:rwx .",
      "chmod u+w tmp/rootlink",
      "cd repos/clone && chmod u+w ../..",
      "cd repos/clone && chmod -R u+w ../..",
      "cd docs && chmod u+w ..",
      "cd tmp/rootlink && chmod u+w .",
      "find . -maxdepth 0 -exec chmod u+w {} +",
      "find . -exec chmod u+w {} +",
      "sudo find . -exec chmod u+w {} +",
    ]) {
      expect(denied(command), command).toBe(true);
    }
  });

  it("allows permission changes that do not reopen the root", () => {
    for (const command of [
      "chmod u+w repos/clone/f.txt",
      "chmod -R u+w repos/clone",
      "chmod -R u+w tmp",
      "chmod u+w tmp/x",
      "chmod u+w .runtime",
      "chmod -R u+w /tmp/build",
      "chmod -R go-w .",
      "chmod a-w .",
      "chmod 555 .",
      "chmod +x tmp/run.sh",
      "chmod 755 playground/run.sh",
      "chattr +i tmp/x",
      "cd repos/clone && chmod u+w f.txt",
      "cd tmp && chmod -R u+w .",
    ]) {
      expect(denied(command), command).toBe(false);
    }
  });
});

describe("what the guard leaves to the OS lock", () => {
  it("does not judge a destination that is the root directory itself or a glob over root files", () => {
    expect(denied("cp /tmp/x .")).toBe(false);
    expect(denied("rm *.md")).toBe(false);
  });
});

describe("git hooks and git configuration", () => {
  it("refuses shell writes to the devenv checkout's .git/hooks and .git/config, and leaves other repositories alone", () => {
    for (const c of [
      "echo x > .git/hooks/pre-commit",
      "cp x .git/hooks/pre-commit",
      "chmod +x .git/hooks/post-commit",
      "echo '[core]' >> .git/config",
      "tee .git/config.worktree",
    ]) expect(denied(c), c).toBe(true);
    for (const c of [
      "cat .git/config",
      "ls .git/hooks",
      "git config user.name x",
      "git commit -m x",
      "echo x > repos/clone/.git/hooks/pre-commit",
      "echo '[core]' >> repos/clone/.git/config",
      "cp x /tmp/other/.git/hooks/pre-push",
    ]) expect(denied(c), c).toBe(false);
  });
});
