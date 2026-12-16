// The command guard's import graph is closed: Node built-ins, the guard's own folder and the
// shared tier resolver, nothing from node_modules. The guard runs in a hook process on every
// terminal command, where a slow or missing dependency costs every tool call, and it is
// started with plain `node` (type stripping, no build step), so a file that is not
// erasable TypeScript would not start at all.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");
// The tier resolver, and the lock-set constants the path zones share with the lock (which import only node:path).
const ALLOWED_OUTSIDE = new Set([resolve(GUARD_DIR, "..", "lib", "domain", "tier-resolve.ts"), resolve(GUARD_DIR, "..", "lib", "domain", "guard-lock-set.ts")]);

/** Every module specifier a source file names: static and dynamic imports, re-exports, require() and import() types. */
function specifiers(src: string): string[] {
  const out: string[] = [];
  for (const re of [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s+["']([^"']+)["']/g, /\b(?:require|import)\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const m of src.matchAll(re)) out.push(m[1] as string);
  }
  return out;
}

const files = readdirSync(GUARD_DIR).filter((f) => f.endsWith(".ts"));

describe("guard: a closed import graph", () => {
  it("the guard is TypeScript only: no CommonJS module is left in its folder", () => {
    expect(readdirSync(GUARD_DIR).filter((f) => f.endsWith(".cjs") || f.endsWith(".js"))).toEqual([]);
    expect(files).toContain("engine.ts");
  });

  it("every file imports only Node built-ins, its siblings or the shared tier resolver", () => {
    for (const f of files) {
      for (const spec of specifiers(readFileSync(join(GUARD_DIR, f), "utf8"))) {
        if (spec.startsWith("node:")) continue;
        const target = resolve(GUARD_DIR, spec);
        const sibling = spec.startsWith("./") && target.startsWith(`${GUARD_DIR}/`) && existsSync(target);
        expect(sibling || ALLOWED_OUTSIDE.has(target), `${f} imports ${spec}`).toBe(true);
      }
    }
  });

  it("the check sees an import it should refuse (it is not vacuous)", () => {
    expect(specifiers('import x from "lodash";\nconst y = require("./a.ts");\ntype T = typeof import("../z.ts");')).toEqual(["lodash", "./a.ts", "../z.ts"]);
  });

  it("the engine's only load-time imports are Node built-ins: every guard module loads inside the guarded path", () => {
    const src = readFileSync(join(GUARD_DIR, "engine.ts"), "utf8");
    // `import type` is erased before the file runs; a value import of a sibling would fail the whole process with exit 1.
    const valueImports = [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1] as string);
    expect(valueImports.length).toBeGreaterThan(0);
    for (const spec of valueImports) expect(spec.startsWith("node:"), `engine.ts imports ${spec} at load time`).toBe(true);
  });
});
