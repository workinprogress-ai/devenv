// Unit tests for ui/kube-mutation.ts — the namespace and confirmation steps shared by the mutating
// kube-* tools. process.exit is replaced by a throw so a refusal can be asserted without ending the
// test process; the prompt and the namespace resolver are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as KubeModule from "../../lib/domain/kube/kube.ts";

const prompts = vi.hoisted(() => ({ confirm: vi.fn<(o: { message: string; fallback: boolean }) => Promise<boolean>>() }));
const kube = vi.hoisted(() => ({ resolveNamespace: vi.fn() }));
vi.mock("../../lib/ui/prompts.ts", () => prompts);
vi.mock("../../lib/domain/kube/kube.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof KubeModule>()),
  resolveNamespace: kube.resolveNamespace,
}));

import { confirmMutationOrExit, resolveNamespaceOrExit, resolveOneOrExit } from "../../lib/ui/kube-mutation.ts";

class Exit extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`exit ${status}`);
    this.status = status;
  }
}

const CHANGE = "roll back deployment 'web' in namespace prod (context c)";
let stdout: string[];
let stderr: string[];
const ttyBefore = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const outTtyBefore = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

/** Terminal on stdin; stdout follows unless `out` says otherwise (a piped stdout). */
function setTty(value: boolean, out: boolean = value): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: out, configurable: true });
}

beforeEach(() => {
  stdout = [];
  stderr = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void stdout.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void stderr.push(a.join(" ")));
  // logError writes to process.stderr directly, not through console.error.
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  }) as never);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Exit(code ?? 0);
  }) as never);
  prompts.confirm.mockReset();
  kube.resolveNamespace.mockReset();
  delete process.env.YES;
  delete process.env.FORCE_YES;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (ttyBefore) Object.defineProperty(process.stdin, "isTTY", ttyBefore);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (outTtyBefore) Object.defineProperty(process.stdout, "isTTY", outTtyBefore);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
});

describe("ui/kube-mutation: confirmMutationOrExit", () => {
  it("--yes confirms without prompting and prints one confirmed line", async () => {
    await confirmMutationOrExit({ change: CHANGE, assumeYes: true });
    expect(stdout).toEqual([`confirmed: --yes ${CHANGE}`]);
    expect(prompts.confirm).not.toHaveBeenCalled();
  });

  it("YES=1 and FORCE_YES=1 confirm silently without prompting", async () => {
    for (const name of ["YES", "FORCE_YES"]) {
      process.env[name] = "1";
      await confirmMutationOrExit({ change: CHANGE, assumeYes: false });
      delete process.env[name];
    }
    expect(prompts.confirm).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
  });

  it.each(["0", "true", "yes", ""])("YES=%j is not a confirmation: the prompt still decides", async (value) => {
    process.env.YES = value;
    setTty(false);
    prompts.confirm.mockResolvedValue(false);
    await expect(confirmMutationOrExit({ change: CHANGE, assumeYes: false })).rejects.toMatchObject({ status: 2 });
    expect(prompts.confirm).toHaveBeenCalledTimes(1);
  });

  it("a refusal never lets the caller continue", async () => {
    prompts.confirm.mockResolvedValue(false);
    for (const tty of [false, true]) {
      setTty(tty);
      let continued = false;
      await confirmMutationOrExit({ change: CHANGE, assumeYes: false }).then(
        () => {
          continued = true;
        },
        () => undefined,
      );
      expect(continued, `tty=${tty}`).toBe(false);
    }
  });

  it("prints the preview lines before the confirmation line", async () => {
    await confirmMutationOrExit({ change: CHANGE, assumeYes: true, preview: ["- replicas: 1", "+ replicas: 3"] });
    expect(stdout).toEqual(["- replicas: 1", "+ replicas: 3", `confirmed: --yes ${CHANGE}`]);
  });

  it("an answered prompt returns and the prompt names the change", async () => {
    prompts.confirm.mockResolvedValue(true);
    await confirmMutationOrExit({ change: CHANGE, assumeYes: false });
    expect(prompts.confirm).toHaveBeenCalledWith({ message: `Proceed to ${CHANGE}?`, fallback: false });
  });

  it("with no terminal and no --yes it refuses with exit 2 and names --yes", async () => {
    setTty(false);
    prompts.confirm.mockResolvedValue(false);
    await expect(confirmMutationOrExit({ change: CHANGE, assumeYes: false })).rejects.toMatchObject({ status: 2 });
    expect(stderr.join("\n")).toContain("use --yes for the sanctioned non-interactive confirm");
    expect(stderr.join("\n")).toContain(CHANGE);
  });

  it("a terminal on stdin with output piped never prompted, so it refuses with exit 2", async () => {
    setTty(true, false);
    prompts.confirm.mockResolvedValue(false);
    await expect(confirmMutationOrExit({ change: CHANGE, assumeYes: false })).rejects.toMatchObject({ status: 2 });
    expect(stdout).not.toContain("Aborted.");
  });

  it("a declined prompt on a terminal exits 130 and says Aborted", async () => {
    setTty(true);
    prompts.confirm.mockResolvedValue(false);
    await expect(confirmMutationOrExit({ change: CHANGE, assumeYes: false })).rejects.toMatchObject({ status: 130 });
    expect(stdout).toContain("Aborted.");
  });

  it("the preview is shown even when the confirmation is then refused", async () => {
    setTty(false);
    prompts.confirm.mockResolvedValue(false);
    await expect(
      confirmMutationOrExit({ change: CHANGE, assumeYes: false, preview: ["will change X"] }),
    ).rejects.toBeInstanceOf(Exit);
    expect(stdout).toContain("will change X");
  });
});

