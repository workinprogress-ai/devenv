// Opening a link in the VS Code window on a folder, against stand-ins for the windows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTab, windowsNamed, type TabLimits, type TabResult } from "../../lib/domain/agents/vscode-window.ts";
import { vscodeStub, type VscodeStub } from "./harness/vscode-stub.ts";

const LIMITS: TabLimits = { windowMs: 8_000, requestMs: 1_000, titleMs: 300, pollMs: 50 };

describe("windowsNamed", () => {
  const line = (n: number, title: string): string => `    0\t170292018401\t 44108\twindow [${n}] (${title})`;
  it("takes the folder name only as a whole part of the title, before the connection", () => {
    const status = [
      line(1, "a.ts - app [Dev Container: x (y)] - Visual Studio Code"),
      line(2, "a.ts - app.web [Dev Container: x] - Visual Studio Code"),
      line(3, "a.ts - my app [Dev Container: x] - Visual Studio Code"),
      line(4, "app - web [Dev Container: x] - Visual Studio Code"),
      line(5, "app [Dev Container: x] - Visual Studio Code"),
      line(6, "● a.ts — app [Dev Container: x] — Visual Studio Code"),
      "    0\t1\t 49762\t       window",
      "    0\t1\t 51101\textension-host [3]",
    ].join("\n");
    expect(windowsNamed(status, "app")).toEqual([1, 5, 6]);
    expect(windowsNamed(status, "app.web")).toEqual([2]);
    expect(windowsNamed(status, "appxweb")).toEqual([]);
    expect(windowsNamed(line(7, "c++ [SSH: x] - Visual Studio Code"), "c++")).toEqual([7]);
    expect(windowsNamed("", "app")).toEqual([]);
  });
});

describe("openTab", () => {
  let dir: string;
  let repo: string;
  let other: string;
  let code: VscodeStub;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vscode-"));
    [repo, other] = [join(dir, "app"), join(dir, "web")];
    for (const d of [repo, other]) mkdirSync(d);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "config"));
    // Without a window the tool falls back to `code` from PATH, which must never be the real one.
    vi.stubEnv("PATH", dir);
    code = vscodeStub(dir, join(dir, "config"));
  });
  afterEach(async () => {
    await code.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  /** `code` in the stand-in is a script for node, which has to be on PATH there. */
  const tab = (folder = repo, progress?: (l: string) => void): Promise<TabResult> => openTab(folder, (n) => `link?windowId=${n}`, progress, LIMITS);
  const withNode = (): void => void vi.stubEnv("PATH", `${dir}:${join(process.execPath, "..")}`);

  it("brings the open window to the front and sends the link to it, once", async () => {
    withNode();
    await code.window(other);
    await code.window(repo);
    code.titles([4, code.title(other)], [11, code.title(repo)]);
    const said: string[] = [];
    expect(await tab(repo, (l) => said.push(l))).toEqual({ outcome: "opened" });
    expect(code.sent()).toEqual([expect.stringMatching(/ link\?windowId=11$/)]);
    expect(code.codeCalls()).toEqual([`${code.sent()[0]!.split(" ")[0]} ${repo}`]);
    expect(said).toEqual([]);
    symlinkSync(repo, join(dir, "linked"));
    // The window has its folder under another spelling, and its title has the name used there.
    expect(await tab(join(dir, "linked"))).toMatchObject({ outcome: "failed", windowFound: true });
  });

  it("opens a window through any other one, waits until it is ready, and says so", async () => {
    withNode();
    await code.window(other);
    code.titles([4, code.title(other)], [12, code.title(repo)]);
    code.codeOpens();
    const said: string[] = [];
    expect(await tab(repo, (l) => said.push(l))).toEqual({ outcome: "opened" });
    expect(said).toEqual([expect.stringMatching(/opens a window on .*app\. This takes/)]);
    const [through] = code.codeCalls()[0]!.split(" ");
    expect(code.sent()).toEqual([expect.stringMatching(/ link\?windowId=12$/)]);
    expect(code.sent()[0]!.split(" ")[0]).not.toBe(through);
  });

  it("counts a window as opened only when it is there, although `code` ends with 0", async () => {
    withNode();
    await code.window(other);
    code.titles([4, code.title(other)]);
    const r = await openTab(repo, String, undefined, { ...LIMITS, windowMs: 400 });
    expect(r).toEqual({ outcome: "failed", why: expect.stringMatching(/no window on the repo was ready/) as string, windowFound: false });
    expect(code.codeCalls()).toHaveLength(1);
    expect(code.sent()).toEqual([]);
  });

  it("sends nothing when two windows have the name, or none has it", async () => {
    withNode();
    await code.window(repo);
    code.titles([4, code.title(repo)], [5, code.title(repo)]);
    expect(await tab()).toMatchObject({ outcome: "failed", why: expect.stringMatching(/2 windows have "app"/) as string, windowFound: true });
    code.titles([4, code.title(join(dir, "app-web"))]);
    expect(await tab()).toMatchObject({ outcome: "failed", why: expect.stringMatching(/no window has "app"/) as string });
    expect(code.sent()).toEqual([]);
  });

  it("ignores the files of a closed window", async () => {
    await code.window(repo);
    code.titles([4, code.title(repo)]);
    await code.close();
    expect(existsSync(join(dir, "config", "ide"))).toBe(true);
    expect(await tab()).toEqual({ outcome: "failed", why: expect.stringMatching(/no VS Code window that is connected/) as string, windowFound: false });
    expect(code.sent()).toEqual([]);
  });

  it("tells a link without an answer from one that was refused, and sends neither again", async () => {
    withNode();
    await code.window(repo);
    code.titles([4, code.title(repo)]);
    code.links("unanswered");
    expect(await tab()).toEqual({ outcome: "unanswered" });
    expect(code.sent()).toHaveLength(1);
    code.links("refused");
    expect(await tab()).toMatchObject({ outcome: "failed", why: expect.stringMatching(/status 500: no/) as string, windowFound: true });
    expect(code.sent()).toHaveLength(2);
  });

  it("sees no window that belongs to another configuration of Claude Code", async () => {
    await code.window(repo);
    code.titles([4, code.title(repo)]);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "another"));
    expect(await tab()).toMatchObject({ outcome: "failed", windowFound: false });
    expect(code.sent()).toEqual([]);
  });
});
