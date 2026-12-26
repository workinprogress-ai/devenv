// harness/vscode-stub.ts — stand-ins for VS Code windows: real processes that look
// like the extension host of a window, each with a lock file, a port and a command
// socket of its own, and a `code` command. The configuration folder of the test is
// in their environment. The tools look only at hosts with their own folder, so
// they see these and never a window on the developer's screen.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export interface VscodeStub {
  /** Start the host of a window on a folder and wait until it is ready. */
  window(folder: string): Promise<void>;
  /** What the windows say about themselves: one title per window, with its number. */
  titles(...titles: [number, string][]): void;
  /** Title of a window on a folder, as VS Code writes it by default. */
  title(folder: string): string;
  /** `code` opens a window on its folder from now on; before that it does nothing and still ends with 0. */
  codeOpens(): void;
  /** What a window does with a link: handle it (the start), leave it open, or refuse it. */
  links(how: "handled" | "unanswered" | "refused"): void;
  /** The links that were sent, each as "<socket> <link>". */
  sent(): string[];
  /** The calls of `code`, each as "<socket> <folder>". */
  codeCalls(): string[];
  /** End the processes; the files of the windows stay, as they do in VS Code. */
  close(): Promise<void>;
}

const HOST = `
const fs = require("fs"), http = require("http"), net = require("net"), path = require("path");
const [dir, folder] = process.argv.slice(3);
const at = (n) => path.join(dir, n), text = (n) => fs.existsSync(at(n)) ? fs.readFileSync(at(n), "utf8") : "";
const socket = at("vscode-ipc-" + process.pid + ".sock");
fs.appendFileSync(at("pids"), process.pid + "\\n");
http.createServer((req, res) => {
  let s = "";
  req.on("data", (d) => (s += d)).on("end", () => {
    const body = JSON.parse(s), links = text("links");
    if (body.type === "status") return res.end(JSON.stringify(text("status")));
    fs.appendFileSync(at("sent"), path.basename(socket) + " " + body.uris.join(" ") + "\\n");
    if (links === "refused") { res.statusCode = 500; return res.end("no"); }
    if (links !== "unanswered") res.end("null");
  });
}).listen(socket, () => {
  const port = net.createServer().listen(0, "127.0.0.1", () => {
    const ide = path.join(process.env.CLAUDE_CONFIG_DIR, "ide");
    fs.mkdirSync(ide, { recursive: true });
    fs.writeFileSync(path.join(ide, port.address().port + ".lock"), JSON.stringify({ workspaceFolders: [folder] }));
    fs.appendFileSync(at("ready"), folder + "\\n");
  });
});
`;

const CODE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const root = path.join(__dirname, "..", ".."), dir = path.dirname(root), folder = process.argv[2];
fs.appendFileSync(path.join(dir, "code-calls"), path.basename(process.env.VSCODE_IPC_HOOK_CLI || "-") + " " + folder + "\\n");
if (fs.existsSync(path.join(dir, "code-opens"))) spawn(process.execPath, [path.join(root, "host.cjs"), "--type=extensionHost", dir, folder], { argv0: path.join(root, "node"), detached: true, stdio: "ignore" }).unref();
`;

/** @param config the CLAUDE_CONFIG_DIR of the tools under test. */
export function vscodeStub(parent: string, config: string): VscodeStub {
  const dir = join(parent, "vscode");
  const root = join(dir, "server");
  mkdirSync(join(root, "bin", "remote-cli"), { recursive: true });
  writeFileSync(join(root, "host.cjs"), HOST);
  writeFileSync(join(root, "bin", "remote-cli", "code"), CODE, { mode: 0o755 });
  const lines = (name: string): string[] => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").split("\n").filter((l) => l !== "") : []);
  const until = async (what: () => boolean): Promise<void> => {
    for (const deadline = Date.now() + 10_000; !what(); ) {
      if (Date.now() > deadline) throw new Error("the stand-in for VS Code did not get there within 10 s");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const runs = (pid: string): boolean => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  return {
    async window(folder) {
      const before = lines("ready").length;
      spawn(process.execPath, [join(root, "host.cjs"), "--type=extensionHost", dir, folder], { argv0: join(root, "node"), detached: true, stdio: "ignore", env: { ...process.env, CLAUDE_CONFIG_DIR: config } }).unref();
      await until(() => lines("ready").length > before);
    },
    titles: (...titles) => writeFileSync(join(dir, "status"), ["Version: x", ...titles.map(([n, t]) => `    0\t  1234\t  5678\twindow [${n}] (${t})`), "    0\t  1\t  2\textension-host [3]"].join("\n")),
    title: (folder) => `notes.md - ${basename(folder)} [Dev Container: x @ unix:///run/x.sock] - Visual Studio Code`,
    codeOpens: () => writeFileSync(join(dir, "code-opens"), ""),
    links: (how) => writeFileSync(join(dir, "links"), how),
    sent: () => lines("sent"),
    codeCalls: () => lines("code-calls"),
    async close() {
      const pids = lines("pids");
      for (const pid of pids) if (runs(pid)) process.kill(Number(pid), "SIGKILL");
      await until(() => !pids.some(runs));
      rmSync(join(dir, "pids"), { force: true });
    },
  };
}
