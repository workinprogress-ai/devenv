#!/usr/bin/env node
// replay-corpus.ts — builds and checks the command guard's replay corpus.
//
// The guard must block nothing legitimate, and that can only be shown on commands
// people really ran. This tool reads session transcripts, keeps the terminal
// commands, scrubs them so the result can be committed, and replays them through
// the engine. Real transcripts carry credentials, names and free text, so the raw
// data never enters the repository: only the scrubbed output does, and only after a
// person has reviewed it and set `signedOff` in its header.
//
// The scrub keeps the shape the guard judges (programs, flags, operators, public
// hosts) and replaces the rest with placeholders: secrets, URL credentials, emails,
// the organisation and project in URLs, unknown hosts, home and workspace names,
// repository names, commit and message text, long quoted strings, and the body of a
// heredoc that no shell reads. A command that still trips the secret scan after
// scrubbing is dropped, never kept.
//
// Placeholders are plain words (__SECRET__, __S__, __TEXT__, ...), never <angle
// brackets>: in a shell, < and > are redirections, so a bracketed placeholder would
// change how the guard parses the command it stands in for.
//
// Commands (all read-only on the raw data):
//   extract [--out FILE] [PATH...]   write the scrubbed corpus (default: standard output)
//   compare [PATH...]                judge each raw command and its scrubbed form and
//                                    report where they differ, without printing raw text
//   scan FILE                        run the secret scan over a file
//   usage-errors [PATH...]           count workspace tool invocations that ended in a misuse exit
//                                    (code 2), per tool: names and counts only
// PATH is a transcript file or a directory searched for *.jsonl; with none given the
// local Claude and Copilot session folders are used.
//
// Node built-ins and the engine only. The engine is loaded when a command is judged, and
// the observe log loads this module only when it has something to write, so the hook's
// common path pays for neither.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RunOptions } from "./engine.ts";
import type * as EngineModule from "./engine.ts";
import type { Invocation, ParseResult } from "./parse.ts";

const require = createRequire(import.meta.url);

export interface TerminalCommand {
  source: string;
  command: string;
}

interface CorpusRecord {
  id: string;
  source: string;
  command: string;
  expect?: string;
}

