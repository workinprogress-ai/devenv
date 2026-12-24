// The guard's zones for the toolbox root and the folders the lock keeps read-only: the six root folders, the root's own files, and any permission change that would reopen the locked root. Every case runs
// against a temporary root, so what exists on disk (a directory, a file, a link) is real and nothing live is touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../../guard/parse.ts";
import { prohibitedPathWord, widensLockedPaths, type PathWorld } from "../../guard/prohibited-paths.ts";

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
  const here: PathWorld = { ...world, startDir: cwd };
  return parseCommand(command).invocations.some((inv) => prohibitedPathWord(inv, here) !== null || widensLockedPaths(inv, here));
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
      // The mode comes from another file, which the guard does not read.
      "chmod --reference=/tmp/x .",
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

describe("a clone under repos/ and the outer devenv that holds it", () => {
  let ws = "";
  let home = "";
  let clone = "";

  beforeAll(() => {
    ws = realpathSync(mkdtempSync(join(tmpdir(), "guard-clone-zone-")));
    home = join(ws, "home");
    clone = join(ws, "repos", "clone");
    for (const base of [ws, clone]) {
      for (const dir of [".devcontainer", ".husky", ".github", ".vscode", "docs", "tools/guard", "copilot/skills", ".git/hooks", ".local-artifacts", "tmp"]) mkdirSync(join(base, dir), { recursive: true });
      for (const file of ["README.md", "package.json", ".git/config", "docs/d.md"]) writeFileSync(join(base, file), "x");
    }
    for (const dir of [".config/devenv", ".local/state/devenv", ".copilot/hooks"]) mkdirSync(join(home, dir), { recursive: true });
  });

  afterAll(() => rmSync(ws, { recursive: true, force: true }));

  /** Whether the guard refuses a command when its engine runs from `engine` and the session works in `cwd`. */
  function refused(engine: string, command: string, cwd: string): boolean {
    const w: PathWorld = { startDir: cwd, realpath: (p) => realpathSync(p), env: { HOME: home }, workspaceRoot: engine, engineRoot: engine };
    return parseCommand(command).invocations.some((inv) => prohibitedPathWord(inv, w) !== null || widensLockedPaths(inv, w));
  }

  const editsInClone = [
    "echo x > tools/new.txt",
    "echo x > tools/guard/new.ts",
    "sed -i s/a/b/ tools/guard/new.ts",
    "touch docs/new.md",
    "echo x > .github/w.yml",
    "rm .husky/pre-commit",
    "echo x >> README.md",
    "echo x > copilot/skills/s.md",
    "echo x > .git/hooks/pre-commit",
    "echo x >> .git/config",
    "chmod u+w README.md",
    "chmod -R u+w tools",
  ];

  it("lets a session edit its own clone when the engine runs from that clone", () => {
    for (const c of editsInClone) expect(refused(clone, c, clone), c).toBe(false);
  });

  it("lets a session edit a clone when the engine runs from the outer devenv", () => {
    for (const c of editsInClone) expect(refused(ws, c, clone), c).toBe(false);
  });

  it("keeps the outer devenv protected from a session working in a clone, under either engine", () => {
    for (const engine of [clone, ws]) {
      for (const c of [
        "echo x > ../../tools/new.txt",
        "touch ../../docs/new.md",
        "rm -r ../../.github",
        "echo x > ../../NEW.md",
        "echo x >> ../../README.md",
        "chmod u+w ../..",
        "chmod -R u+w ../../tools",
        `echo x > ${ws}/tools/new.txt`,
      ]) expect(refused(engine, c, clone), `${c} (engine ${engine === ws ? "outer" : "clone"})`).toBe(true);
    }
  });

  it("keeps the outer devenv protected for a session working in it", () => {
    for (const c of ["echo x > tools/new.txt", "touch docs/new.md", "echo x > .github/w.yml", "echo x >> README.md", "echo x > .git/hooks/pre-commit", "chmod u+w ."]) {
      expect(refused(ws, c, ws), c).toBe(true);
      expect(refused(clone, c, ws), c).toBe(true);
    }
  });

  it("keeps the guard's backstops refused inside a clone", () => {
    for (const c of [
      "echo x > .claude/settings.json",
      "echo x > .github/copilot/settings.json",
      `echo x > ${home}/.config/devenv/devenv-guard.json`,
      `echo x > ${home}/.local/state/devenv/state.json`,
      `echo x > ${home}/.copilot/hooks/devenv-guard.json`,
    ]) {
      expect(refused(clone, c, clone), c).toBe(true);
      expect(refused(ws, c, clone), c).toBe(true);
    }
  });
});

