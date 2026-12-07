// guard-inventory.ts — which programs the command guard's descriptors describe.
//
// A read-only sizing report for the command inventory: the distinct programs in the replay
// corpus, the executables on a PATH and the install-extras catalog, each marked listed (some
// descriptor layer declares it) or unlisted. The output carries program names and counts only,
// never an argument. Nothing here touches the guard's decisions; the caller passes in how a
// program is judged listed.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { parseCommand } from "../../guard/parse.ts";
import { SHELL_BUILTINS } from "../../guard/unlisted.ts";

export { SHELL_BUILTINS };

export type ProgramKind = "name" | "path" | "builtin";

export interface CorpusScan {
  /** Distinct program names and how many invocations ran each. */
  programs: Map<string, number>;
  /** Invocations whose program is built at run time and so has no name. */
  dynamic: number;
  /** Invocations of a program named by a path (`./run.sh`): never refused as unlisted, so not counted in `programs`. */
  pathForm: number;
  /** Commands the parser reported a problem for. */
  unparsed: number;
}

/** The programs the replay corpus's commands invoke. Each line is one JSON record with a `command`; the header line has none. */
export function scanCorpus(jsonl: string): CorpusScan {
  const programs = new Map<string, number>();
  let dynamic = 0;
  let pathForm = 0;
  let unparsed = 0;
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const command = (record as { command?: unknown } | null)?.command;
    if (typeof command !== "string") continue;
    const parsed = parseCommand(command);
    if (parsed.problems.length > 0) unparsed++;
    for (const inv of parsed.invocations) {
      if (inv.program === null) dynamic++;
      else if (inv.programPath !== undefined) pathForm++;
      else programs.set(inv.program, (programs.get(inv.program) ?? 0) + 1);
    }
  }
  return { programs, dynamic, pathForm, unparsed };
}

/** The distinct names of the executable files in the PATH's directories (a directory that cannot be read is skipped). */
export function pathExecutables(pathVar: string): string[] {
  const names = new Set<string>();
  for (const dir of pathVar.split(delimiter)) {
    if (dir === "" || !existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      try {
        const st = statSync(join(dir, name));
        if (st.isFile() && (st.mode & 0o111) !== 0) names.add(name);
      } catch {
        continue;
      }
    }
  }
  return [...names].sort();
}

/** The install-extras catalog: the name of each extra, from its script's file name. The program an extra installs is not always its name, so these are candidates. */
export function extrasNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sh"))
    .map((f) => f.slice(0, -3))
    .sort();
}

export const kindOf = (program: string): ProgramKind => (SHELL_BUILTINS.has(program) ? "builtin" : program.includes("/") ? "path" : "name");

export interface InventoryRow {
  program: string;
  /** Invocations in the replay corpus. */
  corpus: number;
  onPath: boolean;
  inExtras: boolean;
  kind: ProgramKind;
  listed: boolean;
}

export interface InventoryReport {
  rows: InventoryRow[];
  dynamic: number;
  pathForm: number;
  unparsed: number;
}

export interface InventorySources {
  corpus: CorpusScan;
  pathNames: readonly string[];
  extras: readonly string[];
}

/** One row per distinct program across the sources. `isListed` says whether some descriptor layer declares the program. */
export function buildReport(sources: InventorySources, isListed: (program: string) => boolean): InventoryReport {
  const onPath = new Set(sources.pathNames);
  const extras = new Set(sources.extras);
  const all = new Set<string>([...sources.corpus.programs.keys(), ...onPath, ...extras]);
  const rows: InventoryRow[] = [...all].map((program) => ({
    program,
    corpus: sources.corpus.programs.get(program) ?? 0,
    onPath: onPath.has(program),
    inExtras: extras.has(program),
    kind: kindOf(program),
    listed: isListed(program),
  }));
  rows.sort((a, b) => b.corpus - a.corpus || a.program.localeCompare(b.program));
  return { rows, dynamic: sources.corpus.dynamic, pathForm: sources.corpus.pathForm, unparsed: sources.corpus.unparsed };
}

/** A name that needs describing: not listed, and not a builtin (a builtin is never refused). */
export const needsDescribing = (r: InventoryRow): boolean => !r.listed && r.kind === "name";

export interface ReportOptions {
  /** Also list the unlisted PATH-only and extras-only names, not just their counts. */
  all: boolean;
}

/** Plain text: counts first, then the unlisted names the corpus actually ran (most used first). Names and counts only. */
export function formatReport(report: InventoryReport, options: ReportOptions): string {
  const { rows } = report;
  const names = rows.filter((r) => r.kind === "name");
  const inCorpus = names.filter((r) => r.corpus > 0);
  const listedCorpus = inCorpus.filter((r) => r.listed);
  const unlistedCorpus = inCorpus.filter((r) => !r.listed);
  const pathOnly = names.filter((r) => r.corpus === 0 && r.onPath);
  const unlistedPathOnly = pathOnly.filter((r) => !r.listed);
  const extras = names.filter((r) => r.inExtras);
  const unlistedExtras = extras.filter((r) => !r.listed);
  const invocations = (rs: InventoryRow[]): number => rs.reduce((n, r) => n + r.corpus, 0);
  const out: string[] = [];
  out.push("Command inventory (names and counts only)");
  out.push("");
  out.push(`Replay corpus: ${inCorpus.length} distinct program name(s), ${invocations(inCorpus)} invocation(s).`);
  out.push(`  listed:   ${listedCorpus.length} name(s), ${invocations(listedCorpus)} invocation(s)`);
  out.push(`  unlisted: ${unlistedCorpus.length} name(s), ${invocations(unlistedCorpus)} invocation(s)`);
  out.push(`  never refused as unlisted: ${rows.filter((r) => r.kind === "builtin" && r.corpus > 0).length} builtin(s)/keyword(s), ${report.pathForm} path-form invocation(s), ${report.dynamic} run-time-built invocation(s)`);
  if (report.unparsed > 0) out.push(`  commands the parser reported a problem for: ${report.unparsed}`);
  out.push(`Container PATH: ${names.filter((r) => r.onPath).length} executable name(s); ${unlistedPathOnly.length} unlisted and not seen in the corpus.`);
  out.push(`Install-extras catalog: ${extras.length} name(s); ${unlistedExtras.length} unlisted (a candidate name, not always the installed program).`);
  out.push("");
  out.push(`Unlisted programs the corpus ran (${unlistedCorpus.length}), most used first:`);
  for (const r of unlistedCorpus) out.push(`  ${String(r.corpus).padStart(5)}  ${r.program}${r.onPath ? "" : "  (not on PATH)"}`);
  if (options.all) {
    out.push("");
    out.push(`Unlisted PATH executables the corpus never ran (${unlistedPathOnly.length}):`);
    for (const r of unlistedPathOnly) out.push(`  ${r.program}`);
    out.push("");
    out.push(`Unlisted install-extras names (${unlistedExtras.length}):`);
    for (const r of unlistedExtras) out.push(`  ${r.program}`);
  } else if (unlistedPathOnly.length > 0 || unlistedExtras.length > 0) {
    out.push("");
    out.push("Run with --all to list the unlisted PATH-only and install-extras names too.");
  }
  return out.join("\n");
}

/** The corpus file's text, or an empty string when it does not exist. */
export function readCorpus(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
