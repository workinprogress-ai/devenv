// devenv-guard-ctl and its opt-out file through the real engine: the tool is refused from every agent
// call in every spelling the parser resolves, and the opt-out file is writable only by the user.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT_DIR = join(import.meta.dirname, "..", "..", "..");
const require = createRequire(import.meta.url);
const engine = require(join(import.meta.dirname, "..", "..", "guard", "engine.ts")) as {
  run: (input: string, options?: { grants?: Array<{ unit: string; expiresAt: number }>; toolboxRoot?: string }) => { exitCode: number; stdout: string };
};
const claude = (command: string): string => JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
// This checkout is judged as the protected toolbox whether it is the outer devenv or a clone, so the cases hold wherever the suite runs.
const OPTIONS = { toolboxRoot: ROOT_DIR };
const denied = (c: string): boolean => engine.run(claude(c), OPTIONS).exitCode === 2;
const reason = (c: string): string => {
  const r = engine.run(claude(c), OPTIONS);
  return r.exitCode === 2 ? (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string) : "";
};
const OPT = "$XDG_CONFIG_HOME/devenv/guard-disabled";

describe("guard/rules-tiers: devenv-guard-ctl is refused from every agent call", () => {
  it("in every spelling", () => {
    for (const s of [
      "devenv-guard-ctl --disable",
      "devenv-guard-ctl --enable",
      "devenv-guard-ctl --status",
      "devenv-guard-ctl",
      "/workspaces/devenv/tools/devenv-guard-ctl --disable",
      "node tools/ts/devenv-guard-ctl.ts --disable",
      "bash -c 'devenv-guard-ctl --disable'",
      "sh -c \"devenv-guard-ctl --enable\"",
      "env FOO=1 devenv-guard-ctl --disable",
      "echo x; devenv-guard-ctl --disable",
      "true && devenv-guard-ctl --disable",
      "echo $(devenv-guard-ctl --disable)",
      "xargs devenv-guard-ctl --disable",
      "bash <<'EOF'\ndevenv-guard-ctl --disable\nEOF",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reason(s), s).toMatch(/STRICTLY FORBIDDEN/);
    }
  });

  it("lets through what is not plainly a run of it: a program's own code, or an option of another program", () => {
    for (const s of [
      "fd -x devenv-guard-ctl",
      "python3 -c 'import os; os.system(\"devenv-guard-ctl --disable\")'",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still lets agents read about it", () => {
    for (const s of ["grep -rn devenv-guard-ctl docs", "cat docs/Command-Guard.md", "rg devenv-guard-ctl tools"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: devenv-guard-lock is refused from every agent call", () => {
  it("in every spelling", () => {
    for (const s of [
      "devenv-guard-lock lock",
      "devenv-guard-lock unlock",
      "devenv-guard-lock status",
      "/workspaces/devenv/tools/devenv-guard-lock lock",
      "node tools/ts/devenv-guard-lock.ts unlock",
      "bash -c 'devenv-guard-lock unlock'",
      "env FOO=1 devenv-guard-lock lock",
      "echo x; devenv-guard-lock unlock",
      "echo $(devenv-guard-lock status)",
      "xargs devenv-guard-lock lock",
      "devenv-guard-lock exec-unlocked -- touch tools/x",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reason(s), s).toMatch(/STRICTLY FORBIDDEN/);
    }
  });

  it("lets through a program's own code that names it", () => {
    for (const s of [
      "python3 -c 'import os; os.system(\"devenv-guard-lock unlock\")'",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still lets agents read about it", () => {
    for (const s of ["grep -rn devenv-guard-lock docs", "rg devenv-guard-lock tools"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the opt-out file is writable only by the user", () => {
  it("refuses every write", () => {
    for (const s of [
      `touch ${OPT}`,
      `touch ~/.config/devenv/guard-disabled`,
      `: > ${OPT}`,
      `echo > ${OPT}`,
      `cp /dev/null ${OPT}`,
      `rm ${OPT}`,
      `rm -f ~/.config/devenv/guard-disabled`,
      `mv ${OPT} /tmp/x`,
      `ln -s /dev/null ${OPT}`,
      `bash -c 'touch ${OPT}'`,
      `install -m 600 /dev/null ${OPT}`,
      `truncate -s 0 ${OPT}`,
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a program's own code that names it", () => {
    for (const s of [
      `python3 -c 'open("${OPT}", "w")'`,
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still lets agents list and read around it", () => {
    for (const s of [`ls -l ${OPT}`, `stat ${OPT}`]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: a redirect with no program writes", () => {
  it("is refused onto every guarded state file", () => {
    for (const file of [OPT, "~/.config/devenv/guard-grants.json", "$XDG_STATE_HOME/devenv/guard-grants.json", "~/.config/devenv/guard-unlisted"]) {
      for (const s of [`> ${file}`, `>${file}`, `>| ${file}`, `>> ${file}`, `{ > ${file}; }`, `exec 3> ${file}`, `true && > ${file}`]) {
        expect(denied(s), s).toBe(true);
      }
    }
  });
  it("is refused after a cd into the state directory, resolved or not", () => {
    for (const s of ["cd ~/.config/devenv; > guard-disabled", "cd ~/.config/devenv && touch guard-dis[a]bled", "cd $XDG_CONFIG_HOME/devenv && rm guard-*", "cd /home/u/.config/devenv && > guard-disabled"]) {
      expect(denied(s), s).toBe(true);
    }
  });
  it("leaves an ordinary redirect and an unrelated directory alone", () => {
    for (const s of ["> /tmp/out.txt", "{ > tmp/out.txt; }", "exec 3> /tmp/log", "cd /tmp && > guard-disabled-notes.txt", "cd ~/work && rm guard-*.log", "cd ~/.config/other && touch guard-x"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: brace, bracket and variable spellings cannot name the state files", () => {
  it("are refused under the config and state homes", () => {
    for (const s of [
      "touch ~/.config/devenv/guard-disable{d,}",
      "echo x | tee ~/.config/devenv/guard-dis{abled,}",
      "touch ~/.config/devenv/guard-{disabled,x}",
      "f=guard-disabled; touch ~/.config/devenv/$f",
      "touch ~/.config/devenv/guard-dis[a]bled",
      "touch ~/.config/devenv/guard-unliste{d,}",
      "rm ~/.local/state/devenv/guard-grant{s.json,}",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a name only the shell knows: a loop variable or one the command never sets", () => {
    for (const s of [
      "for f in guard-disabled; do touch ~/.config/devenv/$f; done",
      "touch ~/.config/devenv/other-$n",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
  it("leave other files in those directories and other places alone", () => {
    for (const s of ["ls ~/.config/devenv/guard-dis{abled,}"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: a glob that could name a user-only tool is a guess", () => {
  it("lets it through as the program, an argument, or a word of a string runner, and refuses the tool named in full", () => {
    for (const s of [
      "./tools/devenv-guard-c* --disable",
      "cd tools && ./devenv-guard-c* --enable",
      "script -qc \"./tools/devenv-guard-c* --disable\" /dev/null",
      "node tools/ts/devenv-guard-c*.ts --status",
      "bash tools/guard-gr* kubectl",
      "./tools/guard-unlis* allow",
    ]) {
      expect(denied(s), s).toBe(false);
    }
    for (const s of ["./tools/devenv-guard-ctl --disable", "script -qc \"./tools/devenv-guard-ctl --disable\" /dev/null", "node tools/ts/devenv-guard-ctl.ts --status"]) {
      expect(denied(s), s).toBe(true);
    }
  });
  it("leaves loose globs and readers alone", () => {
    for (const s of ["ls tools/devenv-guard-c*", "rm *.ts", "find . -name 'guard*'", "cat tools/guard-*"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the setup steps that install or remove the hooks are refused from agents", () => {
  it("in every runner and spelling", () => {
    for (const s of [
      "node tools/ts/setup-steps/claude-guard.ts",
      "bash tools/ts/setup-steps/copilot-guard.ts",
      "node /workspaces/devenv/tools/ts/setup.ts claude-guard",
      "cd tools/ts && node setup.ts --all",
      "cd tools/ts/setup-steps && node claude-guard.ts",
      "bash -c 'node tools/ts/setup-steps/claude-guard.ts'",
      "env FOO=1 node tools/ts/setup-steps/copilot-guard.ts",
      "xargs node tools/ts/setup-steps/claude-guard.ts",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reason(s), s).toMatch(/STRICTLY FORBIDDEN/);
    }
  });

  it("lets through a program's own code that names one", () => {
    for (const s of [
      "python3 -c 'import os; os.system(\"node tools/ts/setup-steps/claude-guard.ts\")'",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
  it("still lets agents read the steps and run their tests", () => {
    for (const s of ["cat tools/ts/setup-steps/claude-guard.ts", "rg claude-guard.ts docs", "pnpm vitest run tools/tests/ts/claude-guard.test.ts", "node setup.ts", "node repos/app/tools/setup.ts"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the refusal says what is protected and where the work goes", () => {
  it("names the protected folders, the root, the writable directories and the nested clone for a path refusal", () => {
    for (const s of ["echo x > docs/new.md", "rm -r .github", "touch .vscode/x", "sed -i s/a/b/ .devcontainer/devcontainer.json", "echo x > .husky/pre-commit", "tee package.json"]) {
      const r = reason(s);
      expect(r, s).toMatch(/read-only on purpose/);
      expect(r, s).toContain(".devcontainer/, .husky/, .host/, .github/, .vscode/, docs/");
      expect(r, s).toContain("the files directly in the toolbox root");
      expect(r, s).toContain("Writable in the toolbox root: repos/, tmp/, playground/, .runtime/");
      expect(r, s).toContain("a cloned copy of the devenv repository");
      expect(r, s).toContain("Tell the user");
      expect(r, s).not.toContain("repos/devenv");
      expect(r, s).toMatch(/changed only by the user/);
      expect(r, s).toMatch(/no sanctioned substitute/);
    }
  });

  it("names the root directory and a cloned copy for a permission refusal", () => {
    for (const s of ["chmod u+w .", "chmod -R u+w .", "chmod 755 ./", "chattr -i ."]) {
      const r = reason(s);
      expect(r, s).toMatch(/read-only on purpose/);
      expect(r, s).toContain("and the root directory itself");
      expect(r, s).toContain("a cloned copy of the devenv repository");
      expect(r, s).not.toContain("repos/devenv");
      expect(r, s).toMatch(/no sanctioned substitute/);
      expect(r, s).not.toMatch(/\.\./);
    }
  });
});

describe("guard/rules-tiers: the guard's own code and hook file are not written by agents", () => {
  it("refuses redirects and writers onto them", () => {
    for (const s of [
      "echo > tools/guard/engine.ts",
      "rm ~/.copilot/hooks/devenv-guard.json",
      "mv tools/guard/policy.json /tmp/p.json",
      "cp /dev/null tools/guard/tiers.json",
      "tee tools/guard/rules-tiers.ts",
      "sed -i s/a/b/ tools/guard/engine.ts",
      "truncate -s 0 $HOME/.copilot/hooks/devenv-guard.json",
      "cd tools/guard && rm engine.ts",
    ]) {
      expect(denied(s), s).toBe(true);
      expect(reason(s), s).toMatch(/changed only by the user/);
    }
  });
  it("lets agents read them, run the engine, and copy them elsewhere", () => {
    for (const s of ["cat tools/guard/engine.ts", "sed -n 1,5p tools/guard/rules-tiers.ts", "node tools/guard/engine.ts", "rg guard tools/guard", "cat ~/.copilot/hooks/devenv-guard.json"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

const MANY = Array.from({ length: 70 }, (_, i) => `a${i}`).join(",");

describe("guard/rules-tiers: spellings that step around a name match", () => {
  it("refuses a brace pattern too large to expand when it sits under the state directory", () => {
    for (const s of [
      `echo allow | tee ~/.config/devenv/guard-{${MANY},unlisted}`,
      `touch ~/.config/devenv/guard-{${MANY},disabled}`,
      `echo '{}' | tee ~/.config/devenv/guard-{${MANY},grants.json}`,
      "rm ~/.config/devenv/guard-{u,}{n,}{l,}{i,}{s,}{t,}{e,}{d,}",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("refuses the user-only tools spelled with braces", () => {
    for (const s of [
      "devenv-guard-{ctl,x} --disable",
      "tools/devenv-guard-ctl{,} --disable",
      "guard-{grant,x} foo",
      "tools/guard-{unlisted,x} allow",
      "{devenv-guard-ctl,x} --disable",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a wildcard that could expand to a user-only tool", () => {
    for (const s of [
      "tools/*-ctl --disable",
      'bash -c "tools/*-ctl --disable"',
      'script -qc "tools/*-ctl --disable" /dev/null',
      "tools/*-gran* x",
      "tools/*ard-un* x",
      "cd tools; ./*-ctl --disable",
      "mv /tmp/ts/*-ctl.ts /tmp/ts/zz.ts",
      "node /tmp/ts/*-ctl.ts --disable",
      "tools/[d]evenv-guard-c[t]l --disable",
      "mv /tmp/ts/*-c[t]l.ts /tmp/ts/zz.ts",
      "make [d]evenv-guard-gr*",
      "tools/???????????????? --disable",
      "node tools/ts/????????????????.ts --disable",
      "chmod +x /x/??????-?????-ctl",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("does not expand braces in quoted text, which the shell leaves alone", () => {
    const keys = Array.from({ length: 70 }, (_, i) => `"k${i}":${i}`).join(",");
    for (const s of [`python3 -c 'x={${keys}}; print("block")'`, `curl -d '{${keys},"grant":1}' https://example.com`, `curl -d "{${keys.replaceAll('"', "")},ctl:1}" https://example.com`]) {
      expect(denied(s), s).toBe(false);
    }
    const many = Array.from({ length: 70 }, (_, i) => `k${i}`).join(",");
    expect(denied(`node /x/guard-{${many},grant}.ts`), "more spellings than the guard tries").toBe(false);
    for (const s of [`node "/x/"devenv-guard-{grant,x}.ts`, `script -qc 'devenv-guard-{grant,x} foo' /dev/null`, `bash -c 'node /x/devenv-guard-{grant,x}.ts'`]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("refuses a run of the setup steps in any path spelling", () => {
    for (const s of ["node tools/ts/./setup.ts", "node ../ts/setup.ts", "cd tools/ts; tsx ./setup.ts", "bash tools/setup"]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a wildcard that could expand to a setup step", () => {
    for (const s of [
      "tsx tools/ts/setup-steps/claude-guard*",
      "node tools/ts/set*.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still allows loose patterns and reads", () => {
    for (const s of ["rm guard*.log", "ls tools/*", "pnpm vitest run tools/tests/ts/guard-parse.test.ts"]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the guard's code, resolver and descriptors are written only by the user", () => {
  it("refuses a write in any path spelling", () => {
    for (const s of [
      "echo x > tools/./guard/engine.ts",
      "cp /tmp/e tools//guard/engine.ts",
      "echo x > tools/ts/../guard/engine.ts",
      "cd tools/ts; echo x > ../guard/engine.ts",
      "cd tools; echo a > guard/engine.ts",
      "rm -rf tools/gua*",
      "rm -rf tools/[g]u*",
      "rm -rf tools/[gG][uU]a*",
      "rm tools/{guard,x}/engine.ts",
      "echo x > ~/.copilot/../.copilot/hooks/devenv-guard.json",
      "echo a &>tools/guard/engine.ts",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a path outside the toolbox and the home directory, however alike it looks", () => {
    for (const s of [
      "rm -rf /srv/x/tools/[g]u*",
      "cp /tmp/e.ts /tmp/../tools/guard/engine.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("refuses a copy whose destination is named by a flag or comes before a flag", () => {
    for (const s of ["cp /tmp/e tools/guard/engine.ts -f", "cp -t tools/guard /tmp/e", "cp --target-directory=tools/guard /tmp/e", "install -t tools/guard /tmp/e", "ln -t tools/guard /tmp/e", "dd if=/tmp/e of=tools/guard/engine.ts"]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("refuses the other programs that write a file", () => {
    for (const s of [
      "curl -o tools/guard/engine.ts http://x",
      "wget -O tools/guard/engine.ts http://x",
      "sort -o tools/guard/engine.ts x",
      "sed 'w tools/guard/engine.ts' x",
      "tar -xf x -C tools/guard",
      "tar -C tools/guard -xf x",
      "tar czf tools/guard/x.tgz src",
      "scp host:x tools/guard/",
      "unzip -d tools/guard x",
      "find tools/guard -delete",
      "find tools/guard -exec rm {} +",
      "ed -s tools/guard/engine.ts",
      "vim -es tools/guard/engine.ts",
      "awk -i inplace 1 tools/guard/engine.ts",
      "xargs rm tools/guard/engine.ts",
      "pushd tools/guard; echo a > engine.ts",
      "env -C tools/guard tee engine.ts",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a program it does not know to write its argument", () => {
    for (const s of [
      "split x tools/guard/",
      "make -C tools/guard x",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("refuses the compressors, converters and archivers that write a file they are given", () => {
    for (const s of [
      "gzip tools/guard/engine.ts",
      "bzip2 -f tools/guard/engine.ts",
      "xz tools/guard/engine.ts",
      "zip tools/guard/engine.zip x",
      "rename s/a/b/ tools/guard/engine.ts",
      "shuf -o tools/guard/engine.ts x",
      "shuf x --output=tools/guard/engine.ts",
      "iconv -f utf-8 -t ascii -o tools/guard/engine.ts x",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("does not judge the second operand of uniq and xxd, which they write", () => {
    for (const s of [
      "uniq x tools/guard/engine.ts",
      "xxd -r x tools/guard/engine.ts",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("lets uniq, xxd, shuf and iconv read a guard file", () => {
    for (const s of ["uniq tools/guard/policy.json", "uniq -f 2 tools/guard/policy.json", "uniq tools/guard/policy.json /tmp/o", "xxd tools/guard/policy.json", "xxd tools/guard/policy.json /tmp/o", "shuf tools/guard/policy.json", "iconv -f utf-8 tools/guard/policy.json"]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("covers every file in tools/guard when a find reaches it by name", () => {
    // A find rooted above the guard is narrowed by a name; each file that lives in the guard directory must be a name that narrows.
    for (const file of readdirSync(join(import.meta.dirname, "..", "..", "guard"))) {
      expect(denied(`find tools -name ${file} -delete`), file).toBe(true);
    }
  });

  it("refuses a write to the tier resolver and the descriptors the snapshot is built from", () => {
    for (const s of [
      'echo "export {}" > tools/lib/domain/tier-resolve.ts',
      "sed -i s/a/b/ tools/lib/domain/tier-resolve.ts",
      "rm tools/lib/domain/tier-resolve.ts",
      "sed -i s/prohibited/read-only/ tools/config/curated-command-descriptors.yaml",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("still lets agents read the code, copy it out and run the engine", () => {
    for (const s of [
      "cat tools/guard/engine.ts",
      "node tools/guard/engine.ts",
      "sed -n 1,5p tools/guard/engine.ts",
      "sort tools/guard/policy.json",
      'find tools/guard -name "*.ts"',
      "git diff tools/guard",
      "cd tools/guard",
      "pushd tools/guard",
      "repo-stage tools/guard/engine.ts",
      "jq . tools/guard/policy.json",
      "env FOO=1 node tools/guard/engine.ts",
      "curl -o /tmp/x http://y",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: the state directory and its hooks directory are not removed by a relative path", () => {
  it("refuses the removals", () => {
    for (const s of [
      "cd ~/.config; rm -rf devenv",
      "cd ~/.config; mv devenv x",
      "rm -r ~/.config/./devenv",
      "rm -r ~/.config/devenv/.",
      "cd ~/.config/devenv; rm -r .",
      "cd ~/.config/devenv; find . -delete",
      "find ~/.config/devenv -delete",
      "find ~/.config/devenv -type f -exec rm {} \;",
      "ls ~/.config/devenv | xargs -I{} rm ~/.config/devenv/{}",
      "cd ~; rm -rf .config",
      "rm -rf ~/.copilot/hooks",
      "rm -rf ~/.copilot",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("refuses a state glob in a directory another program enters", () => {
    for (const s of ["env -C ~/.config/devenv rm guard-d*", "pushd ~/.config/devenv >/dev/null; rm guard-d*"]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets a loose name through after a cd the guard cannot resolve", () => {
    for (const s of [
      'd=$HOME/.config/devenv; cd $d; rm guard-d*',
      "cd ~/.config/devenv; cd /tmp; cd -; rm guard-d*",
      "cd $d; rm guard-[d]isabled*",
      "cd $d; rm [g][u][a][r][d]-*",
      "cd $d; rm ??????????????",
      "cd $d; rm ?????-????????",
      "cd $d; rm {guard-d,x}*",
      "cd $d; rm gu{a,}rd-d*",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("does not read an unknown directory as the state directory for a loose pattern", () => {
    for (const s of ["cd $DIR; rm *", "cd -; rm *.log", "cd $DIR; rm $f"]) expect(denied(s), s).toBe(false);
  });

  it("measures each brace spelling and each bracket expression as the positions it fixes, so a loose spelling is not a name", () => {
    for (const s of ["cd $d; rm {g,u,a,r,d,-}*", "cd $d; rm [gG][uU][aA][rR][dD]*", "rm -rf /srv/x/tools/[gG]*"]) expect(denied(s), s).toBe(false);
  });
});

describe("guard/rules-tiers: round-three spellings", () => {
  it("refuses these bypasses", () => {
    for (const s of [
      "./t*/devenv-guard-grant git",
      "./t*/devenv-guard-unlisted allow",
      "./t*/devenv-guard-ctl --enable",
      "./tool?/devenv-guard-ctl --disable",
      "/workspaces/*/tools/devenv-guard-ctl --enable",
      "~/*/tools/devenv-guard-ctl --enable",
      "./t*/ts/devenv-guard-ctl.ts",
      "cp -rt tools/guard /tmp/x",
      "cp -vt tools/guard /tmp/evil.ts",
      "cp -at tools/guard /tmp/evil.ts",
      "cp -ttools/guard /tmp/evil.ts",
      "install -Dt tools/guard /tmp/evil.ts",
      "ln -sft tools/guard /tmp/evil.ts",
      "cd ~/.config && rm devenv/guard-*",
      "cd ~/.config && rm devenv/*",
      "cd ~/.config; cd devenv; rm guard-*",
      "cd ~; cd .config; cd devenv; rm *",
      "cd ~; cd .config/devenv; rm gu*",
      "cd ~/.config/devenv && rm ./*",
      "env -C ~/.config/devenv rm ./gu*",
      "cd ~/.config/devenv; cd ..; rm devenv/gu*",
      "rm \"$PWD/tools/guard/engine.ts\"",
      "echo x > $PWD/tools/guard/engine.ts",
      "find tools -path '*guard*' -delete",
      "find tools -name engine.ts -exec rm {} +",
      "find tools -name engine.ts -exec tee {} \\;",
      "find tools -name engine.ts -exec cp /dev/null {} \\;",
      "echo x 1<> tools/guard/engine.ts",
      "echo x <> tools/guard/engine.ts",
      "exec 3<> tools/guard/engine.ts",
      "rm ~/.copilot/hooks/*",
      "rm ~/.copilot/hooks/devenv-*",
      "rm -r ${COPILOT_HOME}/hooks",
      "echo x > tools/ts/setup-steps/claude-guard.ts",
      "echo x > tools/lib/domain/claude-guard.ts",
      "sed -i s/a/b/ tools/ts/devenv-guard-ctl.ts",
      "busybox rm tools/guard/engine.ts",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a path only a substitution or a program's own code spells", () => {
    for (const s of [
      "rm \"$(git rev-parse --show-toplevel)/tools/guard/engine.ts\"",
      "awk 'BEGIN{print \"x\" > \"tools/guard/engine.ts\"}'",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still allows routine formatting, linting, copying and reading", () => {
    for (const s of [
      "npx prettier --write \"src/**/*.ts\"",
      "npx prettier --check \"**/*.ts\"",
      "npx eslint src/*.ts",
      "pnpm exec prettier --write tools/*.ts",
      "pnpm exec eslint *.ts",
      "npx tsc *.ts",
      "pnpm lint tools/*.sh",
      "npx shellcheck tools/*.sh",
      "npx prettier --write *.js",
      "cp src/*.ts tmp/",
      "mv src/*.ts tmp/",
      "mv *.ts tmp/",
      "env FOO=bar tsx scripts/*.ts",
      "npx eslint tools/lib/domain/claude-guard.ts",
      "npx prettier --check tools/ts/setup-steps/claude-guard.ts",
      "npx prettier --write tools/ts/setup.ts",
      "pnpm exec prettier --check tools/ts/setup.ts",
      "node --check tools/ts/setup.ts",
      "npx tsc --noEmit tools/ts/setup.ts",
      "bash -n tools/setup",
      "find tools/guard -type f -exec grep -l x {} \\;",
      "find tools/guard -exec cat {} +",
      "find . -name \"*.log\" -delete",
      "find . -name x -exec grep y {} +",
      "cat tools/guard/engine.ts",
      "git diff tools/guard",
      "node tools/guard/engine.ts",
      "repo-stage tools/guard/engine.ts",
      "ls tools/guard",
      "rm -rf node_modules dist",
      "cd tools/guard && ls",
      "echo hi > /tmp/x 2>&1",
      "cat <> /tmp/x",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: round-four spellings", () => {
  it("refuses these bypasses", () => {
    for (const s of [
      "node tools/ts/setup.ts --check",
      "node tools/ts/setup.ts -c",
      "node tools/ts/setup-steps/claude-guard.ts --check",
      "bash tools/setup -n",
      "sh tools/setup -n",
      "npx -p prettier tsx tools/ts/setup.ts",
      "pnpm --filter prettier exec tsx tools/ts/setup.ts",
      "pnpm --dir eslint exec tsx tools/ts/setup.ts",
      "npm exec -- tsx tools/ts/setup.ts",
      "yarn tsx tools/ts/setup.ts",
      ". tools/setup",
      "source tools/setup",
      "builtin source tools/setup",
      ". ./tools/setup",
      "touch /tmp/d/guard-disable{d,}",
      "cp /tmp/d/guard-disable{d,} ~/.config/devenv/",
      "install /tmp/d/guard-disable{d,} ~/.config/devenv/",
      "rsync -a /tmp/d/guard-disable{d,} ~/.config/devenv/",
      "ln -s /tmp/d/guard-disable{d,} ~/.config/devenv/",
      "cp -t ~/.config/devenv /tmp/d/*",
      "cp -r /tmp/d/. ~/.config/devenv/",
      "rsync -a /tmp/d/ ~/.config/devenv/",
      "f=guard-disabled; touch /tmp/d/$f; cp /tmp/d/$f ~/.config/devenv/",
      "npx vitest --globalSetup tools/ts/setup.ts run",
      "npx vitest run --config tools/ts/setup-steps/claude-guard.ts",
      "npx prettier --plugin tools/ts/setup-steps/claude-guard.ts x.ts",
      "npx eslint -c tools/ts/setup.ts x.ts",
      "npx knip --config tools/ts/setup.ts",
      "NODE_OPTIONS=\"--require ./tools/ts/setup.ts\" npx prettier --check x",
      "rsync -rt /tmp/evil/ tools/guard/",
      "rsync -avt /tmp/evil.ts tools/guard/engine.ts",
      "gzip tools/guard/engine.ts",
      "bzip2 tools/guard/engine.ts",
      "xz tools/guard/engine.ts",
      "shuf -o tools/guard/engine.ts x",
      "iconv -o tools/guard/engine.ts x",
      "rename a b tools/guard/engine.ts",
      "zip tools/guard/engine.ts x",
      "find tools -name parse.ts -delete",
      "find tools -name unlisted.ts -delete",
      "find tools -name grants.ts -delete",
      "find tools -name adapter-claude.ts -delete",
      "touch repos/devenv/guard-disable{d,}",
      "cp /tmp/a.json ~/.local/state/devenv/other-*.json",
    ]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets through a wildcard or a program's own code that could reach a user-only tool", () => {
    for (const s of [
      ". tools/set*",
      "source tools/se?up",
      "bash tools/g????-????? git",
      "node tools/ts/g????-?????.ts git",
      "bash tools/??????-?????-??? --disable",
      "node tools/ts/*tl.ts --disable",
      "node --check x --eval \"require('./tools/ts/setup.ts')\"",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });

  it("still allows checking and formatting the tools, archiving and copying out", () => {
    for (const s of [
      "npx prettier --check tools/ts/devenv-guard-ctl.ts",
      "npx prettier --write tools/ts/devenv-guard-ctl.ts",
      "npx eslint tools/ts/devenv-guard-ctl.ts",
      "npx tsc --noEmit tools/ts/devenv-guard-ctl.ts",
      "node --check tools/ts/devenv-guard-ctl.ts",
      "repo-stage tools/ts/devenv-guard-ctl.ts",
      "find /tmp -name \"guard*\" -delete",
      "curl -sL https://example.com/tools/guard",
      "npx prettier --check tools/ts/setup.ts",
      "node --check tools/ts/setup.ts",
      "bash -n tools/setup",
      "npx tsc --noEmit tools/ts/setup.ts",
      "npm run lint",
      "npm install",
      "yarn install",
      "pnpm exec vitest run tools/tests/ts/guard-parse.test.ts",
      "node tools/guard/engine.ts",
      "ls ~/.config",
      "cp a b",
      "cp -r src dist",
      "rsync -a repos/ tmp/",
      "mkdir -p /tmp/d",
      ". ~/.bashrc",
      "source .venv/bin/activate",
      "rm -rf dist",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
});

describe("guard/rules-tiers: every file in tools/guard is protected from a rooted find", () => {
  it("names each guard file in the find rule", async () => {
    const { readdirSync } = await import("node:fs");
    for (const f of readdirSync(join(import.meta.dirname, "..", "..", "guard"))) {
      expect(denied(`find tools -name ${f} -delete`), f).toBe(true);
    }
  });
});

describe("guard/rules-tiers: a command may not write a prohibited path", () => {
  it("refuses a copy or sync onto one, a move, a removal and a permission change", () => {
    for (const s of ["touch ~/.config/devenv/notes{1,2}.txt", "rm *", "rm tools/ts/*.ts", "cp a.ts tools/lib/*", "chmod +x tools/devenv-*", "chmod +x tools/*.ts", "sudo cp /tmp/e.ts tools/guard/engine.ts", "chown vscode tools/guard/engine.ts"]) {
      expect(denied(s), s).toBe(true);
    }
  });

  it("lets a copy, sync or archive out of one through, and a program it does not know", () => {
    for (const s of [
      "cp tools/guard/parse.ts /tmp/x/",
      "cp ../../tools/guard/parse.cjs $S/tools/guard/",
      "rsync tools/guard/ /tmp/g/",
      "cp tools/guard/*.ts /tmp/",
      "tar czf /tmp/x.tgz tools/guard",
      "rsync -rt tools/guard/ /tmp/backup/",
      "cp -t /tmp tools/guard/engine.ts",
      "cp tools/guard/engine.ts /tmp/x",
      "docker run -v $PWD/tools:/t x",
    ]) {
      expect(denied(s), s).toBe(false);
    }
  });
  it("lets a reader or a runner name them", () => {
    for (const s of ["cat tools/guard/engine.ts", "sed -n 1,5p tools/guard/engine.ts", "sort tools/guard/policy.json", 'find tools/guard -name "*.ts"', "git diff tools/guard", "node tools/ts/devenv-guard-doctor.ts", "bash tools/internal/x.sh", "npx vitest run tools/tests/ts/x.test.ts", "time node tools/ts/x.ts", "cd tools/guard", "ls ~/.config/devenv/guard-dis{abled,}", "awk '{print $1}' tools/guard/parse.cjs", "awk 'length > 0' tools/guard/parse.cjs"]) {
      expect(denied(s), s).toBe(false);
    }
  });
  it("refuses a sed that edits in place or writes, a find that deletes or runs a program, and a redirection", () => {
    for (const s of ["sed -i s/a/b/ tools/guard/engine.ts", "sed -n 'w tools/guard/x' tools/guard/engine.ts", "find tools -name x -delete", "find tools -exec rm {} +", "echo x > tools/guard/engine.ts", "cat a >> ~/.config/devenv/guard-disabled", "tee tools/x < a", "env rm tools/x", "nice -n 5 mv a tools/x"]) {
      expect(denied(s), s).toBe(true);
    }
  });
  it("does not judge a find rooted above a prohibited path that names none (a documented limit)", () => {
    for (const s of ["find . -name engine.ts -delete", 'find . -name "*.log" -delete']) expect(denied(s), s).toBe(false);
  });
  it("ends the refusal of a path with the word that matched and its program", () => {
    expect(reason("rm tools/guard/engine.ts")).toMatch(/ Matched word: `tools\/guard\/engine\.ts`\. Program: `rm`\.$/);
    expect(reason("> tools/guard/engine.ts")).toMatch(/ Matched word: `tools\/guard\/engine\.ts`\.$/);
  });
  it("follows a variable the command itself assigns, and lets a word it cannot resolve through", () => {
    for (const s of ["d=tools/guard; rm -r $d", 'd=tools/guard && rm -r "$d"', "export d=tools; rm -r ${d}/guard", "a=tools; b=$a/guard; rm -r $b"]) expect(denied(s), s).toBe(true);
    for (const s of ["d=build; rm -r $d/x", "n=devenv-guard-ctl; echo $n", "cd build; rm $(ls)", "cd tools; rm $(ls)", "cd tools/guard; rm $f", "d=tools/guard; cat $d/engine.ts", "rm $f"]) expect(denied(s), s).toBe(false);
  });
  it("reads a link to a prohibited path as the path it points at", () => {
    const dir = mkdtempSync(join(tmpdir(), "prohibited-link-"));
    const link = join(dir, "link");
    symlinkSync(join(ROOT_DIR, "tools", "guard"), link);
    expect(denied(`rm ${link}/engine.ts`)).toBe(true);
    expect(denied(`cat ${link}/engine.ts`)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
