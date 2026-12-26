// vscode-window.ts — open a session in a tab of the VS Code window on a folder.
// Everything here that knows VS Code rests on things it does not document: the
// lock files that the Claude Code extension writes, the command socket of a
// window, the text of its status and the titles in it. An update can break any
// of them, so every step can fail, and the caller then says how to do it by hand.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "../../core/logging.ts";

/** The extension host of a window: the process that runs its extensions in this container. */
interface Host {
  pid: string;
  /** The socket on which the window takes commands. */
  socket: string;
  /** The TCP ports it listens on. */
  ports: Set<number>;
  /** VS Code's own command line, which works in any shell when it is given the socket. */
  cli: string;
}

/** A host that answered, so that a window is connected to it, with the status it gave. */
interface Window {
  host: Host;
  status: string;
}

export interface TabLimits {
  /** Until a new window is ready. */
  windowMs: number;
  /** For an answer to one request. */
  requestMs: number;
  /** Until the title of the window shows its folder. */
  titleMs: number;
  pollMs: number;
}

const LIMITS: TabLimits = { windowMs: 90_000, requestMs: 10_000, titleMs: 5_000, pollMs: 500 };

/**
 * opened      VS Code has handled the link
 * unanswered  the link was sent, and VS Code has not answered; it can be showing a question
 * failed      no link was sent, or VS Code refused it; `why` says what did not work
 */
export type TabResult = { outcome: "opened" | "unanswered" } | { outcome: "failed"; why: string; windowFound: boolean };

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/**
 * The extension hosts that run now and use this configuration of Claude Code. A
 * closed window leaves its socket and its lock file behind, so only what a running
 * process holds counts.
 */
function hosts(): Host[] {
  const listening = new Map<string, number>();
  for (const line of `${read("/proc/net/tcp")}\n${read("/proc/net/tcp6")}`.split("\n")) {
    const c = line.trim().split(/\s+/);
    if (c[3] === "0A") listening.set(c[9]!, parseInt(c[1]!.split(":").pop()!, 16));
  }
  const sockets = new Map<string, string>();
  for (const line of read("/proc/net/unix").split("\n")) {
    const m = /^(?:\S+\s+){6}(\d+)\s+(\/.*\/vscode-ipc-[^/]*\.sock)$/.exec(line);
    if (m) sockets.set(m[1]!, m[2]!);
  }
  const config = process.env["CLAUDE_CONFIG_DIR"] ?? "";
  return list("/proc").flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    const command = read(`/proc/${pid}/cmdline`).split("\0");
    if (!command.includes("--type=extensionHost")) return [];
    const own = read(`/proc/${pid}/environ`).split("\0").find((e) => e.startsWith("CLAUDE_CONFIG_DIR="));
    if ((own?.slice("CLAUDE_CONFIG_DIR=".length) ?? "") !== config) return [];
    const host: Host = { pid, socket: "", ports: new Set(), cli: join(dirname(command[0]!), "bin", "remote-cli", "code") };
    for (const fd of list(`/proc/${pid}/fd`)) {
      let inode: string | undefined;
      try {
        inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1];
      } catch {
        continue; // closed meanwhile
      }
      if (inode === undefined) continue;
      if (listening.has(inode)) host.ports.add(listening.get(inode)!);
      host.socket = sockets.get(inode) ?? host.socket;
    }
    return host.socket === "" ? [] : [host];
  });
}

/** The hosts of windows on a folder: a lock file names the folder, and the port in its name belongs to the host. */
function hostsOn(folder: string): Host[] {
  const dir = join(process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "ide");
  const ports = list(dir).filter((f) => {
    if (!/^\d+\.lock$/.test(f)) return false;
    try {
      const { workspaceFolders: folders } = JSON.parse(readFileSync(join(dir, f), "utf8")) as { workspaceFolders?: unknown };
      return Array.isArray(folders) && folders.some((w) => typeof w === "string" && real(w) === real(folder));
    } catch {
      return false;
    }
  }).map((f) => parseInt(f, 10));
  return ports.length === 0 ? [] : hosts().filter((h) => ports.some((p) => h.ports.has(p)));
}

/** Send one request to a window. Null when it has not answered in time; the request itself stays open, because VS Code can still be busy with it. */
function ask(host: Host, body: object, limitMs: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), limitMs);
    const over = (settle: () => void): void => {
      clearTimeout(timer);
      settle();
    };
    const req = request({ socketPath: host.socket, path: "/", method: "POST", headers: { "content-type": "application/json", accept: "application/json" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => { text += d; });
      res.on("error", (e) => over(() => reject(e)));
      res.on("end", () => over(() => (res.statusCode === 200 ? resolve(text) : reject(new Error(`VS Code answered with status ${res.statusCode}: ${text.slice(0, 200)}`)))));
    });
    req.on("error", (e) => over(() => reject(e)));
    req.end(JSON.stringify(body));
  });
}