describe("words inside a script or string argument", () => {
  it("refuses a protected path a sed script plainly writes", () => {
    for (const c of [
      "sed -i 's/a/b/w tools/x' repos/clone/f.txt",
      "sed -i 's/a.*/b/w tools/x' repos/clone/f.txt",
      "sed -i s/a/b/ tools/guard/x",
    ]) expect(denied(c), c).toBe(true);
  });

  it("lets regex wildcards inside a script argument through when they name no literal protected path", () => {
    for (const c of [
      "sed -i 's/^status: .*/status: done/' repos/clone/f.txt",
      "sed -i 's/^status: [^\\n]*/status: done/' repos/clone/f.txt",
      "sed -i 's|^status: .*|status: done|' repos/clone/f.txt",
      "sed -i 's/a.*/b/' repos/clone/f.txt",
      "sed -i -E 's/(a|b)+.*/c/' repos/clone/f.txt",
      "sed -i --expression='s/^x: .*/y/' repos/clone/f.txt",
      "sed -n 's/^status: .*/&/p' repos/clone/f.txt",
    ]) expect(denied(c), c).toBe(false);
  });

  it("does not read the code given to awk or perl", () => {
    for (const c of [
      `awk 'BEGIN{print "x" > "tools/x"}'`,
      `perl -e 'unlink glob("docs/*")'`,
      `perl -e 'unlink glob("docs/*.md")'`,
    ]) expect(denied(c), c).toBe(false);
  });

  it("refuses a wildcard given as a whole argument, and one named inside a shell string", () => {
    expect(denied("rm tools/g*")).toBe(true);
    expect(denied("bash -c 'rm docs/*'")).toBe(true);
  });
});

describe("the variables a command assigns", () => {
  const Z = "tools/guard";

  it("reads the value in force where the variable is used, not text that is never run as an assignment", () => {
    for (const c of [
      `S=${Z}; cat <<'EOF'\nS=tmp\nEOF\nrm $S/x`,
      `S=${Z}; cat <<'EOF' > $S/x\nS=tmp\nEOF`,
      `S=${Z}; rm $S/x; S=tmp`,
      `S=${Z}; echo 'a\nS=tmp\n'; rm $S/x`,
      `S=${Z}; echo 'a; S=tmp'; rm $S/x`,
      `S=${Z}\n# x; S=tmp\nrm $S/x`,
      `S=${Z}; S=tmp true; rm $S/x`,
      `S=${Z}; S=$(pwd); rm $S/x`,
    ]) expect(denied(c), c).toBe(true);
    for (const c of [
      `S=tmp; cat <<'EOF'\nS=${Z}\nEOF\nrm $S/x`,
      `S=tmp; rm $S/x; S=${Z}; cat $S/x`,
      `S=${Z}; cat $S/x; S=tmp; rm $S/x`,
      `S=${Z}; cat $S/x; cd . && S=tmp && rm $S/x`,
      `S=tmp; echo 'S=${Z}'; rm $S/x`,
    ]) expect(denied(c), c).toBe(false);
  });

  it("keeps the earlier value when an assignment may not have run or ran in a subshell", () => {
    for (const c of [
      `S=${Z}; (S=tmp); rm $S/x`,
      `S=${Z}; false && S=tmp; rm $S/x`,
      `S=${Z}; false &&\n S=tmp; rm $S/x`,
      `S=${Z}; true || S=tmp; rm $S/x`,
      `S=${Z}; true || S=tmp && rm $S/x`,
      `S=${Z}; S=tmp | cat; rm $S/x`,
      `S=${Z}; true | S=tmp; rm $S/x`,
      `S=${Z}; S=tmp & rm $S/x`,
      `S=${Z}; if false; then S=tmp; fi; rm $S/x`,
      `S=${Z}; for i in 1; do S=tmp; done; rm $S/x`,
      `S=${Z}; case a in b) S=tmp;; esac; rm $S/x`,
      `S=${Z}; f() { S=tmp; }; rm $S/x`,
      `S=tmp; true && S=${Z}; rm $S/x`,
      `S=tmp; if true; then S=${Z}; fi; rm $S/x`,
      `A=tmp; true && A=tools; B=$A/guard; rm $B/x`,
    ]) expect(denied(c), c).toBe(true);
  });

  it("reads an assignment given to export and its kin, inside bash -c, and in the environment of a shell", () => {
    for (const c of [
      `export A=1 S=${Z}; rm $S/x`,
      `declare -r S=${Z}; rm $S/x`,
      `bash -c 'S=${Z}; rm $S/x'`,
      `bash <<'EOF'\nS=${Z}\nrm $S/x\nEOF`,
      `S=${Z} bash -c 'rm $S/x'`,
    ]) expect(denied(c), c).toBe(true);
  });

  it("lets through a word whose variables could hold too many values to try", () => {
    const many = Array.from({ length: 7 }, (_, i) => `V${i}=a; true && V${i}=b; `).join("");
    expect(denied(`${many}rm ${Array.from({ length: 7 }, (_, i) => `$V${i}`).join("")}`)).toBe(false);
  });
});

