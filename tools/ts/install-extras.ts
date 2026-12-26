// install-extras — pick an "extra" from .devcontainer/install-extras and run
// it: fzf picker (clack select on a TTY; numbered
// fallback otherwise), filter with auto-run on a single match, multi via -m,
// and --durable to also register each successfully installed extra in the user
// custom bootstrap so it is installed again whenever the container is rebuilt.
// An extra declares whether it can run durable in its own header ("# durable: yes").

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags } from "../lib/core/cli.ts";
import { selfRoot } from "../lib/core/self-root.ts";
import { userCustomBootstrap } from "../lib/core/user-custom.ts";
import { siblingInvocation } from "../lib/core/sibling.ts";
import { select, multiSelect } from "../lib/ui/prompts.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";

assertNodeFloor();

let multi = false;
let durable = false;
let extrasDir = "";
let filter = "";
try {
  const cli = toolCli({
    name: "install-extras",
    version: "1.0.0",
    argv: process.argv.slice(2),
    noDryRun: true,
    options: {
      multi: { type: "boolean", short: "m", default: false },
      durable: { type: "boolean", default: false },
      dir: { type: "string" },
    },
  });
  if (cli.common.help) {
    console.log(`Usage: install-extras [-m|--multi] [--durable] [--dir <extras-dir>] [filter]

Pick an "extra" from .devcontainer/install-extras and run it: picker on a
TTY (multi via -m), numbered fallback otherwise; a filter with a single
match auto-runs.

--durable also registers every extra that installed successfully in
.runtime/user-custom/user-custom-bootstrap.sh (via devenv-add-custom-bootstrap), so it
is installed again on every container rebuild. Re-running adds no duplicate.
An extra with a folder of the same name (doctl.sh, doctl/) has the files in it
copied to tools/custom/ after it installs, which makes them commands.

Each extra declares whether it can run durable in its header ("# durable: yes"
or "# durable: no — <reason>"); a selection containing one that cannot, or that
declares nothing, is refused before anything is installed.

Options:
${usageCommonFlags({ noDryRun: true, noDevenv: true })}
  -m, --multi             Multi-select mode
  --durable               Re-install the chosen extras on every container bootstrap
  --dir <extras-dir>      Extras directory (default: $DEVENV_ROOT/.devcontainer/install-extras)`);
    process.exit(0);
  }
  multi = cli.values.multi === true;
  durable = cli.values.durable === true;
  extrasDir = typeof cli.values.dir === "string" ? cli.values.dir : "";
  filter = cli.positionals[0] ?? "";
} catch (err) {
  console.error(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}

// The checkout root: the documented DEVENV_ROOT override, else this tool's own checkout.
const devenvRoot = process.env.DEVENV_ROOT ?? selfRoot(import.meta.url);
if (durable && extrasDir !== "") {
  // A custom directory is machine-specific: the recorded bootstrap entry would not find it later.
  console.error("❌ --durable cannot be combined with --dir: the bootstrap entry resolves extras from the default directory.");
  process.exit(EXIT_MISUSE);
}
if (extrasDir === "") extrasDir = join(devenvRoot, ".devcontainer", "install-extras");

if (!existsSync(extrasDir) || !statSync(extrasDir).isDirectory()) {
  console.error(`❌ Extras directory not found: ${extrasDir}`);
  process.exit(1);
}

// Candidates: *.sh or executable files.
const files = readdirSync(extrasDir)
  .map((e) => join(extrasDir, e))
  .filter((f) => {
    const st = statSync(f, { throwIfNoEntry: false });
    if (!st?.isFile()) return false;
    return f.endsWith(".sh") || (st.mode & 0o111) !== 0;
  })
  .sort();
if (files.length === 0) {
  console.error(`❌ No extras found in ${extrasDir}`);
  process.exit(1);
}

// Menu: NAME (label) with the full path as value; optional filter.
let candidates = files;
if (filter !== "") {
  candidates = files.filter((f) => basename(f).toLowerCase().includes(filter.toLowerCase()));
  if (candidates.length === 0) {
    console.error("No selection.");
    process.exit(1);
  }
}

const chosen: string[] = [];
if (filter !== "" && candidates.length === 1) {
  chosen.push(candidates[0] as string);
} else {
  const options = candidates.map((f) => ({ value: f, label: basename(f) }));
  if (multi) {
    const picked = await multiSelect({ message: "Install extra > ", options, fallback: [] });
    if (picked.length === 0) { console.log("No selection."); process.exit(1); }
    chosen.push(...picked);
  } else {
    const picked = await select({ message: "Install extra > ", options, fallback: "" });
    if (picked === "") { console.log("No selection."); process.exit(1); }
    chosen.push(picked);
  }
}

// An extra declares in its first lines whether it can run durable: "# durable: yes" or
// "# durable: no — <reason>". A script that declares nothing is treated as unable.
function durableDeclaration(script: string): { durable: boolean; reason: string } {
  for (const line of readFileSync(script, "utf8").split("\n").slice(0, 15)) {
    const m = /^#\s*durable:\s*(yes|no)\b\s*(?:[—–-]+\s*(.*))?$/.exec(line);
    if (m) return { durable: m[1] === "yes", reason: m[2] ?? "" };
  }
  return { durable: false, reason: 'it does not declare durable support (add "# durable: yes" or "# durable: no — <reason>" near the top)' };
}

if (durable) {
  const refused = chosen.map((f) => ({ f, d: durableDeclaration(f) })).filter((x) => !x.d.durable);
  if (refused.length > 0) {
    for (const { f, d } of refused) {
      console.error(`❌ --durable is not supported for ${basename(f)}${d.reason !== "" ? `: ${d.reason}` : ""}.`);
    }
    console.error("Nothing was installed. Run it without --durable, or deselect it.");
    process.exit(EXIT_MISUSE);
  }
}

// The line a durable extra leaves in user-custom-bootstrap.sh. The script's full file name makes
// the filter match exact, so a bootstrap run never opens a menu. The runner is addressed through
// DEVENV_TOOLS because the bootstrap stage exports it but does not put tools/ on PATH; the
// ${DEVENV_TOOLS:-} form keeps an unset variable from aborting the hook (it runs under set -u).
// A failing extra only warns: the setup step aborts the whole bootstrap when the hook fails.
function durableEntry(script: string): string {
  const name = basename(script);
  return `"\${DEVENV_TOOLS:-}/install-extras" ${name} || echo "WARN: durable extra ${name} failed" >&2`;
}

// Registers the entry once through devenv-add-custom-bootstrap; returns false on failure.
function registerDurable(script: string): boolean {
  const entry = durableEntry(script);
  const bootstrap = userCustomBootstrap(devenvRoot);
  if (existsSync(bootstrap) && readFileSync(bootstrap, "utf8").split("\n").includes(entry)) {
    console.log(`• Already registered for bootstrap: ${basename(script)}`);
    return true;
  }
  const add = siblingInvocation("devenv-add-custom-bootstrap", [entry]);
  const r = spawnSync(add.command, add.args, {
    stdio: "inherit",
    env: { ...process.env, DEVENV_ROOT: devenvRoot },
  });
  if (r.status !== 0) {
    console.error(`❌ Could not register ${basename(script)} for bootstrap`);
    return false;
  }
  return true;
}

// An extra can ship commands of its own in a folder named after it (doctl.sh -> doctl/). After a
// successful install they are copied to tools/custom/ and get their tools/ entries.
function installCommands(script: string): boolean {
  const source = script.replace(/\.sh$/, "");
  if (source === script || !statSync(source, { throwIfNoEntry: false })?.isDirectory()) return true;
  const target = join(devenvRoot, "tools", "custom");
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source)) {
    copyFileSync(join(source, name), join(target, name));
    chmodSync(join(target, name), 0o755);
    console.log(`• Installed command file: tools/custom/${name}`);
  }
  const sync = spawnSync("bash", [join(devenvRoot, ".devcontainer", "entry-stubs-sync.sh")], { stdio: "inherit" });
  if (sync.status !== 0) {
    console.error(`❌ Could not create the command entries for ${basename(script)}`);
    return false;
  }
  return true;
}

// Extras call devenv tools and freshly installed ~/.local/bin programs by name, but the bootstrap
// stage has neither folder on PATH. Appended, so nothing already on PATH is shadowed.
const extraPath = [process.env.PATH, join(devenvRoot, "tools"), join(homedir(), ".local", "bin")].filter(Boolean).join(delimiter);

// Execute selections in order.
let exitCode = 0;
for (const script of chosen) {
  console.log(`• Running: ${basename(script)}`);
  const r = spawnSync("bash", [script], { stdio: "inherit", env: { ...process.env, PATH: extraPath } });
  if (r.status !== 0) {
    console.error(`❌ Script exited with code ${r.status}: ${script}`);
    exitCode = r.status ?? 1;
  } else if (!installCommands(script) || (durable && !registerDurable(script))) {
    exitCode = exitCode || 1;
  }
}
process.exit(exitCode);
