// parse.ts — a shell-aware command parser for the command guard.
//
// parseCommand(text) turns a command string into the ordered list of programs it
// would run, so a rule can judge `git commit` however it is written: after a
// chain, inside a subshell or a substitution, under `bash -c`, behind `command`,
// `env`, `sudo` or `xargs`, with a `\` before it, or fed to a shell on a heredoc.
// A regular expression cannot do this; on a real command corpus a parser blocked
// no valid command where a regex blocked several.
//
// No dependencies beyond Node's path module: it runs inside a host's hook process on every
// terminal command, so it must be fast, and it must never throw or hang whatever
// it is given. It reads text and returns data; it never runs anything.
//
// Result: { invocations, problems }
//   invocation: {
//     program   resolved base name ("git"), or null when the program word is built
//               from an expansion or a glob and cannot be known (dynamic: true)
//     args      the argument words, quotes removed, expansions kept as text
//     env       leading VAR=value assignments (also those given to `env`)
//     cwd       the cd in effect: null, { path } or { unresolvable: true }
//     vars      the literal values each variable may hold where the command runs
//     wrappers  wrapper programs seen through, outermost first (command, env, ...)
//     via       how the text was reached when nested: shell-c, eval, substitution,
//               process-substitution, heredoc-script, find-exec
//     dynamic   true when the program could not be resolved
//     heredoc   { delimiter, quoted, body } read by this command, or null
//     redirects the redirections, as text; never part of args
//   }
//   problems: strings describing what could not be parsed (unterminated quote,
//   substitution or heredoc; nesting past the depth limit). The parser keeps going
//   and returns what it found, so a caller can decide how to treat the gap.
//
// Known limits, by design: shell functions and aliases defined elsewhere, `source`d
// files, and a program name assembled at run time are not resolvable.
import { posix } from "node:path";

/** The cd in effect: null (none), { path }, or { unresolvable: true }. */
export interface Cwd {
  path?: string;
  unresolvable?: true;
  /** The `cd` target as written when it could not be resolved (`~/.config/devenv`, `$XDG_CONFIG_HOME/devenv`). */
  text?: string;
}

export interface Heredoc {
  delimiter: string;
  quoted: boolean;
  body: string;
}

/** The literal values each variable the command assigns may hold at one point of it: more than one when an assignment may not have run. */
export type Vars = ReadonlyMap<string, readonly string[]>;

export interface Invocation {
  program: string | null;
  /** The program word as written when it named a path (`./run.sh`, `tools/x`): `program` is its file name alone. Absent for a bare name. */
  programPath?: string;
  args: string[];
  env: Record<string, string>;
  cwd: Cwd | null;
  vars: Vars;
  wrappers: string[];
  via: string[];
  dynamic: boolean;
  heredoc: Heredoc | null;
  redirects: string[];
}

export interface ParseResult {
  invocations: Invocation[];
  problems: string[];
}

interface Sub {
  text: string;
  kind: string;
}
interface Word {
  t: "word";
  value: string;
  quoted: boolean;
  dynamic: boolean;
  glob: boolean;
  subs: Sub[];
}
interface HeredocRef extends Heredoc {
  strip: boolean;
}
type Token =
  | Word
  | { t: "op"; v: string }
  | { t: "redir"; op: string; fd: string }
  | { t: "heredoc"; ref: HeredocRef; fd: string };
interface Redir {
  op: string;
  fd: string;
  target: Word | null;
}
/** What the builder carries for one command: its environment, wrappers, heredoc and redirections. */
interface Base {
  carry: string | null;
  out: string | null;
  env: Record<string, string>;
  /** The variables a shell started by this command sees: those in force plus its own leading assignments. */
  vars: Vars;
  wrappers: string[];
  via: string[];
  heredoc: HeredocRef | null;
  redirects: string[];
}
interface Ctx {
  out: ParseResult;
  maxDepth: number;
  depth: number;
  via: string[];
  cwd: Cwd | null;
  vars: Vars;
  /** How many compound commands (`if`, a loop, `case`, a function body) are open: an assignment inside one may not run. */
  compound: number;
}

export const MAX_DEPTH = 8;
export const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "fish", "csh", "tcsh"]);
// Words that only shape control flow: skipped so the command after them is seen.
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "esac"]);
// A segment that starts with these runs no command of its own.
const SKIP_SEGMENT = new Set(["for", "select", "case", "function"]);
const COMPOUND_OPEN = new Set(["if", "while", "until", "{"]);
const COMPOUND_CLOSE = new Set(["fi", "done", "esac", "}"]);
// Builtins whose `NAME=value` arguments assign in the running shell.
const DECLARERS = new Set(["export", "local", "declare", "typeset", "readonly"]);
const XARGS_SHORT_WITH_ARG = new Set(["I", "n", "P", "L", "d", "s", "a", "E"]);
const XARGS_LONG_WITH_ARG = new Set(["--max-args", "--max-procs", "--max-lines", "--delimiter", "--arg-file", "--eof", "--max-chars"]);
const SUDO_SHORT_WITH_ARG = new Set(["u", "g", "h", "p", "C", "D", "r", "t", "T", "U"]);

