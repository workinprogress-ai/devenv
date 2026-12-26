// brief.ts — the launch brief: the first message of every worker, generated from
// the fields of the worker contract (copilot/skills/common/references/
// worker-contract.md). A session whose first message starts with BRIEF_HEADER is
// a worker; every other session is not. The brief carries no secrets.

export const BRIEF_HEADER = "DEVENV WORKER BRIEF v1";

export interface BriefFields {
  run: string;
  worker: string;
  orchestrator: string;
  ticket: string;
  repo: string;
  /** Where the run-sheet is: a URL or a file. */
  runSheet?: string;
  /** What came up in other workers of the run for this ticket, as relayedNote gives it. */
  notes?: string[];
  /** Skill directory name, e.g. devenv-plan. */
  skill: string;
  /** Absolute path of the skill's SKILL.md. */
  skillFile: string;
  /** Absolute path of worker-contract.md. */
  contractFile: string;
  attended: boolean;
  changesCode: boolean;
  /** What the result is and where it goes. */
  commission: string;
  /** Delegate runs only: the plan file and the approved agenda line. */
  agenda?: { planFile: string; line: string; fingerprint: string };
}

const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();

/** The ticket's number for file names: "110" for owner/repo#110, else a slug of the ticket text. */
export function ticketSlug(ticket: string): string {
  const m = /#(\d+)$/.exec(ticket);
  if (m) return m[1]!;
  const base = ticket.split("/").pop() ?? ticket;
  return base.replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "adhoc";
}

export function buildBrief(f: BriefFields): string {
  const kind = `${f.attended ? "attended" : "unattended"}, ${f.changesCode ? "code" : "documents"}`;
  const lines = [
    BRIEF_HEADER,
    `run: ${f.run}`,
    `worker: ${f.worker}`,
    `orchestrator: ${oneLine(f.orchestrator)}`,
    `ticket: ${oneLine(f.ticket)}`,
    ...(f.runSheet === undefined ? [] : [`run-sheet: ${oneLine(f.runSheet)} (the other tickets of this run and what depends on what)`]),
    `repo: ${f.repo}`,
    `skill: /${f.skill} (${f.skillFile})`,
    `kind: ${kind}`,
    `commission: ${oneLine(f.commission)}`,
    "report: agent-report",
    `notes: tmp-${ticketSlug(f.ticket)}-N.md, from: next-id --pattern 'tmp-${ticketSlug(f.ticket)}-{N}.md' --dir .local-artifacts --filename --reserve`,
  ];
  if (f.agenda) lines.push(`agenda: ${f.agenda.planFile} | approved: ${oneLine(f.agenda.line)} | approval: ${f.agenda.fingerprint}`);
  lines.push(
    "",
    `You are a worker that an orchestrating session started. Read ${f.contractFile} first; it says how you report, who is speaking in later messages, and when you end your turn. Then read the skill file above and follow it for this ticket.`,
    f.attended
      ? "The user will work with you in this session later. Until then: prepare, write your questions as text, report with agent-report, and end your turn. Do not open a question dialog before the user is here."
      : "You run alone. Do not open question dialogs. If something is unclear, report it with agent-report and end your turn; do not guess. Never commit, push or open a PR.",
    "A document you write is saved in .local-artifacts/ before you report, and named with --where. While a draft has open questions, look in the file for answers on lines that start with \">>\" at every message from the user.",
    "Messages that start with [orchestrator] come from the orchestrating session. Messages that start with [user, relayed] carry the user's own words, and [user, relayed approval] says what they approve. Do not start other workers.",
    ...(f.notes ?? []),
  );
  return `${lines.join("\n")}\n`;
}

/** Something that came up in the worker of another ticket and concerns this one. */
export const relayedNote = (from: { worker: string; ticket: string }, n: { source: "user" | "finding"; text: string; effect: string }): string =>
  `${n.source === "user" ? `[user, relayed note] The user said to worker ${from.worker} (${from.ticket}): "${n.text}"` : `[worker finding] Worker ${from.worker} (${from.ticket}) found: ${n.text}`}\nWhat it means for your ticket, in that worker's words: ${n.effect}`;

/** A message from the orchestrator in its own words. */
export const orchestratorMessage = (text: string): string => `[orchestrator] ${text.trim()}`;

/** An answer the user gave the orchestrator, passed on word for word. */
export const relayedAnswer = (text: string): string => `[user, relayed] "${text.trim()}"`;

/** Says what the relayed words next to it approve: requests of the worker's own report, as it wrote them. */
export const relayedApproval = (report: number, requests: string[]): string => `[user, relayed approval] With these words the user approves what you asked for in report ${report}:\n${requests.map((r) => `- ${r}`).join("\n")}`;