describe("shell builtins that write no file", () => {
  it("may name a protected path", () => {
    for (const c of ["[[ -f docs/d.md ]]", "[[ -f docs/d.md ]] && echo y", `export PATH=${root}/tools:$PATH`, "declare f=docs/d.md; cat $f", "typeset f=docs/d.md", "readonly f=docs/d.md", "f() { local p=docs/d.md; cat $p; }", "set -- docs/d.md", "true docs/d.md"]) {
      expect(denied(c), c).toBe(false);
    }
  });

  it("do not cover a write beside them or through the variable they set", () => {
    for (const c of ["[[ -f docs/d.md ]] && rm docs/d.md", "export f=docs/d.md; rm $f", "declare f=docs/d.md; rm $f", "true > docs/d.md", "set -- a > docs/d.md"]) {
      expect(denied(c), c).toBe(true);
    }
  });
});

describe("the script of a sed", () => {
  const T = "repos/clone/f.txt";

  it("does not take a path it searches for or inserts as one it writes", () => {
    for (const c of [
      `sed -i 's#\\](tools/x)##' ${T}`,
      `sed -i 's#x#[t](tools/x)#' ${T}`,
      `sed -i 's#\\](docs/d.md)##; s#per the \\[a#per the a#' ${T}`,
      `sed -i -e 's/a/b/' -e 's|(tools/x)|(y)|g' ${T}`,
      `sed -ni '/(docs)/!p' ${T}`,
      `sed -i '\\#(tools/x)#d' ${T}`,
      `sed -i '1i see tools/x here' ${T}`,
      `P=tools/x; sed -i "s#($P)##" ${T}`,
      `sed -i ':a;N;$!ba;s#(tools/x)##g' ${T}`,
      `sed --in-place=.bak 's#(tools/x)##' ${T}`,
    ]) expect(denied(c), c).toBe(false);
  });

  it("still refuses a sed that edits or writes one", () => {
    for (const c of [
      "sed -i 's/a/b/' tools/x",
      "sed -i -e 's/a/b/' tools/x",
      "sed -i 's#(docs/d.md)##' tools/x",
      `sed -i '1i\\\ntext\nw tools/x' ${T}`,
      `sed -i -e 's#(a)##' -e 'w tools/x' ${T}`,
      `W=tools; sed -i "s#(a)##w $W/x" ${T}`,
    ]) expect(denied(c), c).toBe(true);
  });

  it("refuses a write command it can read, without -i too", () => {
    for (const script of ["s/a/b/w tools/x", "s#a#b#w tools/x", "s|a|b|gw tools/x", "s/a/b/wtools/x", "wtools/x", "/a/wtools/x", "/a/{p;w tools/x\n}", "\\,a,W tools/x", "y/a/b/;w tools/x", "wtools/x\n}", ":a;N;$!ba;w tools/x"]) {
      expect(denied(`sed '${script}' ${T}`), script).toBe(true);
      expect(denied(`sed -i '${script}' ${T}`), script).toBe(true);
    }
  });

  it("lets a script it cannot read through, and still judges the files it edits", () => {
    for (const c of [
      `sed -i -f tools/x ${T}`,
      `sed -i 's/a/b/e; s#(tools/x)##' ${T}`,
      `sed -i "s#(tools/x)#$NEW#" ${T}`,
      `sed -i 's#[#](tools/x)##' ${T}`,
      `sed 's/[/]/b/w tools/x' ${T}`,
      `sed 't a w tools/x' ${T}`,
    ]) expect(denied(c), c).toBe(false);
    for (const c of ["sed -i 's#[#](x)##' tools/x", `sed -i'tools/*' 's/a/b/' ${T}`]) expect(denied(c), c).toBe(true);
  });

  it("lets a sed that only prints read a protected file", () => {
    for (const c of ["sed -n 1,5p tools/x", "sed -n '/w /p' tools/x", "sed 's/a/ w /' tools/x", 'sed -n "${a},${b}p" tools/x', "sed -n '$p' tools/x"]) expect(denied(c), c).toBe(false);
  });
});

describe("the word a path refusal names", () => {
  const word = (command: string): unknown => parseCommand(command).invocations.map((inv) => prohibitedPathWord(inv, world)).find((w) => w !== null);

  it("is the argument, the redirection target or the piece of a longer string that matched, with the program", () => {
    expect(word("rm -r docs")).toEqual({ word: "docs", program: "rm" });
    expect(word("echo x > docs/n")).toEqual({ word: "docs/n", program: "echo" });
    expect(word("> docs/n")).toEqual({ word: "docs/n", program: null });
    expect(word("S=docs; rm $S/n")).toEqual({ word: "$S/n", program: "rm" });
    expect(word("env rm docs/n")).toEqual({ word: "docs/n", program: "rm" });
    expect(word("sed 's/a/b/w docs/n' x")).toEqual({ word: "docs/n", program: "sed" });
    expect(word("cd docs; rm $f")).toBeUndefined();
    expect(word("rm tmp/x")).toBeUndefined();
  });
});