describe("ui/kube-mutation: resolveNamespaceOrExit", () => {
  it("returns the resolved namespace", () => {
    kube.resolveNamespace.mockReturnValue({ kind: "resolved", ns: "prod" });
    expect(resolveNamespaceOrExit("pro")).toBe("prod");
    expect(kube.resolveNamespace).toHaveBeenCalledWith("pro");
  });

  it("an unreachable cluster exits 1 with the resolver's message", () => {
    kube.resolveNamespace.mockReturnValue({ kind: "unreachable", message: "Could not list namespaces" });
    expect(() => resolveNamespaceOrExit("")).toThrow(expect.objectContaining({ status: 1 }));
    expect(stderr.join("\n")).toContain("Could not list namespaces");
  });

  it("an ambiguous fragment exits 1 and lists the matches", () => {
    kube.resolveNamespace.mockReturnValue({ kind: "ambiguous", candidate: "pr", matches: ["prod", "preprod"] });
    expect(() => resolveNamespaceOrExit("pr")).toThrow(expect.objectContaining({ status: 1 }));
    expect(stderr.join("\n")).toContain("Namespace 'pr' is ambiguous — matches: prod preprod");
  });

  it("a fragment that matches nothing exits 1 and lists what exists", () => {
    kube.resolveNamespace.mockReturnValue({ kind: "no-match", candidate: "zzz", available: ["a", "b"] });
    expect(() => resolveNamespaceOrExit("zzz")).toThrow(expect.objectContaining({ status: 1 }));
    expect(stderr.join("\n")).toContain("No namespace matches 'zzz' — available: a b");
  });
});

describe("ui/kube-mutation: resolveOneOrExit", () => {
  it("returns the one match", () => {
    expect(resolveOneOrExit(() => ["node-a"], { filter: "a" })).toBe("node-a");
  });

  it("no match exits 2 with the reason", () => {
    expect(() => resolveOneOrExit(() => [], { filter: "zz" })).toThrow(expect.objectContaining({ status: 2 }));
    expect(stderr.join("\n")).toContain("zz");
  });

  it("a listing that fails exits 2", () => {
    const failing = (): string[] => {
      throw new Error("kubectl get nodes failed");
    };
    expect(() => resolveOneOrExit(failing, { filter: "a" })).toThrow(expect.objectContaining({ status: 2 }));
    expect(stderr.join("\n")).toContain("kubectl get nodes failed");
  });

  it("several matches exit 3 and list them", () => {
    expect(() => resolveOneOrExit(() => ["node-a", "node-b"], { filter: "node" })).toThrow(expect.objectContaining({ status: 3 }));
    expect(stderr.join("\n")).toContain("matches 2 resources");
    expect(stderr.join("\n")).toContain("node-b");
  });
});
