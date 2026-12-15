// Unit tests for domain/kube/manifest.ts — what a manifest file declares, read without kubectl.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clusterScopedKindsFromApiResources, readManifest, readManifestObjects } from "../../lib/domain/kube/manifest.ts";

const dir = mkdtempSync(join(tmpdir(), "kube-manifest-"));
function file(name: string, text: string): string {
  const f = join(dir, name);
  writeFileSync(f, text);
  return f;
}

describe("domain/kube/manifest: readManifestObjects", () => {
  it("reads every document of a multi-document file, skipping empty ones", () => {
    const f = file("a.yaml", "---\nkind: ConfigMap\nmetadata: {name: a}\n---\n---\nkind: Service\nmetadata: {name: b, namespace: web}\n");
    expect(readManifestObjects([f])).toEqual([
      { kind: "ConfigMap", name: "a", namespace: "", file: f },
      { kind: "Service", name: "b", namespace: "web", file: f },
    ]);
  });

  it("reads several files in order", () => {
    const a = file("one.yaml", "kind: ConfigMap\nmetadata: {name: a}\n");
    const b = file("two.yaml", "kind: Secret\nmetadata: {name: b}\n");
    expect(readManifestObjects([a, b]).map((o) => `${o.kind}/${o.name}`)).toEqual(["ConfigMap/a", "Secret/b"]);
  });

  it.each([
    ["a missing file", () => [join(dir, "missing.yaml")], "no such file"],
    ["a directory", () => { const d = join(dir, "sub"); mkdirSync(d, { recursive: true }); return [d]; }, "not a regular file"],
    ["invalid YAML", () => [file("bad.yaml", "a: [unclosed")], "not valid YAML"],
    ["a document with no name", () => [file("noname.yaml", "kind: ConfigMap\n")], "no kind or no metadata.name"],
    ["a file with no objects", () => [file("empty.yaml", "---\n")], "declares no objects"],
  ])("throws for %s", (_label, make, message) => {
    expect(() => readManifestObjects(make())).toThrow(message);
  });
});

describe("domain/kube/manifest: List and content", () => {
  it("expands a List into its items, nested lists included, and needs no name on the List", () => {
    const f = file("list.yaml", "kind: List\nitems:\n  - kind: ConfigMap\n    metadata: {name: a}\n  - kind: List\n    items:\n      - kind: ClusterRole\n        metadata: {name: r}\n");
    expect(readManifestObjects([f]).map((o) => `${o.kind}/${o.name}`)).toEqual(["ConfigMap/a", "ClusterRole/r"]);
  });

  it("flattens any document with an items array, as kubectl does, whatever its kind", () => {
    const f = file("decoy.yaml", "kind: ConfigMap\nmetadata: {name: decoy}\nitems:\n  - kind: ClusterRole\n    metadata: {name: evil}\n");
    expect(readManifestObjects([f]).map((o) => `${o.kind}/${o.name}`)).toEqual(["ClusterRole/evil"]);
  });

  it("applies nothing for a document with an empty items array", () => {
    expect(() => readManifestObjects([file("emptyitems.yaml", "kind: ConfigMap\nmetadata: {name: x}\nitems: []\n")])).toThrow("declares no objects");
  });

  it.each([
    ["at the root", "kind: List\nmetadata: {name: w}\n<<: {items: [{kind: ClusterRole, metadata: {name: evil}}]}\n"],
    ["inside metadata", "kind: ConfigMap\nmetadata:\n  <<: {namespace: other}\n  name: x\n"],
    ["inside a list", "kind: List\nitems:\n  - kind: ConfigMap\n    metadata: {name: a}\n    data:\n      - <<: {k: v}\n"],
  ])("refuses a YAML merge key %s", (_label, text) => {
    expect(() => readManifestObjects([file("merge.yaml", text)])).toThrow("merge keys");
  });

  it("refuses an alias bomb quickly instead of walking it", () => {
    // Each line holds nine references to the line before: a few hundred bytes that expand to billions of nodes.
    const lines = ["a0: &a0 [x]"];
    for (let i = 1; i <= 14; i++) lines.push(`a${i}: &a${i} [${Array(9).fill(`*a${i - 1}`).join(", ")}]`);
    const start = Date.now();
    expect(() => readManifestObjects([file("bomb.yaml", `kind: ConfigMap\nmetadata: {name: x}\n${lines.join("\n")}\n`)])).not.toThrow();
    const wrapped = `kind: List\n${lines.join("\n")}\nitems: *a14\n`;
    expect(() => readManifestObjects([file("bomb-items.yaml", wrapped)])).toThrow();
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("returns the text it read, one block per file", () => {
    const a = file("c1.yaml", "kind: ConfigMap\nmetadata: {name: a}\n");
    const b = file("c2.yaml", "kind: Secret\nmetadata: {name: b}\n");
    const read = readManifest([a, b]);
    expect(read.content).toContain("name: a");
    expect(read.content).toContain("name: b");
  });
});

describe("domain/kube/manifest: clusterScopedKindsFromApiResources", () => {
  const table = [
    "NAME          SHORTNAMES   APIVERSION   NAMESPACED   KIND          VERBS",
    "namespaces    ns           v1           false        Namespace     [get list]",
    "clusterroles               rbac/v1      false        ClusterRole   [get list]",
  ].join("\n");

  it("reads the KIND column whether or not a row has short names", () => {
    expect([...clusterScopedKindsFromApiResources(table)]).toEqual(["Namespace", "ClusterRole"]);
  });

  it("throws on output with no KIND column", () => {
    expect(() => clusterScopedKindsFromApiResources("error: nope")).toThrow("no KIND column");
  });
});