// ---------------------------------------------------------------------------
// Scanning helpers: find where a substitution, brace expansion or backtick ends.
// Each returns the index of the closing character, or -1 when it never closes.
// ---------------------------------------------------------------------------

function findBacktick(text: string, i: number): number {
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === "`") return i;
    else i++;
  }
  return -1;
}

function skipDouble(text: string, i: number): number {
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === '"') return i + 1;
    else if (c === "$" && text[i + 1] === "(") {
      const end = scanParen(text, i + 2);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === "`") {
      const end = findBacktick(text, i + 1);
      if (end === -1) return -1;
      i = end + 1;
    } else i++;
  }
  return -1;
}

/** i is at the first body line of the heredocs in `pending`: return the index past the last closing line, or -1 when one never
 *  closes. Bash also takes a closing line that the `)` of the substitution follows directly (`EOF)`). */
function skipHeredocBodies(text: string, i: number, pending: { delimiter: string; strip: boolean }[]): number {
  for (const { delimiter, strip } of pending) {
    for (;;) {
      if (i >= text.length) return -1;
      const newline = text.indexOf("\n", i);
      const eol = newline === -1 ? text.length : newline;
      let start = i;
      if (strip) while (text[start] === "\t") start++;
      const closes = text.startsWith(delimiter, start);
      const after = start + delimiter.length;
      if (closes && text[after] === ")") {
        i = after;
        break;
      }
      i = eol + 1;
      if (closes && after === eol) break;
    }
  }
  return i;
}

/** i is just past an opening "(": return the index of its matching ")". */
function scanParen(text: string, i: number): number {
  const from = i;
  let depth = 1;
  // The depth of an open `((`, where `<<` shifts and `#` is a digit base; 0 outside one.
  let arithmetic = 0;
  const heredocs: { delimiter: string; strip: boolean }[] = [];
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === '"') {
      i = skipDouble(text, i + 1);
      if (i === -1) return -1;
    } else if (c === "`") {
      const end = findBacktick(text, i + 1);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === "$" && text[i + 1] === "{") {
      const end = scanBrace(text, i + 2);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === "(") {
      depth++;
      if (arithmetic === 0 && (text[i - 1] === "(" || text[i + 1] === "(")) arithmetic = depth;
      i++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return i;
      if (depth < arithmetic) arithmetic = 0;
      i++;
    } else if (c === "#" && arithmetic === 0 && (i === from || /[\s;|&(]/.test(text[i - 1] as string))) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "<" && text[i + 1] === "<" && arithmetic === 0) {
      if (text[i + 2] === "<") {
        i += 3;
        continue;
      }
      const strip = text[i + 2] === "-";
      i += strip ? 3 : 2;
      while (text[i] === " " || text[i] === "\t") i++;
      const d = readDelimiter(text, i);
      heredocs.push({ delimiter: d.value, strip });
      i = d.end;
    } else if (c === "\n" && heredocs.length > 0) {
      i = skipHeredocBodies(text, i + 1, heredocs);
      if (i === -1) return -1;
      heredocs.length = 0;
    } else i++;
  }
  return -1;
}

/** i is just past "${": return the index of its matching "}". Only another "${" nests; a lone "{" is text, and so is
 *  anything in quotes. */
function scanBrace(text: string, i: number): number {
  let depth = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === "'" || c === "`") {
      const end = c === "'" ? text.indexOf("'", i + 1) : findBacktick(text, i + 1);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === '"') {
      i = skipDouble(text, i + 1);
      if (i === -1) return -1;
    } else if (c === "$" && text[i + 1] === "(") {
      const end = scanParen(text, i + 2);
      if (end === -1) return -1;
      i = end + 1;
    } else if (c === "$" && text[i + 1] === "{") {
      depth++;
      i += 2;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return i;
      i++;
    } else i++;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

function newWord(): Word {
  return { t: "word", value: "", quoted: false, dynamic: false, glob: false, subs: [] };
}

