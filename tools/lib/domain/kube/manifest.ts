// domain/kube/manifest.ts — read the objects a kubectl manifest file declares, so a wrapper can show
// what will change and check where it will land before the cluster is touched. Pure: no kubectl.

import { readFileSync, statSync } from "node:fs";
import { JSON_SCHEMA, loadAll } from "js-yaml";

export interface ManifestObject {
  kind: string;
  name: string;
  /** The namespace the manifest itself names; empty when it leaves the namespace to the caller. */
  namespace: string;
  file: string;
}

/** The kinds the server reports as cluster-scoped, from the output of `kubectl api-resources --namespaced=false -o wide`:
 * the KIND column sits between the KIND and VERBS headers, whatever the optional columns before it hold. */
export function clusterScopedKindsFromApiResources(output: string): Set<string> {
  const lines = output.split("\n").filter((l) => l.trim() !== "");
  const header = lines[0] ?? "";
  const from = header.indexOf("KIND");
  const to = header.indexOf("VERBS");
  if (from === -1) throw new Error("unrecognised kubectl api-resources output (no KIND column)");
  const kinds = new Set<string>();
  for (const line of lines.slice(1)) {
    const kind = (to === -1 ? line.slice(from) : line.slice(from, to)).trim().split(/\s+/)[0] ?? "";
    if (kind !== "") kinds.add(kind);
  }
  return kinds;
}

/** The objects of every file and the text to hand kubectl: the bytes that were read and checked, so
 * what is previewed and confirmed is what is applied. */
export interface ManifestRead {
  objects: ManifestObject[];
  content: string;
}

/** Read every object of every file. Throws an Error naming the file when it is not a regular file,
 * is not valid YAML, or holds a document that is not a Kubernetes object (no kind or no name). */
export function readManifest(files: readonly string[]): ManifestRead {
  const objects: ManifestObject[] = [];
  const texts: string[] = [];
  for (const file of files) {
    let stats;
    try {
      stats = statSync(file);
    } catch {
      throw new Error(`${file}: no such file`);
    }
    if (!stats.isFile()) throw new Error(`${file}: not a regular file (name the manifest files, not a directory)`);
    let docs: unknown[];
    try {
      const text = readFileSync(file, "utf8");
      docs = loadAll(text, undefined, { schema: JSON_SCHEMA, filename: file });
      texts.push(text);
    } catch (err) {
      throw new Error(`${file}: not valid YAML (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
    }
    for (const doc of docs) {
      if (hasMergeKey(doc)) throw new Error(`${file}: YAML merge keys (<<) are not supported; write the keys out`);
      collect(doc, file, objects);
    }
  }
  if (objects.length === 0) throw new Error(`${files.join(", ")}: declares no objects`);
  return { objects, content: texts.join("\n---\n") };
}

/** The objects of every file; see readManifest. */
export function readManifestObjects(files: readonly string[]): ManifestObject[] {
  return readManifest(files).objects;
}

/** True when a document holds a `<<` key anywhere: kubectl merges it, this reader does not, so the two would disagree on what the object is.
 * A node reached again through a YAML alias is walked once, so a document of nested aliases cannot make the walk exponential. */
function hasMergeKey(node: unknown, seen: Set<object> = new Set()): boolean {
  if (node === null || typeof node !== "object") return false;
  if (seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) return node.some((v) => hasMergeKey(v, seen));
  return Object.entries(node).some(([k, v]) => k === "<<" || hasMergeKey(v, seen));
}

/** Add the object a document declares. A document whose `items` is an array is replaced by the objects in its items, whatever
 * its kind, as kubectl does (kubectl itself refuses a list nested in a list; this reader lists it and the server refuses it).
 * The same item reached twice through a YAML alias is refused: it is how a tiny file multiplies into millions of objects. */
function collect(doc: unknown, file: string, objects: ManifestObject[], seen: Set<object> = new Set()): void {
  if (doc === null || doc === undefined) return; // an empty document between --- separators
  const o = doc as { kind?: unknown; items?: unknown; metadata?: { name?: unknown; namespace?: unknown } };
  const kind = typeof o.kind === "string" ? o.kind : "";
  if (Array.isArray(o.items)) {
    for (const item of o.items) {
      if (item !== null && typeof item === "object") {
        if (seen.has(item)) throw new Error(`${file}: an item is repeated through a YAML alias; write each object out`);
        seen.add(item);
      }
      collect(item, file, objects, seen);
    }
    return;
  }
  const name = typeof o.metadata?.name === "string" ? o.metadata.name : "";
  if (kind === "" || name === "") throw new Error(`${file}: a document has no kind or no metadata.name`);
  const namespace = typeof o.metadata?.namespace === "string" ? o.metadata.namespace : "";
  objects.push({ kind, name, namespace, file });
}
