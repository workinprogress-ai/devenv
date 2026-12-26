// markdown-plan-commit-table: the section made from the commit: bullets, where it
// stands, what --print leaves alone, and that an approval does not depend on it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolScript } from "./harness/index.ts";
import { planApproval } from "../../lib/domain/agents/approval.ts";
import { planCommits, withCommitSection } from "../../lib/domain/plan.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const PLAN = `<!-- DEVENV_ARTIFACT_V1
doc_id: dv1:acme/app:issue-7:plan:plan-issue-7-001
target_repos: acme/app
commit_alignment: commit-aligned
-->

# Export

## Phase TOC

| Phase | Focus |
|---|---|
| Phase 1 | CSV |

## Phases

### Phase 1 — CSV

- [x] **1.1 [S] Write rows**
- [ ] **1.2 [S] Quote cells**
  - commit: \`feat(export): write rows as CSV\` (unit: 1.1–1.2)
  - Additional context: the parser reads \`a | b\`
- [ ] **1.3 [S] Separator**
  - commit: \`feat(export): choose "," or "|"\`

### Phase 2 — Cleanup

- [ ] **2.1 [S] Tidy**
  - commit: docs: describe the export (unit: 1.4, 2.1)
- [ ] **2.2 [S] Look again**
  - commit:
`;

const TABLE = `| # | Title | Tasks |
| --- | --- | --- |
| 1 | \`feat(export): write rows as CSV\` | 1.1–1.2 |
| 2 | \`feat(export): choose "," or "\\|"\` | 1.3 |
| 3 | \`docs: describe the export\` | 1.4, 2.1 |`;

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plan-commits-"));
  file = join(dir, "Plan-issue-7-001.md");
  writeFileSync(file, PLAN);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (): string => readFileSync(file, "utf8");
function run(...args: string[]): { status: number | null; stdout: string; all: string } {
  const r = spawnSync("node", [toolScript("markdown-plan-commit-table"), ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, all: r.stdout + r.stderr };
}

describe("markdown-plan-commit-table", () => {
  it("writes the table after the phase table, and a second run changes nothing", () => {
    expect(run(file).status).toBe(0);
    const once = read();
    expect(once).toContain(TABLE);
    expect(once.indexOf("## Phase TOC")).toBeLessThan(once.indexOf("## Commits"));
    expect(once.indexOf("## Commits")).toBeLessThan(once.indexOf("## Phases"));
    expect(run(file).all).toContain("unchanged");
    expect(read()).toBe(once);
  });

  it("--print shows the table and leaves the file alone", () => {
    const r = run(file, "--print");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(TABLE);
    expect(read()).toBe(PLAN);
  });

  it("a changed bullet replaces the section and nothing else", () => {
    run(file);
    writeFileSync(file, read().replace("commit: docs: describe", "commit: fix: describe"));
    run(file);
    expect(read()).toBe(withCommitSection(PLAN.replace("commit: docs: describe", "commit: fix: describe")));
    expect(read().match(/^## Commits$/gm)).toHaveLength(1);
  });

  it("a commit-free plan has no table, and loses one that is left over", () => {
    run(file);
    writeFileSync(file, read().replace("commit_alignment: commit-aligned", "commit_alignment: commit-free"));
    const r = run(file);
    expect(r.status).toBe(0);
    expect(r.all).toContain("not commit-aligned");
    expect(read()).toBe(PLAN.replace("commit_alignment: commit-aligned", "commit_alignment: commit-free"));
  });

  it("takes an example in a code block for no part of the plan, and never deletes a line it did not write", () => {
    const example = "```markdown\n## Phase TOC\n\n## Commits\n\n- [ ] **9.9 [S] Example**\n  - commit: `feat: example`\n```\n";
    const plan = PLAN.replace("- [ ] **1.2 [S]", `${example}\n- [ ] **1.2 [S]`);
    writeFileSync(file, plan);
    run(file);
    expect(read()).toContain(TABLE);
    expect(read()).not.toContain("| 4 |");
    const own = "Words of somebody.\n\n### Phase 0 — More\n\n- [ ] **0.1 [S] Task**\n";
    writeFileSync(file, read().replace(`${TABLE}\n\n`, `${TABLE}\n\n${own}\n`).replace("commit: `feat(export): write rows", "commit: `feat(export): print rows"));
    run(file);
    expect(read()).toContain("| 1 | `feat(export): print rows as CSV` |");
    const lines = read().split("\n");
    for (const line of [...plan.replace("write rows", "print rows").split("\n"), ...own.split("\n")]) expect(lines).toContain(line);
  });

  it("keeps a table that somebody wrote there, and reads on after inline code at the start of a line", () => {
    writeFileSync(file, PLAN.replace("## Phases", "## Commits\n\n| own | table |\n| --- | --- |\n\n## Phases").replace("  - Additional context", "```code``` is run\n  - Additional context"));
    run(file);
    run(file);
    expect(read()).toContain(TABLE);
    expect(read()).toContain("| own | table |");
    expect(read().match(/^## Commits$/gm)).toHaveLength(1);
  });

  it("a missing file or a second argument is a usage error", () => {
    expect(run(join(dir, "none.md")).status).toBe(2);
    expect(run().status).toBe(2);
    expect(run(file, "other.md").status).toBe(2);
    expect(read()).toBe(PLAN);
  });
});

describe("the section in the plan", () => {
  it("does not change the approval, and adds no commits of its own", () => {
    const withTable = withCommitSection(PLAN);
    const agenda = "1-2 unattended | sync: off";
    expect(planApproval(PLAN, agenda).ok).toBe(true);
    expect(planApproval(withTable, agenda)).toEqual(planApproval(PLAN, agenda));
    expect(planCommits(withTable)).toEqual(planCommits(PLAN));
  });

  it("keeps the line endings, and stands before the phases when there is no phase table", () => {
    const crlf = withCommitSection(PLAN.replaceAll("\n", "\r\n"));
    expect(crlf.replaceAll("\r\n", "\n")).toBe(withCommitSection(PLAN));
    expect(crlf.replaceAll("\r\n", "")).not.toContain("\n");
    const noToc = withCommitSection(PLAN.replace(/## Phase TOC[\s\S]*?(?=## Phases)/, ""));
    expect(noToc.indexOf("## Commits")).toBeLessThan(noToc.indexOf("## Phases"));
  });
});
