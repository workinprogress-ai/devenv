// Tests for repo-create's template_repo stamping: the stamp value resolution
// (instance → type's template; template type → own name; no template → "")
// and the update-config.json writer (writes the stamp, preserves the file
// shape, skips without error when there is nothing to stamp, and refuses
// malformed config files instead of overwriting them).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RepoTypesConfigSchema, resolveTemplateStamp, stampTemplateRepo } from "../../lib/domain/repos/types.ts";

let repoDir: string;

beforeEach(() => {
  repoDir = mkdtempSync(join(tmpdir(), "stamp-"));
});

afterEach(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

// A config with an agent type (template: template.agent), a tool type
// (template: template.tool), a template type (isTemplate: true, no template),
// and a plain type (no template) — the four stamping cases.
const config = RepoTypesConfigSchema.parse({
  types: {
    agent: { naming_pattern: "^agent\\.", template: "template.agent" },
    tool: { naming_pattern: "^tool\\.", template: "template.tool" },
    template: { naming_pattern: "^template\\.", isTemplate: true, template: null },
    plain: { naming_pattern: "^plain\\." },
  },
});

function writeUpdateConfig(repo: string, templateRepo: string): string {
  const dir = join(repoDir, ".repo");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "update-config.json");
  writeFileSync(path, `${JSON.stringify({ template_repo: templateRepo }, null, 4)}\n`);
  return path;
}

describe("resolveTemplateStamp", () => {
  it("instances resolve to their type's template", () => {
    expect(resolveTemplateStamp("agent.ops", "agent", config)).toBe("template.agent");
    expect(resolveTemplateStamp("tool.srs", "tool", config)).toBe("template.tool");
  });

  it("the template type self-stamps to the repo's own name", () => {
    expect(resolveTemplateStamp("template.agent", "template", config)).toBe("template.agent");
    expect(resolveTemplateStamp("template.config", "template", config)).toBe("template.config");
  });

  it("a type without a template resolves to empty (nothing to stamp)", () => {
    expect(resolveTemplateStamp("plain.thing", "plain", config)).toBe("");
  });

  it("an unknown type resolves to empty", () => {
    expect(resolveTemplateStamp("x.y", "missing", config)).toBe("");
  });
});

describe("stampTemplateRepo", () => {
  it("stamps an instance clone to its type's template", () => {
    const path = writeUpdateConfig("agent.ops", "template.tool");
    const wrote = stampTemplateRepo(repoDir, "agent.ops", "agent", config);
    expect(wrote).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ template_repo: "template.agent" }, null, 4)}\n`);
  });

  it("stamps a template-type clone to its own name", () => {
    const path = writeUpdateConfig("template.agent", "template.tool");
    const wrote = stampTemplateRepo(repoDir, "template.agent", "template", config);
    expect(wrote).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ template_repo: "template.agent" }, null, 4)}\n`);
  });

  it("is a no-op when the stamp is already correct", () => {
    writeUpdateConfig("tool.srs", "template.tool");
    expect(stampTemplateRepo(repoDir, "tool.srs", "tool", config)).toBe(false);
    expect(readFileSync(join(repoDir, ".repo", "update-config.json"), "utf8")).toBe(`${JSON.stringify({ template_repo: "template.tool" }, null, 4)}\n`);
  });

  it("skips without error when the clone has no .repo/update-config.json", () => {
    expect(stampTemplateRepo(repoDir, "plain.thing", "plain", config)).toBe(false);
  });

  it("skips when the type has no template even though update-config.json exists", () => {
    writeUpdateConfig("plain.thing", "template.tool");
    expect(stampTemplateRepo(repoDir, "plain.thing", "plain", config)).toBe(false);
    // untouched — the file keeps whatever it carried
    expect(readFileSync(join(repoDir, ".repo", "update-config.json"), "utf8")).toBe(`${JSON.stringify({ template_repo: "template.tool" }, null, 4)}\n`);
  });

  it("throws on a malformed update-config.json instead of overwriting it", () => {
    const dir = join(repoDir, ".repo");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "update-config.json");
    writeFileSync(path, "not json");
    expect(() => stampTemplateRepo(repoDir, "agent.ops", "agent", config)).toThrow("not valid JSON");
    expect(readFileSync(path, "utf8")).toBe("not json");
  });

  it("throws when template_repo is missing", () => {
    const dir = join(repoDir, ".repo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "update-config.json"), "{}");
    expect(() => stampTemplateRepo(repoDir, "agent.ops", "agent", config)).toThrow("template_repo");
  });
});