/** text[i] === "$": append the expansion to word w; return the next index. */
function dollar(text: string, i: number, w: Word, problems: string[]): number {
  const nx = text[i + 1];
  if (nx === "(") {
    const arithmetic = text[i + 2] === "(";
    const end = scanParen(text, i + 2);
    w.dynamic = true;
    if (end === -1) {
      problems.push("unterminated substitution");
      if (!arithmetic) w.subs.push({ text: text.slice(i + 2), kind: "substitution" });
      w.value += text.slice(i);
      return text.length;
    }
    if (!arithmetic) w.subs.push({ text: text.slice(i + 2, end), kind: "substitution" });
    w.value += text.slice(i, end + 1);
    return end + 1;
  }
  if (nx === "{") {
    const end = scanBrace(text, i + 2);
    w.dynamic = true;
    if (end === -1) {
      problems.push("unterminated expansion");
      w.value += text.slice(i);
      return text.length;
    }
    w.value += text.slice(i, end + 1);
    return end + 1;
  }
  if (nx !== undefined && /[A-Za-z_0-9@*#?!$-]/.test(nx)) w.dynamic = true;
  w.value += "$";
  return i + 1;
}

/** text[i] === "`": append the backtick substitution to word w; return the next index. */
function backtick(text: string, i: number, w: Word, problems: string[]): number {
  const end = findBacktick(text, i + 1);
  w.dynamic = true;
  if (end === -1) {
    problems.push("unterminated substitution");
    w.subs.push({ text: text.slice(i + 1), kind: "substitution" });
    w.value += text.slice(i);
    return text.length;
  }
  w.subs.push({ text: text.slice(i + 1, end).replace(/\\`/g, "`"), kind: "substitution" });
  w.value += text.slice(i, end + 1);
  return end + 1;
}

/** Read a heredoc delimiter word starting at i: { value, quoted, end }. */
function readDelimiter(text: string, i: number): { value: string; quoted: boolean; end: number } {
  let value = "";
  let quoted = false;
  while (i < text.length && !/[\s;|&()<>]/.test(text[i] as string)) {
    const c = text[i];
    if (c === "'" || c === '"') {
      quoted = true;
      const end = text.indexOf(c, i + 1);
      if (end === -1) {
        value += text.slice(i + 1);
        return { value, quoted, end: text.length };
      }
      value += text.slice(i + 1, end);
      i = end + 1;
    } else if (c === "\\") {
      quoted = true;
      value += text[i + 1] === undefined ? "" : text[i + 1];
      i += 2;
    } else {
      value += c;
      i++;
    }
  }
  return { value, quoted, end: i };
}

/** Consume the bodies of the heredocs opened on the line that just ended. */
function readHeredocBodies(text: string, i: number, pending: HeredocRef[], problems: string[]): number {
  for (const ref of pending) {
    let body = "";
    let closed = false;
    while (i < text.length) {
      let eol = text.indexOf("\n", i);
      const last = eol === -1;
      if (last) eol = text.length;
      let line = text.slice(i, eol);
      i = last ? text.length : eol + 1;
      if (ref.strip) line = line.replace(/^\t+/, "");
      if (line === ref.delimiter) {
        closed = true;
        break;
      }
      body += last ? line : `${line}\n`;
    }
    if (!closed) problems.push(`unterminated heredoc: ${ref.delimiter}`);
    ref.body = body;
  }
  pending.length = 0;
  return i;
}

function tokenize(text: string, problems: string[]): Token[] {
  const tokens: Token[] = [];
  const pending: HeredocRef[] = [];
  const n = text.length;
  let cur: Word | null = null;
  let i = 0;
  const flush = () => {
    if (cur !== null) tokens.push(cur);
    cur = null;
  };
  const op = (v: string): void => void tokens.push({ t: "op", v });

  while (i < n) {
    const c = text[i];
    if (c === "\\" && text[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === "\n") {
      flush();
      op("\n");
      i = readHeredocBodies(text, i + 1, pending, problems);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flush();
      i++;
      continue;
    }
    if (c === "#" && cur === null) {
      while (i < n && text[i] !== "\n") i++;
      continue;
    }
    if (c === ";") {
      flush();
      op(";");
      i++;
      continue;
    }
    if (c === "&") {
      flush();
      if (text[i + 1] === "&") {
        op("&&");
        i += 2;
      } else if (text[i + 1] === ">") {
        const append = text[i + 2] === ">";
        tokens.push({ t: "redir", op: append ? "&>>" : "&>", fd: "" });
        i += append ? 3 : 2;
      } else {
        op("&");
        i++;
      }
      continue;
    }
    if (c === "|") {
      flush();
      if (text[i + 1] === "|") {
        op("||");
        i += 2;
      } else if (text[i + 1] === "&") {
        op("|&");
        i += 2;
      } else {
        op("|");
        i++;
      }
      continue;
    }
    if (c === "(" || c === ")") {
      flush();
      op(c);
      i++;
      continue;
    }
    if ((c === "<" || c === ">") && text[i + 1] === "(") {
      const w = cur === null ? (cur = newWord()) : cur;
      const end = scanParen(text, i + 2);
      w.dynamic = true;
      if (end === -1) {
        problems.push("unterminated substitution");
        w.subs.push({ text: text.slice(i + 2), kind: "process-substitution" });
        w.value += text.slice(i);
        i = n;
      } else {
        w.subs.push({ text: text.slice(i + 2, end), kind: "process-substitution" });
        w.value += text.slice(i, end + 1);
        i = end + 1;
      }
      continue;
    }
    if (c === "<" || c === ">") {
      let fd = "";
      if (cur !== null && !cur.quoted && cur.subs.length === 0 && /^[0-9]+$/.test(cur.value)) {
        fd = cur.value;
        cur = null;
      } else flush();
      let operator = c;
      i++;
      if (c === "<") {
        if (text[i] === "<") {
          if (text[i + 1] === "<") {
            operator = "<<<";
            i += 2;
          } else if (text[i + 1] === "-") {
            operator = "<<-";
            i += 2;
          } else {
            operator = "<<";
            i++;
          }
        } else if (text[i] === "&") {
          operator = "<&";
          i++;
        } else if (text[i] === ">") {
          operator = "<>";
          i++;
        }
      } else if (text[i] === ">") {
        operator = ">>";
        i++;
      } else if (text[i] === "&") {
        operator = ">&";
        i++;
      } else if (text[i] === "|") {
        operator = ">|";
        i++;
      }
      if (operator === "<<" || operator === "<<-") {
        while (text[i] === " " || text[i] === "\t") i++;
        const d = readDelimiter(text, i);
        i = d.end;
        const ref = { delimiter: d.value, quoted: d.quoted, strip: operator === "<<-", body: "" };
        pending.push(ref);
        tokens.push({ t: "heredoc", ref, fd });
      } else tokens.push({ t: "redir", op: operator, fd });
      continue;
    }

    const w = cur === null ? (cur = newWord()) : cur;
    if (c === "'") {
      w.quoted = true;
      const end = text.indexOf("'", i + 1);
      if (end === -1) {
        problems.push("unterminated quote");
        w.value += text.slice(i + 1);
        i = n;
      } else {
        w.value += text.slice(i + 1, end);
        i = end + 1;
      }
    } else if (c === '"') {
      w.quoted = true;
      i++;
      let closed = false;
      while (i < n) {
        const d = text[i];
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === "\\") {
          const e = text[i + 1];
          if (e === undefined) {
            w.value += "\\";
            i++;
          } else if (e === "\n") i += 2;
          else {
            w.value += '$`"\\'.includes(e) ? e : `\\${e}`;
            i += 2;
          }
        } else if (d === "$") i = dollar(text, i, w, problems);
        else if (d === "`") i = backtick(text, i, w, problems);
        else {
          w.value += d;
          i++;
        }
      }
      if (!closed) problems.push("unterminated quote");
    } else if (c === "\\") {
      if (text[i + 1] === undefined) {
        w.value += "\\";
        i++;
      } else {
        w.value += text[i + 1];
        w.quoted = true;
        i += 2;
      }
    } else if (c === "$") {
      if (text[i + 1] === "'") {
        w.quoted = true;
        i += 2;
        let closed = false;
        while (i < n) {
          if (text[i] === "\\") {
            w.value += text.slice(i, i + 2);
            i += 2;
          } else if (text[i] === "'") {
            closed = true;
            i++;
            break;
          } else {
            w.value += text[i];
            i++;
          }
        }
        if (!closed) problems.push("unterminated quote");
      } else if (text[i + 1] === '"') i++;
      else i = dollar(text, i, w, problems);
    } else if (c === "`") i = backtick(text, i, w, problems);
    else {
      if (c === "*" || c === "?" || c === "[") w.glob = true;
      w.value += c;
      i++;
    }
  }
  flush();
  for (const ref of pending) problems.push(`unterminated heredoc: ${ref.delimiter}`);
  return tokens;
}

// ---------------------------------------------------------------------------
// Builder: tokens -> invocations
// ---------------------------------------------------------------------------

const isAssignment = (w: Word): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value);

const isKeyword = (w: Word): boolean => !w.dynamic && !w.quoted && KEYWORDS.has(w.value);

function setEnv(env: Record<string, string>, w: Word): void {
  const eq = w.value.indexOf("=");
  const key = w.value.slice(0, eq);
  if (key !== "__proto__") env[key] = w.value.slice(eq + 1);
}

const MAX_SPELLINGS = 64;

/** Every text a word can stand for: each `$name` or `${name}` with known literal values replaced by each of them. An
 *  unknown variable stays as written. Null when there are more than 64, too many to try. */
export function expandVars(word: string, vars: Vars): string[] | null {
  let out = [""];
  let last = 0;
  for (const m of word.matchAll(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
    const before = word.slice(last, m.index);
    const values = vars.get((m[1] ?? m[2]) as string) ?? [m[0]];
    if (out.length * values.length > MAX_SPELLINGS) return null;
    out = out.flatMap((o) => values.map((v) => o + before + v));
    last = m.index + m[0].length;
  }
  return out.map((o) => o + word.slice(last));
}

/** Both sets of possible values, for a point the shell may reach with either. */
function eitherVars(a: Vars, b: Vars): Vars {
  if (a === b) return a;
  const out = new Map(a);
  for (const [name, values] of b) out.set(name, [...new Set([...(out.get(name) ?? []), ...values])]);
  return out;
}

/** The variables after the assignment word `w`. A value that cannot be resolved leaves the earlier ones standing, so a
 *  known protected path is not forgotten; inside a compound command the new value joins the earlier ones. */
function assign(vars: Vars, w: Word, ctx: Ctx): Vars {
  const eq = w.value.indexOf("=");
  const values = expandVars(w.value.slice(eq + 1), vars);
  if (values === null) {
    ctx.out.problems.push("a variable with too many possible values");
    return vars;
  }
  const literal = values.filter((v) => !/[$`]/.test(v));
  if (literal.length === 0) return vars;
  const next = new Map(vars).set(w.value.slice(0, eq), literal);
  return ctx.compound > 0 || literal.length < values.length ? eitherVars(vars, next) : next;
}

function recurse(text: string, via: string, ctx: Ctx): void {
  if (ctx.depth + 1 > ctx.maxDepth) {
    const msg = `nesting deeper than ${ctx.maxDepth} levels: depth limit reached`;
    if (!ctx.out.problems.includes(msg)) ctx.out.problems.push(msg);
    return;
  }
  parseInto(text, { out: ctx.out, maxDepth: ctx.maxDepth, depth: ctx.depth + 1, via: ctx.via.concat([via]), cwd: ctx.cwd, vars: ctx.vars, compound: 0 });
}

function scanSubs(w: Word, ctx: Ctx): void {
  for (const s of w.subs) recurse(s.text, s.kind, ctx);
}

/** Substitutions an unquoted heredoc body would run when the shell expands it. */
function bodySubstitutions(body: string): string[] {
  const found = [];
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "\\") i += 2;
    else if (c === "$" && body[i + 1] === "(" && body[i + 2] !== "(") {
      const end = scanParen(body, i + 2);
      if (end === -1) {
        found.push(body.slice(i + 2));
        break;
      }
      found.push(body.slice(i + 2, end));
      i = end + 1;
    } else if (c === "`") {
      const end = findBacktick(body, i + 1);
      if (end === -1) {
        found.push(body.slice(i + 1));
        break;
      }
      found.push(body.slice(i + 1, end).replace(/\\`/g, "`"));
      i = end + 1;
    } else i++;
  }
  return found;
}

const baseName = (v: string): string => v.slice(v.lastIndexOf("/") + 1);

/** Skip the options of a wrapper program; return the index of its command, or null for a lookup. */
function skipWrapper(name: string, words: Word[], i: number, base: Base, ctx: Ctx): number | null {
  let j = i + 1;
  const w = (k: number): Word => words[k] as Word;
  const v = (k: number): string => w(k).value;
  if (name === "command") {
    let query = false;
    while (j < words.length && /^-/.test(v(j))) {
      if (/^-[a-zA-Z]*[vV]/.test(v(j))) query = true;
      j++;
    }
    return query ? null : j;
  }
  if (name === "env") {
    while (j < words.length) {
      const t = v(j);
      if (t === "--") return j + 1;
      if (t === "-S" || t === "--split-string") {
        const splitArg = words[j + 1];
        if (splitArg !== undefined) recurse(splitArg.value, "env-S", ctx);
        return words.length;
      }
      if (t.startsWith("--split-string=") || (t.startsWith("-S") && t.length > 2)) {
        recurse(t.startsWith("--") ? t.slice("--split-string=".length) : t.slice(2), "env-S", ctx);
        return words.length;
      }
      if (isAssignment(w(j))) {
        setEnv(base.env, w(j));
        j++;
      } else if (/^(-C|--chdir)$/.test(t) && words[j + 1] !== undefined) {
        // The directory applies to the wrapped command only, but is kept for the rest of the line: unresolvable, with its text.
        ctx.cwd = { unresolvable: true, text: v(j + 1) };
        j += 2;
      } else if (t.startsWith("--chdir=")) {
        ctx.cwd = { unresolvable: true, text: t.slice("--chdir=".length) };
        j++;
      } else if (/^-[uC]$/.test(t)) j += 2;
      else if (t.startsWith("-") && t.length > 1) j++;
      else break;
    }
    return j;
  }
  if (name === "sudo" || name === "doas") {
    while (j < words.length) {
      const t = v(j);
      if (t === "--") return j + 1;
      if (isAssignment(w(j))) {
        setEnv(base.env, w(j));
        j++;
        continue;
      }
      if (!t.startsWith("-") || t === "-") break;
      j += t.length === 2 && SUDO_SHORT_WITH_ARG.has(t[1] as string) ? 2 : 1;
    }
    return j;
  }
  if (name === "timeout") {
    while (j < words.length && v(j).startsWith("-")) j += /^-[sk]$/.test(v(j)) ? 2 : 1;
    return j < words.length ? j + 1 : j;
  }
  if (name === "nice" || name === "ionice" || name === "stdbuf") {
    while (j < words.length && v(j).startsWith("-")) {
      const t = v(j);
      const takesArg = name === "nice" ? t === "-n" : name === "ionice" ? /^-[cnp]$/.test(t) : /^-[ioe]$/.test(t);
      j += takesArg ? 2 : 1;
    }
    return j;
  }
  if (name === "xargs") {
    while (j < words.length && v(j).startsWith("-") && v(j) !== "-") {
      const t = v(j);
      if (t === "--") return j + 1;
      if (t.startsWith("--")) j += t.includes("=") || !XARGS_LONG_WITH_ARG.has(t) ? 1 : 2;
      else j += t.length === 2 && XARGS_SHORT_WITH_ARG.has(t[1] as string) ? 2 : 1;
    }
    return j;
  }
  // builtin, exec, nohup, setsid, time: skip leading options (exec -a takes a name, /usr/bin/time -f a format and -o a file).
  const takesArg = name === "exec" ? /^-a$/ : name === "time" ? /^-[fo]$/ : /^$/;
  while (j < words.length && /^-[A-Za-z-]*$/.test(v(j)) && v(j) !== "-") j += takesArg.test(v(j)) ? 2 : 1;
  return j;
}

const WRAPPERS = new Set(["command", "builtin", "exec", "env", "sudo", "doas", "nohup", "setsid", "time", "timeout", "nice", "ionice", "stdbuf", "xargs"]);

function record(ctx: Ctx, base: Base, program: string | null, dynamic: boolean, args: string[], programPath?: string): void {
  ctx.out.invocations.push({
    program,
    ...(programPath !== undefined ? { programPath } : {}),
    args,
    env: Object.assign({}, base.env),
    cwd: ctx.cwd,
    vars: ctx.vars,
    wrappers: base.wrappers.slice(),
    via: base.via.slice(),
    dynamic,
    heredoc: base.heredoc === null ? null : { delimiter: base.heredoc.delimiter, quoted: base.heredoc.quoted, body: base.heredoc.body },
    redirects: base.redirects.slice(),
  });
}

function afterCd(args: Word[], ctx: Ctx): void {
  let j = 0;
  while (j < args.length && !(args[j] as Word).dynamic && /^(?:--|-[PLe@]+)$/.test((args[j] as Word).value)) j++;
  const t = args[j];
  if (t === undefined || t.dynamic || t.glob || t.value === "-" || t.value.startsWith("~")) {
    ctx.cwd = t === undefined || t.value === "-" ? { unresolvable: true } : { unresolvable: true, text: t.value };
    return;
  }
  const cur = ctx.cwd !== null && ctx.cwd.path !== undefined ? ctx.cwd.path : null;
  if (ctx.cwd !== null && ctx.cwd.unresolvable && !posix.isAbsolute(t.value)) {
    // A relative cd from a place known only by its text extends the text (`cd ~/.config; cd devenv`).
    if (ctx.cwd.text !== undefined && !/[$`]/.test(ctx.cwd.text) && ctx.cwd.text !== "-") ctx.cwd = { unresolvable: true, text: posix.normalize(`${ctx.cwd.text}/${t.value}`) };
    return;
  }
  let next = t.value;
  if (!posix.isAbsolute(next) && cur !== null) next = posix.join(cur, next);
  next = posix.normalize(next);
  if (next.length > 1 && next.endsWith("/")) next = next.slice(0, -1);
  ctx.cwd = { path: next };
}

/** Read a shell's options: its first word that is not one, and whether a `c` among them makes that word the script text
 *  rather than a file. `o` and `O`, alone or in a cluster (`-euo pipefail`), take the next word. */
function shellOperand(args: Word[]): { operand: Word | null; isScript: boolean } {
  let isScript = false;
  let j = 0;
  for (; j < args.length; j++) {
    const v = (args[j] as Word).value;
    if (v === "--") {
      j++;
      break;
    }
    if (!/^[-+]/.test(v)) break;
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(v)) isScript = true;
    if (/^[-+][a-zA-Z]*[oO][a-zA-Z]*$/.test(v)) j++;
  }
  return { operand: args[j] ?? null, isScript };
}

function resolveWords(words: Word[], ctx: Ctx, base: Base): void {
  let i = 0;
  while (i < words.length) {
    const w = words[i] as Word;
    const name = baseName(w.value);
    if (isKeyword(w)) {
      i++;
      continue;
    }
    if (!w.dynamic && WRAPPERS.has(name)) {
      const next = skipWrapper(name, words, i, base, ctx);
      if (next === null) return;
      base.wrappers.push(name);
      i = next;
      continue;
    }
    break;
  }
  if (i >= words.length) {
    // A wrapper with no command (`exec 3> file`) still carries its redirections.
    if (base.redirects.length > 0) record(ctx, base, null, false, []);
    return;
  }

  const w = words[i] as Word;
  const rest = words.slice(i + 1);
  const args = rest.map((x) => x.value);
  const glob = w.glob && !/^\[\[?$/.test(w.value);
  if (w.dynamic || glob) {
    // A glob program word keeps its text, so a rule can ask whether the pattern could name a program it guards.
    record(ctx, base, null, true, args, glob ? w.value : undefined);
    return;
  }
  const program = baseName(w.value);
  record(ctx, base, program, false, args, w.value.includes("/") ? w.value : undefined);
  // The text this command writes, when it is literal: a following `| bash` runs it.
  if (program === "cat" && base.heredoc !== null) base.out = base.heredoc.body;
  else if (program === "echo" || program === "printf") base.out = args.filter((a) => !a.startsWith("-")).join(" ");

  if (DECLARERS.has(program)) for (const a of rest.filter(isAssignment)) ctx.vars = assign(ctx.vars, a, ctx);
  if (program === "cd") afterCd(rest, ctx);
  else if (program === "pushd" || program === "popd") {
    // The directory stack is not tracked, so where pushd lands is unresolvable; its literal target is kept as text.
    const t = program === "pushd" ? rest.find((a) => !a.dynamic && !a.glob && !a.value.startsWith("-") && !a.value.startsWith("+")) : undefined;
    ctx.cwd = t === undefined ? { unresolvable: true } : { unresolvable: true, text: t.value };
  }
  else if (program === "eval") {
    if (args.length > 0) recurse(args.join(" "), "eval", ctx);
  } else if (SHELLS.has(program)) {
    const { operand, isScript } = shellOperand(rest);
    // The shell started here has the command's own leading assignments in its environment.
    const inner = { ...ctx, vars: base.vars };
    if (operand !== null) {
      if (isScript) recurse(operand.value, "shell-c", inner);
    } else {
      if (base.heredoc !== null) recurse(base.heredoc.body, "heredoc-script", inner);
      else if (base.carry !== null) recurse(base.carry, "pipe-script", inner);
    }
  } else if (program === "find") {
    for (let j = 0; j < rest.length; j++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test((rest[j] as Word).value)) continue;
      let k = j + 1;
      while (k < rest.length && (rest[k] as Word).value !== ";" && (rest[k] as Word).value !== "+") k++;
      const inner = rest.slice(j + 1, k);
      if (inner.length > 0) {
        resolveWords(inner, ctx, { carry: null, out: null, env: {}, vars: ctx.vars, wrappers: [], via: ctx.via.concat(["find-exec"]), heredoc: null, redirects: [] });
      }
      j = k;
    }
  }
}

function emit(words: Word[], redirs: Redir[], heredocRef: HeredocRef | null, ctx: Ctx, carry: string | null): string | null {
  const base = {
    carry,
    out: null,
    env: {},
    vars: ctx.vars,
    wrappers: [],
    via: ctx.via,
    heredoc: heredocRef,
    redirects: redirs.map((r) => `${r.fd}${r.op}${r.target === null ? "" : r.target.value}`),
  };
  let i = 0;
  // Control-flow words come before the leading assignments: `then FOO=1 git push` runs git.
  for (; i < words.length && isKeyword(words[i] as Word); i++) {
    const v = (words[i] as Word).value;
    if (COMPOUND_OPEN.has(v)) ctx.compound++;
    else if (COMPOUND_CLOSE.has(v)) ctx.compound = Math.max(0, ctx.compound - 1);
  }
  while (i < words.length && isAssignment(words[i] as Word)) {
    setEnv(base.env, words[i] as Word);
    base.vars = assign(base.vars, words[i] as Word, ctx);
    scanSubs(words[i] as Word, ctx);
    i++;
  }
  const rest = words.slice(i);
  if (rest.length === 0) {
    // With no command to run them for, the assignments are the shell's own.
    ctx.vars = base.vars;
    // A command that is only redirections (`> file`, `{ > file; }`) writes: keep it as an invocation with no program.
    if (base.redirects.length > 0) record(ctx, base, null, false, []);
    return null;
  }
  const head = rest[0] as Word;
  if (!head.dynamic && !head.quoted && SKIP_SEGMENT.has(head.value)) {
    ctx.compound++;
    for (const w of rest) scanSubs(w, ctx);
    return null;
  }
  resolveWords(rest, ctx, base);
  for (const w of rest) scanSubs(w, ctx);
  return base.out;
}

function build(tokens: Token[], ctx: Ctx): void {
  let words: Word[] = [];
  let redirs: Redir[] = [];
  let heredocRef: HeredocRef | null = null;
  let expectTarget = false;
  let carry: string | null = null;
  let lastOut: string | null = null;
  // Variables as they stood where the running `&&`/`||` list may have stopped; null when every command so far surely ran.
  let skipped: Vars | null = null;
  const scopes: { cwd: Cwd | null; vars: Vars; skipped: Vars | null; joined: string }[] = [];
  // The `&&`, `||` or `|` that joins the next command to the last one.
  let joined = "";
  // The last token closed a group, so a line break after it ends the command.
  let closed = false;
  const settle = () => {
    if (skipped !== null) ctx.vars = eitherVars(ctx.vars, skipped);
    skipped = null;
  };
  const end = () => {
    lastOut = words.length > 0 || redirs.length > 0 || heredocRef !== null ? emit(words, redirs, heredocRef, ctx, carry) : null;
    if (heredocRef !== null && !heredocRef.quoted) {
      for (const s of bodySubstitutions(heredocRef.body)) recurse(s, "substitution", ctx);
    }
    words = [];
    redirs = [];
    heredocRef = null;
    expectTarget = false;
  };
  for (const t of tokens) {
    if (t.t === "word") {
      if (expectTarget) {
        (redirs[redirs.length - 1] as Redir).target = t;
        expectTarget = false;
        scanSubs(t, ctx);
      } else words.push(t);
    } else if (t.t === "redir") {
      redirs.push({ op: t.op, fd: t.fd, target: null });
      expectTarget = true;
    } else if (t.t === "heredoc") {
      if (heredocRef === null) heredocRef = t.ref;
      redirs.push({ op: "<<", fd: t.fd, target: null });
    } else if (t.v === "(") {
      end();
      carry = null;
      scopes.push({ cwd: ctx.cwd, vars: ctx.vars, skipped, joined });
      skipped = null;
      joined = "";
    } else if (t.v === ")") {
      end();
      settle();
      carry = null;
      const outer = scopes.pop();
      if (outer !== undefined) {
        ctx.cwd = outer.cwd;
        // A `)` may also close a `case` pattern inside the subshell, so its values are kept beside the outer ones.
        ctx.vars = eitherVars(ctx.vars, outer.vars);
        ({ skipped, joined } = outer);
      }
    } else {
      // A line break after `&&`, `||` or `|` continues the list.
      if (t.v === "\n" && joined !== "" && words.length === 0 && redirs.length === 0 && !closed) continue;
      const before = ctx.vars;
      const pipe = t.v === "|" || t.v === "|&";
      end();
      // Each command of a pipeline, and one sent to the background, runs in a subshell.
      if (pipe || joined === "|" || t.v === "&") ctx.vars = eitherVars(ctx.vars, before);
      if (t.v === "&&") {
        if (joined === "||") settle();
        skipped ??= ctx.vars;
      } else if (!pipe) {
        settle();
        if (t.v === "||") skipped = ctx.vars;
      }
      joined = t.v === "&&" || t.v === "||" ? t.v : pipe ? "|" : "";
      carry = pipe ? lastOut : null;
    }
    closed = t.t === "op" && t.v === ")";
  }
  end();
}

function parseInto(text: string, ctx: Ctx): void {
  build(tokenize(text, ctx.out.problems), ctx);
}

export function parseCommand(text: string, options?: { maxDepth?: number } | null): ParseResult {
  const out: ParseResult = { invocations: [], problems: [] };
  if (typeof text !== "string") return out;
  const maxDepth = options !== undefined && options !== null && typeof options.maxDepth === "number" && Number.isInteger(options.maxDepth) ? options.maxDepth : MAX_DEPTH;
  try {
    parseInto(text, { out, maxDepth, depth: 0, via: [], cwd: null, vars: new Map(), compound: 0 });
  } catch (e) {
    out.problems.push(`internal parser error: ${(e as { message?: string } | null)?.message ? (e as { message: string }).message : String(e)}`);
  }
  return out;
}
