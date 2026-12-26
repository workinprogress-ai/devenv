// worker-kinds.ts — reads the "Worker kinds" table of the skills registry: for
// each skill, whether the user works in the session, whether it changes files
// tracked in a repo, and whether it is meant for bulk work. One parser serves
// lint-skills (every skill is classified) and agent-start (which launch rules
// apply). The registry file is the human contract; this parser is the machine
// contract, and malformed rows are reported, never guessed.

export interface WorkerKind {
  /** The user works in the session; false = the worker runs alone. */
  attended: boolean;
  /** The skill may change files tracked in the repo; false = documents only. */
  changesCode: boolean;
  /** The skill is meant to be commissioned for many tickets at once. */
  bulk: boolean;
  /** What the skill produces and where it goes (free text). */
  result: string;
}

export interface WorkerKindTable {
  /** Skill directory name (devenv-<name>) → its kind. */
  kinds: Map<string, WorkerKind>;
  /** Human-readable parse problems; empty when the table is well-formed. */
  errors: string[];
  /** False when the registry has no "Worker kinds" section at all. */
  found: boolean;
}

export const WORKER_KINDS_HEADING = "## Worker kinds";

/** A skill missing from the table is handled with the most careful rules. */
export const UNLISTED_WORKER_KIND: WorkerKind = Object.freeze({
  attended: true,
  changesCode: true,
  bulk: false,
  result: "",
});

const USER_VALUES: Record<string, boolean> = { attended: true, unattended: false };
const CHANGES_VALUES: Record<string, boolean> = { code: true, documents: false };
const BULK_VALUES: Record<string, boolean> = { yes: true, no: false };

export function parseWorkerKinds(registryText: string): WorkerKindTable {
  const kinds = new Map<string, WorkerKind>();
  const errors: string[] = [];
  const lines = registryText.split("\n");
  const start = lines.findIndex((l) => l.trim() === WORKER_KINDS_HEADING);
  if (start === -1) return { kinds, errors, found: false };

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith("## ")) break;
    if (!line.startsWith("|")) continue;
    const cells = line.slice(1, line.endsWith("|") ? -1 : undefined).split("|").map((c) => c.trim());
    const m = /^`\/(devenv-[a-z-]+)`$/.exec(cells[0] ?? "");
    if (!m) continue; // header and separator rows
    const skill = m[1]!;
    if (cells.length < 5) {
      errors.push(`${skill}: expected 5 cells (skill, user, changes, bulk, result), found ${cells.length}`);
      continue;
    }
    const attended = USER_VALUES[cells[1]!];
    const changesCode = CHANGES_VALUES[cells[2]!];
    const bulk = BULK_VALUES[cells[3]!];
    if (attended === undefined) errors.push(`${skill}: user is "${cells[1]}", expected attended or unattended`);
    if (changesCode === undefined) errors.push(`${skill}: changes is "${cells[2]}", expected documents or code`);
    if (bulk === undefined) errors.push(`${skill}: bulk is "${cells[3]}", expected yes or no`);
    if (cells.slice(4).join("") === "") errors.push(`${skill}: the result and where it goes are missing`);
    if (kinds.has(skill)) errors.push(`${skill}: listed more than once`);
    if (attended === undefined || changesCode === undefined || bulk === undefined) continue;
    kinds.set(skill, { attended, changesCode, bulk, result: cells.slice(4).join(" | ") });
  }
  return { kinds, errors, found: true };
}

/** The kind of a skill, by directory name or short name ("plan" = "devenv-plan"). */
export function workerKindFor(table: WorkerKindTable, skill: string): WorkerKind {
  const name = skill.replace(/^\//, "");
  return table.kinds.get(name.startsWith("devenv-") ? name : `devenv-${name}`) ?? UNLISTED_WORKER_KIND;
}