/** The status of the VS Code that a host belongs to; null when no window is connected to it any more. */
async function statusOf(host: Host, limitMs: number): Promise<string | null> {
  try {
    const answer = await ask(host, { type: "status" }, limitMs);
    if (answer === null) return null;
    const status: unknown = JSON.parse(answer);
    return typeof status === "string" ? status : null;
  } catch {
    return null;
  }
}

/** A host outlives a lost connection for hours, so the first one that answers counts. */
async function firstConnected(candidates: Host[], limitMs: number): Promise<Window | null> {
  for (const host of candidates) {
    const status = await statusOf(host, limitMs);
    if (status !== null) return { host, status };
  }
  return null;
}

/**
 * The windows in a status whose title has the folder name as a whole part, as in
 * "window [11] (notes.md - my-app [Dev Container: x] - Visual Studio Code)". A window
 * of this container always names the connection after the folder, which tells the
 * folder from a tab with the same name.
 */
export function windowsNamed(status: string, name: string): number[] {
  const escaped = name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const part = new RegExp(`(?:^|\\s[-—]\\s)(?:● )?${escaped} \\[`);
  return [...status.matchAll(/window \[(\d+)\] \((.*)\)\s*$/gm)].filter(([, , title]) => part.test(title!)).map(([, id]) => Number(id));
}

/** Run a `code` command with a folder. Its exit status is no proof of a window, so nothing is returned. */
function runCode(cli: string, folder: string, env: NodeJS.ProcessEnv, limitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const p = spawn(cli, [folder], { stdio: "ignore", env: { ...process.env, ...env }, timeout: limitMs });
    p.once("error", () => resolve());
    p.once("close", () => resolve());
  });
}

/**
 * Bring the window on a folder to the front, or open one, and send it a link. The
 * link is sent once, and only to a window that is certain: in any other window it
 * would start an empty session.
 * @param link makes the link for the window with this number.
 * @param progress is told when a new window has to open, which takes a while.
 */
export async function openTab(folder: string, link: (window: number) => string, progress: (line: string) => void = () => undefined, limits: TabLimits = LIMITS): Promise<TabResult> {
  let windowFound = false;
  const failed = (why: string): TabResult => ({ outcome: "failed", why, windowFound });
  try {
    const open = (through: Host): Promise<void> => runCode(through.cli, folder, { VSCODE_IPC_HOOK_CLI: through.socket }, limits.requestMs);
    let window = await firstConnected(hostsOn(folder), limits.requestMs);
    if (window !== null) await open(window.host);
    else {
      const any = await firstConnected(hosts(), limits.requestMs);
      if (any === null) {
        await runCode("code", folder, {}, limits.requestMs);
        return failed("no VS Code window that is connected to this container was found");
      }
      progress(`VS Code opens a window on ${folder}. This takes about half a minute.`);
      const deadline = Date.now() + limits.windowMs;
      // One without a connection was on the folder before; asking it again each time would only cost time.
      const before = new Set(hostsOn(folder).map((h) => h.pid));
      await open(any.host);
      while ((window = await firstConnected(hostsOn(folder).filter((h) => !before.has(h.pid)), limits.requestMs)) === null) {
        if (Date.now() >= deadline) return failed(`no window on the repo was ready within ${Math.round(limits.windowMs / 1000)} seconds`);
        await sleep(limits.pollMs);
      }
    }
    windowFound = true;

    const name = basename(folder);
    const titled = Date.now() + limits.titleMs;
    let numbers = windowsNamed(window.status, name);
    while (numbers.length === 0 && Date.now() < titled) {
      await sleep(limits.pollMs);
      numbers = windowsNamed((await statusOf(window.host, limits.requestMs)) ?? "", name);
    }
    if (numbers.length !== 1) return failed(numbers.length === 0 ? `no window has "${name}" as the folder in its title` : `${numbers.length} windows have "${name}" in their title, so the right one is not certain`);
    const answer = await ask(window.host, { type: "openExternal", uris: [link(numbers[0]!)] }, limits.requestMs);
    return { outcome: answer === null ? "unanswered" : "opened" };
  } catch (e) {
    return failed(errorMessage(e));
  }
}
