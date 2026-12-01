// run-ledger.ts — the run-ledger parser for devenv-operate's
// execution-plan lane: the machine-read grammar for the crash-recoverable
// action log an operational run persists in its anchor repo's
// .local-artifacts/ (run-ledger-<area>.md).
//
// Grammar (the parser is the machine contract; the skill's references
// file is the human contract — the two stay in agreement):
//
//   # Run ledger — <area>                       (file title; area slug)
//   ## Run <id> — <created-iso>                 (run header; new runs append below)
//   <!-- run-ledger:v1 -->                      (machine block starts)
//   status: <status-line>
//   env-class: local|lower|upper
//   approved: <key1> | <key2> | ...             (approved action keys, | -separated)
//   <!-- /run-ledger -->
//   ... prose: framing, plan steps, approval records ...
//   ## Log                                       (append-only action→result rows)
//   - <ts> | <step> | <action> | <result> | <evidence>
//
// The state block is the run-state the CLI's `state` verb reads and a
// crashed/compacted session reacquires. It is maintained in place by
// the writing session (status + approved set; the coordination-file
// pattern — the one legal in-place edit), while the log below stays
// append-only. Malformed input is an honest parse failure — never a
// silent default.
//
// Writer ownership: the skill (its sessions) write the ledger; this
// module only reads and serializes the state block (grammar-lock
// without a write surface).

export type EnvClass = "local" | "lower" | "upper";

/** The machine-readable run state parsed from a state block. */
export interface RunState {
  /** The run identifier (from the run header line). */
  runId: string;
  /** The area slug (from the file title). */
  area: string;
  /** The status line, verbatim (free-form, maintained in place). */
  status: string;
  /** The environment class governing matrix routing. */
  envClass: EnvClass | null;
  /** Approved action keys (command + normalized args) at parse time. */
  approvedKeys: string[];
  /** Where the state block starts in the source text (line index, 0-based). */
  blockStart: number;
  /** Where the state block ends (line index, exclusive). */
  blockEnd: number;
}

export class RunLedgerParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunLedgerParseError";
  }
}

const STATE_START = "<!-- run-ledger:v1 -->";
const STATE_END = "<!-- /run-ledger -->";
const RUN_HEADER = /^## Run (\S+) — /;
const FILE_TITLE = /^# Run ledger — (\S+)/;

/**
 * Parse the active (last) run's state from a ledger file's text. The
 * active run is the LAST run header in the file — multi-run append
 * shape: each new run appends its header + state block below the
 * previous run's content, and reacquisition reads the newest.
 *
 * Throws RunLedgerParseError on malformed input (missing markers,
 * missing header, unterminated block). An empty or headerless file is
 * a parse failure too — an honest error, never a guessed state.
 */
export function parseRunState(text: string): RunState {
  const lines = text.split("\n");
  const area = findArea(lines);
  const { runId, headerIndex } = findLastRunHeader(lines);
  const blockRange = findStateBlock(lines, headerIndex);
  if (blockRange === null) {
    throw new RunLedgerParseError(
      `run ledger: run '${runId}' has no state block — expected '${STATE_START}' after the run header`,
    );
  }
  const { start, end } = blockRange;
  const body = lines.slice(start + 1, end);
  const fields = parseFields(body, runId);
  const status = fields.get("status");
  if (status === undefined) {
    throw new RunLedgerParseError(
      `run ledger: run '${runId}' state block is missing the status field`,
    );
  }
  const envClassRaw = fields.get("env-class");
  // Empty value = unset (null); a non-empty value must be in vocabulary.
  const envClassValue = envClassRaw === undefined ? undefined : envClassRaw.trim();
  if (envClassValue !== undefined && envClassValue !== "" && !isEnvClass(envClassValue)) {
    throw new RunLedgerParseError(
      `run ledger: run '${runId}' env-class '${envClassValue}' is not one of local|lower|upper`,
    );
  }
  const approvedRaw = fields.get("approved");
  const approvedKeys =
    approvedRaw === undefined || approvedRaw.trim() === ""
      ? []
      : approvedRaw.split("|").map((k) => k.trim()).filter((k) => k !== "");
  // Key-shape validation: an approved key containing the field
  // separator or a tab is a malformed entry (the grammar has no
  // escaping) — an honest failure, never a silently mis-parsed set.
  for (const k of approvedKeys) {
    if (k.includes("\t")) {
      throw new RunLedgerParseError(
        `run ledger: run '${runId}' approved key '${k}' contains a tab — the canonical key is space-joined`,
      );
    }
  }
  return {
    runId,
    area,
    status,
    envClass: envClassValue === "" || envClassValue === undefined ? null : envClassValue,
    approvedKeys,
    blockStart: start,
    blockEnd: end + 1,
  };
}

/** Serialize a run-state block (round-trip with parseRunState's grammar). */
export function serializeRunBlock(state: {
  runId: string;
  status: string;
  envClass: EnvClass | null;
  approvedKeys: readonly string[];
}): string {
  const approved = state.approvedKeys.join(" | ");
  return [
    `## Run ${state.runId} — ${new Date().toISOString()}`,
    STATE_START,
    `status: ${state.status}`,
    `env-class: ${state.envClass ?? ""}`,
    `approved: ${approved}`,
    STATE_END,
    "",
  ].join("\n");
}

function findArea(lines: string[]): string {
  for (const line of lines) {
    const m = FILE_TITLE.exec(line);
    if (m !== null) return m[1] as string;
  }
  throw new RunLedgerParseError(
    "run ledger: missing the file title line ('# Run ledger — <area>')",
  );
}

function findLastRunHeader(lines: string[]): { runId: string; headerIndex: number } {
  let runId = "";
  let headerIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const m = RUN_HEADER.exec(lines[i] as string);
    if (m !== null) {
      runId = m[1] as string;
      headerIndex = i;
    }
  }
  if (headerIndex === -1) {
    throw new RunLedgerParseError(
      "run ledger: no run header ('## Run <id> — <created>') in the file",
    );
  }
  return { runId, headerIndex };
}

function findStateBlock(
  lines: string[],
  headerIndex: number,
): { start: number; end: number } | null {
  let start = -1;
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (RUN_HEADER.test(line)) break; // next run begins — no block in this run
    if (line.trim() === STATE_START) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  for (let i = start + 1; i < lines.length; i += 1) {
    if ((lines[i] as string).trim() === STATE_END) return { start, end: i };
  }
  throw new RunLedgerParseError(
    "run ledger: state block is unterminated — expected '<!-- /run-ledger -->'",
  );
}

function parseFields(body: readonly string[], runId: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of body) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const sep = trimmed.indexOf(":");
    if (sep === -1) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim();
    // A duplicate field line inside the state block is a maintenance
    // error (a second approved: appended instead of editing in place) —
    // silently last-winning would drop the earlier approvals and parse
    // healthy. The honest failure names the field.
    if (fields.has(key)) {
      throw new RunLedgerParseError(
        `run ledger: run '${runId}' state block carries a duplicate '${key}' field — the state block is maintained in place, never appended to`,
      );
    }
    fields.set(key, value);
  }
  return fields;
}

function isEnvClass(value: string): value is EnvClass {
  return value === "local" || value === "lower" || value === "upper";
}