export interface Corpus {
  records: CorpusRecord[];
  counts: { extracted: number; kept: number; duplicates: number; dropped: Record<string, number> };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const FORMAT = 1;
const MAX_LENGTH = 3000;
const SELF_REFERENCE = /replay-corpus|guard-replay/;
const LONG_QUOTED = 60;
const TERMINAL_TOOLS = new Set<unknown>(["bash", "run_in_terminal"]);

/** A shell command the Copilot CLI started, from one event of its JSON stream, or null for any other event. */
export function copilotCommandStart(event: unknown): { id: string; command: string } | null {
  if (!isObject(event) || event["type"] !== "tool.execution_start") return null;
  const data = event["data"];
  if (!isObject(data) || !TERMINAL_TOOLS.has(data["toolName"]) || !isObject(data["arguments"])) return null;
  const command = data["arguments"]["command"];
  const id = data["toolCallId"];
  return typeof command === "string" && typeof id === "string" ? { id, command } : null;
}

/** The result of a Copilot tool call, from one event of its JSON stream, or null for any other event.
 *  `exitCode` is null when the call was not a shell execution or reported no code. */
export function copilotCommandResult(event: unknown): { id: string; exitCode: number | null } | null {
  if (!isObject(event) || event["type"] !== "tool.execution_complete") return null;
  const data = event["data"];
  if (!isObject(data) || typeof data["toolCallId"] !== "string") return null;
  const shell = data["shellExecution"];
  return { id: data["toolCallId"], exitCode: isObject(shell) && typeof shell["exitCode"] === "number" ? shell["exitCode"] : null };
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/** Pull terminal commands out of JSONL transcript text (Claude and Copilot shapes). */
export function extractCommands(text: unknown): TerminalCommand[] {
  const out: TerminalCommand[] = [];
  for (const line of String(text).split("\n")) {
    if (line.trim() === "") continue;
    let d: unknown;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(d)) continue;
    const message = d["message"];
    const content: unknown[] = isObject(message) && Array.isArray(message["content"]) ? message["content"] : [];
    for (const c of content) {
      if (isObject(c) && c["type"] === "tool_use" && c["name"] === "Bash" && isObject(c["input"]) && typeof c["input"]["command"] === "string") {
        out.push({ source: "claude", command: c["input"]["command"] });
      }
    }
    const data = d["data"];
    if (d["type"] === "tool.execution_start" && isObject(data) && TERMINAL_TOOLS.has(data["toolName"])) {
      const args = data["arguments"];
      const cmd = isObject(args) ? args["command"] : undefined;
      if (typeof cmd === "string") out.push({ source: "copilot", command: cmd });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Usage errors
// ---------------------------------------------------------------------------

/** The exit code a workspace tool returns for a misuse of its command line. */
const MISUSE_EXIT = 2;

/**
 * Per workspace tool, how many invocations in a transcript ended with a misuse exit (code 2).
 * A result is matched to its command through the tool-call id, in both the Claude and the Copilot
 * shapes. Only a command that is a single invocation counts, because the exit code of a chain does
 * not say which of its commands failed. The return value holds tool names and counts: no command
 * text and no output line ever leaves this function.
 */
export function countUsageErrors(text: unknown, isTool: (program: string) => boolean = isWorkspaceTool): Map<string, number> {
  const pending = new Map<string, string>();
  const counts = new Map<string, number>();
  const settle = (id: unknown, exitCode: number | null): void => {
    if (typeof id !== "string") return;
    const command = pending.get(id);
    pending.delete(id);
    if (command === undefined || exitCode !== MISUSE_EXIT) return;
    const { invocations } = require("./parse.ts").parseCommand(command) as ParseResult;
    const only = invocations.length === 1 ? (invocations[0] as Invocation).program : null;
    if (only !== null && isTool(only)) counts.set(only, (counts.get(only) ?? 0) + 1);
  };
  for (const line of String(text).split("\n")) {
    if (line.trim() === "") continue;
    let d: unknown;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(d)) continue;
    const message = d["message"];
    const content: unknown[] = isObject(message) && Array.isArray(message["content"]) ? message["content"] : [];
    for (const c of content) {
      if (!isObject(c)) continue;
      if (c["type"] === "tool_use" && c["name"] === "Bash" && isObject(c["input"]) && typeof c["input"]["command"] === "string" && typeof c["id"] === "string") pending.set(c["id"], c["input"]["command"]);
      if (c["type"] === "tool_result") {
        const m = typeof c["content"] === "string" ? /^Exit code (\d+)/.exec(c["content"]) : null;
        settle(c["tool_use_id"], m === null ? 0 : Number(m[1]));
      }
    }
    const started = copilotCommandStart(d);
    if (started !== null) pending.set(started.id, started.command);
    const finished = copilotCommandResult(d);
    if (finished !== null) settle(finished.id, finished.exitCode);
  }
  return counts;
}

/** The depth-1 entries of the workspace's tools folder: every command an agent can call by bare name. */
function isWorkspaceTool(program: string): boolean {
  return existsSync(join(import.meta.dirname, "..", program)) && !program.includes("/");
}

// ---------------------------------------------------------------------------
// Scrubbing
// ---------------------------------------------------------------------------

// Hosts that stay readable: well-known public ones, including the git hosts' API hosts,
// so a scrubbed command still shows which service it talked to. Everything else becomes
// host.invalid.
const PUBLIC_HOSTS = [
  "github.com", "raw.githubusercontent.com", "objects.githubusercontent.com", "codeload.github.com",
  "api.github.com", "gitlab.com", "dev.azure.com", "visualstudio.com", "api.bitbucket.org",
  "registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "nodejs.org", "example.com", "example.org",
  "localhost", "127.0.0.1",
];
const KEEP_SEGMENT = /^(?:_apis|_git|api|v\d+|repos|issues|pulls|releases|download|archive|git)$/;
// One shell word: quoted strings and $(...) substitutions count as part of it, so a value
// such as "$(cat file)" is replaced whole and never split in the middle of its quotes.
const WORD = "(?:\"(?:[^\"\\\\]|\\\\.)*\"|'[^']*'|\\$\\([^)]*\\)|[^\\s;|&\"'])+";
const MIXED_CASE_TOKEN = /\b(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g;
const LONG_HEX = /\b[0-9a-f]{32,}\b/g;
const SHELL_WORD = /(?:^|[\s|;&(`])(?:ba|z|da|k)?sh(?=[\s|;&)]|$)/;
const SHELL_C = /(?:^|[\s;&|(])(?:ba|z|da|k)?sh(?:\s+-\w+)*\s+-\w*c\s*$/;

function mapHost(host: string, kept: readonly string[]): string {
  const h = host.toLowerCase();
  if (h.endsWith(".visualstudio.com")) return "org.visualstudio.com";
  return kept.some((k) => h === k || h.endsWith(`.${k}`)) ? h : "host.invalid";
}

function scrubUrl(url: string, kept: readonly string[]): string {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]*)([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i.exec(url);
  if (m === null) return url;
  const host = (m[2] as string).replace(/:\d+$/, "");
  const segments = m[3] === "" ? [] : (m[3] as string).split("/").slice(1);
  const scrubbedPath = segments.length === 0 ? "" : `/${segments.map((s) => (s === "" || s.startsWith("__") || KEEP_SEGMENT.test(s) ? s : "__S__")).join("/")}`;
  return `${m[1]}://${mapHost(host, kept)}${scrubbedPath}${m[4] === undefined ? "" : "?__Q__"}`;
}

/** Blank the body of every heredoc that no shell reads; shell-fed bodies are code and stay. */
function scrubHeredocs(command: string): string {
  const lines = command.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    out.push(line);
    const delimiters: { strip: boolean; name: string }[] = [];
    for (const m of line.matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) delimiters.push({ strip: m[1] === "-", name: m[3] as string });
    if (delimiters.length === 0) continue;
    const keep = SHELL_WORD.test(line);
    for (const d of delimiters) {
      let blanked = false;
      while (i + 1 < lines.length) {
        const next = lines[i + 1] as string;
        const compare = d.strip ? next.replace(/^\t+/, "") : next;
        i++;
        if (compare === d.name) {
          out.push(next);
          break;
        }
        if (keep) out.push(next);
        else if (!blanked) {
          out.push("__TEXT__");
          blanked = true;
        }
      }
    }
  }
  return out.join("\n");
}

/**
 * Replace the body of every long quoted string with __TEXT__. A quote that opens inside a
 * `$(...)` pairs with the next one in that substitution, so the walk follows substitution
 * nesting instead of pairing quotes with a regular expression. A string holding a
 * substitution is code and is kept (its own nested strings are still handled), as is the
 * string after `sh -c`. An unterminated quote is copied through unchanged.
 */
function blankLongQuoted(input: string): string {
  let i = 0;

  function singleQuoted(): string {
    const end = input.indexOf("'", i + 1);
    if (end === -1) return input[i++] as string;
    const span = input.slice(i, end + 1);
    const before = input.slice(0, i);
    i = end + 1;
    return span.length - 2 <= LONG_QUOTED || SHELL_C.test(before) ? span : "'__TEXT__'";
  }

  function doubleQuoted(): string {
    const start = i;
    const before = input.slice(0, i);
    let body = "";
    let hasSubstitution = false;
    i++;
    while (i < input.length && input[i] !== '"') {
      if (input[i] === "\\" && i + 1 < input.length) {
        body += input.slice(i, i + 2);
        i += 2;
      } else if (input[i] === "$" && input[i + 1] === "(") {
        hasSubstitution = true;
        i += 2;
        body += `$(${command(true)}`;
      } else body += input[i++];
    }
    if (i >= input.length) {
      i = start + 1;
      return '"';
    }
    i++;
    if (hasSubstitution || body.length <= LONG_QUOTED || SHELL_C.test(before)) return `"${body}"`;
    return '"__TEXT__"';
  }

  /** Walk shell text; inside a substitution, stop after its closing parenthesis. */
  function command(inSubstitution: boolean): string {
    let out = "";
    let depth = 0;
    while (i < input.length) {
      const c = input[i];
      if (c === "'") out += singleQuoted();
      else if (c === '"') out += doubleQuoted();
      else if (c === "\\" && i + 1 < input.length) {
        out += input.slice(i, i + 2);
        i += 2;
      } else if (c === "$" && input[i + 1] === "(") {
        i += 2;
        out += `$(${command(true)}`;
      } else if (c === "(") {
        depth++;
        out += input[i++];
      } else if (c === ")") {
        if (inSubstitution && depth === 0) {
          i++;
          return `${out})`;
        }
        if (depth > 0) depth--;
        out += input[i++];
      } else out += input[i++];
    }
    return out;
  }

  return command(false);
}

/** Case-insensitive patterns for names the scrubber cannot infer (an organization, a project, a person). */
function wordPatterns(words?: readonly string[] | null): RegExp[] {
  return (words || []).filter((w) => w !== "").map((w) => new RegExp(w, "gi"));
}

/**
 * Patterns for the names of cloned repositories, taken from a directory listing at run
 * time, so no name is ever stored in this tool. Longest first, so a name that extends
 * another is replaced whole.
 */
function repoPatterns(repoNames?: readonly string[] | null): RegExp[] {
  return (repoNames || [])
    .filter((n) => n.length >= 4)
    .sort((a, b) => b.length - a.length)
    .map((n) => new RegExp(`(?<![A-Za-z0-9_.-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`, "g"));
}

export function scrubCommand(command: string, words?: readonly string[] | null, repoNames?: readonly string[] | null): string {
  const kept = PUBLIC_HOSTS;
  let s = scrubHeredocs(String(command));
  for (const re of wordPatterns(words)) s = s.replace(re, "__S__");
  for (const re of repoPatterns(repoNames)) s = s.replace(re, "__REPO__");

  // Secrets first, while their shapes are intact.
  s = s
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "__SECRET__")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "__SECRET__")
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "__SECRET__")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "__SECRET__")
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, "__SECRET__")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "__SECRET__")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, "Bearer __SECRET__")
    .replace(new RegExp(`\\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY|PAT)[A-Z0-9_]*)=(?!__SECRET__)${WORD}`, "g"), "$1=__SECRET__")
    .replace(new RegExp(`(--?(?:password|passwd|token|secret|api-key|apikey|auth)(?:=|\\s+))(?!__SECRET__)${WORD}`, "g"), "$1__SECRET__")
    // A key=value pair whose key names a secret, in any case (`password=...`), and the password of programs that take it as -p.
    .replace(/\b((?:password|passwd|pwd|secret|api[_-]?key)=)(?!__SECRET__)(?:"[^"]*"|'[^']*'|[^\s"'`;|&)]+)/gi, "$1__SECRET__")
    // A pair inside one quoted string, whose value may hold spaces (`"secret=a b c"`), then `-u user:pass`, and the -p of a login command.
    .replace(/(["'])([^"'\n]*?\b(?:password|passwd|pwd|secret|api[_-]?key)=)[^"'\n]*\1/gi, "$1$2__SECRET__$1")
    .replace(/(\s(?:-u|--user)(?:=|\s+))([^\s:"'`;|&)]+):(?!__SECRET__)[^\s"'`;|&)]+/g, "$1$2:__SECRET__")
    .replace(/\b(login\b[^|;&\n]*?\s(?:-p|--password)\s*)(?!__SECRET__)(?:"[^"]*"|'[^']*'|[^\s"'`;|&)]+)/g, "$1__SECRET__")
    .replace(/\b(sshpass\s+-p\s*)(?!__SECRET__)(?:"[^"]*"|'[^']*'|[^\s"'`;|&)]+)/g, "$1__SECRET__")
    .replace(/\b(mysql|mysqldump|mysqladmin)(\s+(?:[^|;&\n]*\s)?)-p(?!__SECRET__)(?:"[^"]*"|'[^']*'|[^\s"'`;|&)]+)/g, "$1$2-p__SECRET__")
    // Up to the last @ before the path, so a password that holds an @ is not left half showing.
    .replace(/(?<=:\/\/)[^/\s]*@/g, "__CRED__@");

  // scp-style remotes, then URLs, before emails and repository names.
  s = s.replace(/\b[A-Za-z0-9._-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,}):(?!\/\/)[A-Za-z0-9._/~-]+/g, (_m: string, host: string) => `git@${mapHost(host, kept)}:__PATH__`);
  s = s.replace(/\b(?:https?|ssh|git):\/\/[^\s"'`)<>|;]+/g, (u: string) => scrubUrl(u, kept));
  s = s.replace(/\b[A-Za-z0-9._%+-]+@(?!host\.invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "__EMAIL__");

  // Names in paths.
  s = s
    .replace(/\/home\/(?!user\b)[^/\s'"`;|&\\)]+/g, "/home/user")
    .replace(/\/Users\/(?!user\b)[^/\s'"`;|&\\)]+/g, "/Users/user")
    .replace(/\/workspaces\/(?!ws\b)[^/\s'"`;|&\\)]+/g, "/workspaces/ws")
    .replace(/\brepos\/(?!__)[^/\s'"`;|&\\)]+/g, "repos/__REPO__");

  // Organization identifiers no rule can know by name (the organization, its repository
  // families) are passed with --word; these cover the shapes that carry them.
  s = s
    .replace(/\/tmp\/claude-\d+\/[^\s'"`;|&\\)]*/g, "/tmp/claude-ws/__PATH__")
    .replace(/(\bDEVENV_REPO=)(?!__)[^\s'"`;|&)]+/g, "$1__S__/__REPO__")
    .replace(/(--project(?:=|\s+)|\bproject=)(?!__)[^\s'"`;|&)]+/g, "$1__S__");

  // Free text: message flags (the short -m only for git), then long quoted strings.
  const flags = /\bgit\b/.test(s) && /\b(?:commit|tag|merge|stash|notes|revert|rebase|am)\b/.test(s) ? "-m|--message" : "--message";
  s = s.replace(new RegExp(`(\\s(?:${flags}|--body|--title|--description|--notes|--comment|--subject)(?:=|\\s+))("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s"'\`;|&)<>]+)`, "g"), '$1"__TEXT__"');
  s = blankLongQuoted(s);

  // Hashes and anything still shaped like a secret.
  s = s.replace(/\b(?:[0-9a-f]{40}|[0-9a-f]{64})\b/g, "__SHA__");
  // Tracker ids: the issue or pull request a wrapper names, an --issue value, and any
  // long number (a hosted tracker's work-item ids run to six digits and more).
  s = s
    .replace(/(\b(?:issue|pr|project)-[a-z-]+\s+)\d+\b/g, "$1__ID__")
    .replace(/(--(?:issue|pr|number)(?:=|\s+))\d+\b/g, "$1__ID__")
    .replace(/(?<![\w.])\d{5,}(?![\w.])/g, "__ID__");
  // A token that looks random: mixed case with a digit, or a long run of hex. A long
  // file name or path is lower case or separated by slashes and dots, so it is not one.
  s = s.replace(MIXED_CASE_TOKEN, "__SECRET__").replace(LONG_HEX, "__SECRET__");
  return s;
}

// ---------------------------------------------------------------------------
// The secret scan: reports a pattern name and a line number, never the value.
// ---------------------------------------------------------------------------

const SCAN: [string, RegExp][] = [
  ["provider-token", /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})/],
  ["aws-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["bearer-value", /\bBearer\s+(?!__SECRET__)[A-Za-z0-9._~+/=-]{16,}/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["url-credentials", /:\/\/(?!__CRED__@)[^/\s@]+@/],
  ["email-address", /\b[A-Za-z0-9._%+-]+@(?!host\.invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ["home-path", /\/(?:home|Users)\/(?!user\b)[^/\s'"`]+/],
  ["workspace-path", /\/workspaces\/(?!ws\b)[^/\s'"`]+/],
  ["long-hex", /\b[0-9a-f]{32,}\b/],
  ["long-secret", /\b(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/],
];

export function scanForSecrets(text: unknown, words?: readonly string[] | null, repoNames?: readonly string[] | null): { line: number; pattern: string }[] {
  const findings: { line: number; pattern: string }[] = [];
  const named: [string, RegExp][] = wordPatterns(words)
    .map((re): [string, RegExp] => ["named-word", new RegExp(re.source, "i")])
    .concat(repoPatterns(repoNames).map((re): [string, RegExp] => ["repo-name", new RegExp(re.source)]));
  String(text).split("\n").forEach((line, i) => {
    for (const [name, re] of SCAN.concat(named)) {
      if (re.test(line)) {
        findings.push({ line: i + 1, pattern: name });
        break;
      }
    }
  });
  return findings;
}

// ---------------------------------------------------------------------------
// The corpus
// ---------------------------------------------------------------------------

export function buildCorpus(items: readonly TerminalCommand[], words?: readonly string[] | null, repoNames?: readonly string[] | null): Corpus {
  const counts: Corpus["counts"] = { extracted: items.length, kept: 0, duplicates: 0, dropped: {} };
  const seen = new Set<string>();
  const records: CorpusRecord[] = [];
  const drop = (why: string): void => {
    counts.dropped[why] = (counts.dropped[why] || 0) + 1;
  };
  for (const item of items) {
    // The commands that build and inspect the corpus carry the very identifiers being
    // scrubbed (they search for them), so they never belong in it.
    if (SELF_REFERENCE.test(item.command)) {
      drop("self-reference");
      continue;
    }
    const command = scrubCommand(item.command, words, repoNames);
    if (command.length > MAX_LENGTH) {
      drop("oversize");
      continue;
    }
    if (scanForSecrets(command, words, repoNames).length > 0) {
      drop("residual");
      continue;
    }
    if (seen.has(command)) {
      counts.duplicates++;
      continue;
    }
    seen.add(command);
    const record: CorpusRecord = { id: `replay-${String(records.length + 1).padStart(4, "0")}`, source: item.source, command };
    // Denials are labelled for the reviewer; `compare` lists them, and each one is a
    // correct block or a rule defect to report, never silently accepted.
    if (decide(command)) record.expect = "deny";
    records.push(record);
  }
  counts.kept = records.length;
  return { records, counts };
}

export function serializeCorpus(corpus: Corpus, meta?: Record<string, unknown>): string {
  const header = { meta: Object.assign({ format: FORMAT, scrub: 1, signedOff: false, counts: corpus.counts }, meta || {}) };
  return `${[header, ...corpus.records].map((r) => JSON.stringify(r)).join("\n")}\n`;
}

export function parseCorpus(jsonl: unknown): { meta: unknown; records: Record<string, unknown>[] } {
  let meta: unknown = null;
  const records: Record<string, unknown>[] = [];
  for (const line of String(jsonl).split("\n")) {
    if (line.trim() === "") continue;
    const d = JSON.parse(line) as Record<string, unknown>;
    if (d["meta"] !== undefined) meta = d["meta"];
    else records.push(d);
  }
  return { meta, records };
}

// The scrub writes every workspace path as /workspaces/ws, so a scrubbed command is judged as if
// that were the workspace: a fixed root, no file system to consult, a session started at the root.
const REPLAY_ROOT = "/workspaces/ws";

function judge(command: string, extra: Record<string, unknown>, options?: RunOptions): boolean {
  const { run } = require("./engine.ts") as typeof EngineModule;
  const payload = JSON.stringify(Object.assign({ session_id: "replay", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, extra));
  return run(payload, options).exitCode === 2;
}

/** True when the engine denies a scrubbed command, judged in the scrubbed workspace. */
export function decide(command: string): boolean {
  // The unlisted-command setting is fixed at allow: a corpus label records the tier rule's answer, never one user's setting.
  return judge(command, { cwd: REPLAY_ROOT }, { workspace: { root: REPLAY_ROOT, realRoot: REPLAY_ROOT }, realpath: (p) => p, unlisted: { mode: "allow", problem: null } });
}

/** True when the engine denies a raw command, judged in the workspace this tool runs in. */
export function decideRaw(command: string): boolean {
  return judge(command, {}, undefined);
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

function defaultSources(): string[] {
  const out: string[] = [];
  const claude = join(homedir(), ".claude", "projects");
  const copilot = join(homedir(), ".copilot", "session-state");
  for (const root of [claude, copilot]) out.push(root);
  return out;
}

function collect(paths: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (p: string): void => {
    let st: Stats;
    try {
      st = statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e));
    else if (p.endsWith(".jsonl")) files.push(p);
  };
  for (const p of paths.length > 0 ? paths : defaultSources()) walk(p);
  return files;
}

/**
 * The local git identity as words to blank: each part of user.name and the local part of
 * user.email. Read at run time, so the person's name is never stored in this tool.
 */
function identityWords(): string[] {
  const get = (key: string): string => {
    try {
      return execFileSync("git", ["config", "--get", key], { encoding: "utf8" }).trim();
    } catch {
      return "";
    }
  };
  const parts = get("user.name").split(/\s+/).concat((get("user.email").split("@")[0] as string).split(/[._+-]/));
  return [...new Set(parts.filter((p) => p.length >= 3).map((p) => p.toLowerCase()))].map((p) => `\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
}

/** Directory names under each repos folder; DEVENV_ROOT/repos when none is given. */
export function repoNamesFrom(dirs: readonly string[]): string[] {
  const roots = dirs.length > 0 ? dirs : process.env.DEVENV_ROOT ? [join(process.env.DEVENV_ROOT, "repos")] : [];
  const names = new Set<string>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const e of readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".")) names.add(e.name);
  }
  return [...names];
}

function usage(): void {
  process.stdout.write(`Usage: replay-corpus.ts extract [--out FILE] [--word REGEX]... [--repos-dir DIR]... [PATH...]
       replay-corpus.ts compare [--word REGEX]... [--repos-dir DIR]... [PATH...]
       replay-corpus.ts scan [--word REGEX]... [--repos-dir DIR]... FILE
       replay-corpus.ts usage-errors [PATH...]

Build, compare and scan the command guard's replay corpus. Reads transcripts
read-only; only scrubbed text is ever written or printed. With no PATH, the local
Claude (~/.claude/projects) and Copilot (~/.copilot/session-state) folders are used.

  extract   scrub, deduplicate and write the corpus (to FILE, or standard output).
            The header says signedOff: false; review the output, then set it to true.
  compare   judge each raw command and its scrubbed form with the engine and report
            where the decisions differ, plus every denied command (scrubbed).
  scan      run the secret scan over FILE; exit 1 when it finds anything.
  usage-errors  count, per workspace tool, the invocations that ended with a misuse
            exit (code 2). Prints tool names and counts only, never a command or output.

  The local git identity (each part of user.name, the local part of user.email) is
  always blanked and scanned for.

  --repos-dir DIR  blank the name of every directory in DIR (cloned repositories) and
            have the scan flag it. Repeatable; defaults to $DEVENV_ROOT/repos.
  --word REGEX  blank every case-insensitive match of REGEX, and have the scan flag it:
            for names no rule can infer, such as an organization, its repository naming
            families or a person. Repeatable. Nothing organization-specific lives in this
            tool; pass the names at extract time.
`);
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const arg = (i: number): string => rest[i] ?? "";
  if (cmd === undefined || cmd === "--help" || cmd === "-h") {
    usage();
    return 0;
  }
  if (cmd === "usage-errors") {
    const total = new Map<string, number>();
    for (const f of collect(rest)) for (const [tool, n] of countUsageErrors(readFileSync(f, "utf8"))) total.set(tool, (total.get(tool) ?? 0) + n);
    const rows = [...total].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [tool, n] of rows) process.stdout.write(`${String(n).padStart(5)}  ${tool}\n`);
    process.stdout.write(`${rows.reduce((a, r) => a + r[1], 0)} usage error(s) across ${rows.length} tool(s)\n`);
    return 0;
  }
  if (cmd === "scan") {
    const scanWords: string[] = [];
    const scanRepoDirs: string[] = [];
    const scanFiles: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--word") scanWords.push(arg(++i));
      else if (rest[i] === "--repos-dir") scanRepoDirs.push(arg(++i));
      else scanFiles.push(arg(i));
    }
    if (scanFiles.length !== 1) {
      process.stderr.write("scan needs exactly one FILE\n");
      return 2;
    }
    const found = scanForSecrets(readFileSync(scanFiles[0] as string, "utf8"), scanWords.concat(identityWords()), repoNamesFrom(scanRepoDirs));
    for (const f of found) process.stdout.write(`line ${f.line}: ${f.pattern}\n`);
    process.stdout.write(found.length === 0 ? "clean\n" : `${found.length} finding(s)\n`);
    return found.length === 0 ? 0 : 1;
  }
  if (cmd !== "extract" && cmd !== "compare") {
    process.stderr.write(`unknown command: ${cmd}\n`);
    return 2;
  }
  let out: string | null = null;
  const paths: string[] = [];
  const words: string[] = [];
  const repoDirs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--out") out = rest[++i] ?? null;
    else if (rest[i] === "--word") words.push(arg(++i));
    else if (rest[i] === "--repos-dir") repoDirs.push(arg(++i));
    else paths.push(arg(i));
  }
  const repoNames = repoNamesFrom(repoDirs);
  words.push(...identityWords());
  process.stderr.write(`repository names blanked: ${repoNames.length}; identity words: ${identityWords().length}\n`);
  const items: TerminalCommand[] = [];
  for (const f of collect(paths)) items.push(...extractCommands(readFileSync(f, "utf8")));

  if (cmd === "extract") {
    const corpus = buildCorpus(items, words, repoNames);
    const text = serializeCorpus(corpus);
    if (out === null) process.stdout.write(text);
    else writeFileSync(out, text);
    process.stderr.write(`extracted ${corpus.counts.extracted}, kept ${corpus.counts.kept}, duplicates ${corpus.counts.duplicates}, dropped ${JSON.stringify(corpus.counts.dropped)}\n`);
    return 0;
  }

  // compare: raw text is judged but never printed.
  const corpus = buildCorpus(items, words, repoNames);
  let rawDenied = 0;
  const differs: { scrubbed: string; raw: boolean; clean: boolean }[] = [];
  const denied: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const scrubbed = scrubCommand(item.command, words, repoNames);
    if (seen.has(scrubbed)) continue;
    seen.add(scrubbed);
    const raw = decideRaw(item.command);
    const clean = decide(scrubbed);
    if (raw) rawDenied++;
    if (raw !== clean) differs.push({ scrubbed, raw, clean });
    if (clean) denied.push(scrubbed);
  }
  process.stdout.write(`commands: ${items.length} extracted, ${corpus.counts.kept} kept after scrubbing\n`);
  process.stdout.write(`denied: ${rawDenied} raw, ${denied.length} scrubbed; decisions that differ: ${differs.length}\n`);
  for (const d of differs) process.stdout.write(`DIFFERS raw=${d.raw ? "deny" : "allow"} scrubbed=${d.clean ? "deny" : "allow"}: ${d.scrubbed}\n`);
  for (const d of denied) process.stdout.write(`DENIED: ${d}\n`);
  return differs.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
