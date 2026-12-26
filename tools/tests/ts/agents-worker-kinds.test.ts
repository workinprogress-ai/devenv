// worker-kinds parser: the registry's "Worker kinds" table is the single source
// for how a skill runs as a worker; malformed rows are reported, and a skill
// that is not listed gets the most careful rules.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWorkerKinds, workerKindFor, UNLISTED_WORKER_KIND } from "../../lib/domain/agents/worker-kinds.ts";

const TABLE = [
  "# Registry",
  "",
  "## Worker kinds",
  "",
  "| Skill | User | Changes | Bulk | Result and where it goes |",
  "| --- | --- | --- | --- | --- |",
  "| `/devenv-plan` | attended | documents | yes | Plan on the ticket |",
  "| `/devenv-delegate` | unattended | code | yes | Changes in the repo | uncommitted |",
  "| `/devenv-chat` | attended | documents | no | Nothing |",
  "",
  "## Chains",
  "| `/devenv-ghost` | attended | code | yes | outside the section |",
].join("\n");

describe("parseWorkerKinds", () => {
  it("reads user, changes, bulk and result per skill", () => {
    const t = parseWorkerKinds(TABLE);
    expect(t.found).toBe(true);
    expect(t.errors).toEqual([]);
    expect(t.kinds.get("devenv-plan")).toEqual({ attended: true, changesCode: false, bulk: true, result: "Plan on the ticket" });
    expect(t.kinds.get("devenv-delegate")?.attended).toBe(false);
    expect(t.kinds.get("devenv-chat")?.bulk).toBe(false);
  });

  it("keeps a pipe inside the result text", () => {
    expect(parseWorkerKinds(TABLE).kinds.get("devenv-delegate")?.result).toBe("Changes in the repo | uncommitted");
  });

  it("stops at the next section", () => {
    expect(parseWorkerKinds(TABLE).kinds.has("devenv-ghost")).toBe(false);
  });

  it("reports a missing section as not found, without errors", () => {
    const t = parseWorkerKinds("# Registry\n| `/devenv-plan` | x | x | x |\n");
    expect(t.found).toBe(false);
    expect(t.kinds.size).toBe(0);
  });

  it("reports unknown values and leaves the skill out", () => {
    const t = parseWorkerKinds("## Worker kinds\n| `/devenv-plan` | sometimes | docs | maybe | x |\n");
    expect(t.errors).toHaveLength(3);
    expect(t.errors[0]).toContain("devenv-plan");
    expect(t.kinds.has("devenv-plan")).toBe(false);
  });

  it("reports a skill without a result", () => {
    const t = parseWorkerKinds("## Worker kinds\n| `/devenv-plan` | attended | documents | yes |  |\n");
    expect(t.errors).toEqual(["devenv-plan: the result and where it goes are missing"]);
  });

  it("reports a short row and a duplicate", () => {
    const t = parseWorkerKinds(
      "## Worker kinds\n| `/devenv-plan` | attended | documents |\n| `/devenv-pair` | attended | code | yes | a |\n| `/devenv-pair` | attended | code | yes | b |\n",
    );
    expect(t.errors.some((e) => e.includes("expected 5 cells"))).toBe(true);
    expect(t.errors.some((e) => e.includes("more than once"))).toBe(true);
  });
});

describe("workerKindFor", () => {
  const t = parseWorkerKinds(TABLE);
  it("accepts the directory name, the short name and the slash form", () => {
    expect(workerKindFor(t, "devenv-plan").attended).toBe(true);
    expect(workerKindFor(t, "delegate").attended).toBe(false);
    expect(workerKindFor(t, "/devenv-chat").bulk).toBe(false);
  });
  it("treats a skill that is not listed as attended and code-changing", () => {
    expect(workerKindFor(t, "devenv-new")).toEqual(UNLISTED_WORKER_KIND);
    expect(UNLISTED_WORKER_KIND).toMatchObject({ attended: true, changesCode: true, bulk: false });
  });
});

describe("the committed registry", () => {
  it("parses without errors and classifies the skills an orchestrator starts most", () => {
    const text = readFileSync(join(__dirname, "../../../copilot/skills/devenv-help/references/skills-registry.md"), "utf8");
    const t = parseWorkerKinds(text);
    expect(t.found).toBe(true);
    expect(t.errors).toEqual([]);
    for (const s of ["delegate", "commit", "open-pr"]) expect(workerKindFor(t, s)).toMatchObject({ attended: false, changesCode: true });
    for (const s of ["groom", "plan"]) expect(workerKindFor(t, s)).toMatchObject({ attended: true, changesCode: false });
    expect(workerKindFor(t, "pair")).toMatchObject({ attended: true, changesCode: true });
    for (const s of ["review", "audit"]) expect(workerKindFor(t, s)).toMatchObject({ attended: false, changesCode: false });
    // Blueprints and specifications are files tracked in a repo.
    for (const s of ["create-blueprint", "refine-blueprint", "write-specifications", "refine-specifications"]) expect(workerKindFor(t, s)).toMatchObject({ attended: true, changesCode: true });
    // What is not meant for bulk work never runs without the user.
    for (const [name, kind] of t.kinds) if (!kind.bulk) expect(kind.attended, name).toBe(true);
  });
});
