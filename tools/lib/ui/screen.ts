// ui/screen.ts — a full-screen view that keeps refreshing while the user types:
// a title, a list with a highlighted row, a text that scrolls, one input line and
// a line of keys. The prompts of clack cannot be redrawn while they are open.
// It knows nothing about what it shows. All text is drawn as plain text, so
// nothing in it can move the cursor, change colors or reach the terminal.
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import pc from "picocolors";
import stringWidth from "fast-string-width";
import { wrapAnsi } from "fast-wrap-ansi";

export interface ScreenLine {
  text: string;
  heading?: boolean;
}

export interface ScreenView {
  title: string;
  list: ScreenLine[];
  /** Index of the highlighted line in `list`; -1 for none. */
  selected: number;
  text: ScreenLine[];
  /** Lines of the text that are scrolled out at the top. */
  scroll: number;
  /** One line of news, or a question; empty for none. */
  message: string;
  /** The line the user types into; null when there is none. */
  input: { label: string; value: string } | null;
  keys: string;
}

export interface ScreenLayout {
  /** At most as many lines as the window has rows, each at most as wide as the window. */
  lines: string[];
  /** The scroll position in use: never past the end of the text. */
  scroll: number;
  /** How many lines of the text are visible. */
  page: number;
  /** Where the user types; null when there is no input line. */
  cursor: { row: number; column: number } | null;
}

/** A key by name ("up", "enter", "escape", …), one typed character, or a pasted text. */
export interface Key {
  name: "text" | "paste" | "up" | "down" | "pageup" | "pagedown" | "enter" | "escape" | "backspace" | "clear" | "interrupt" | "other";
  text: string;
}

/** Text without anything a terminal acts on: control sequences, control characters, and marks that reverse the reading direction. */
export function plain(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** Wrap one line by its width on the screen; list items and indented text keep their indentation. */
export function wrapLine(text: string, columns: number): string[] {
  const indent = /^ *(?:[-*] |\d+\. )?/.exec(text)![0].length;
  if (indent === 0 || indent > columns / 2) return wrapAnsi(text, columns, { hard: true, trim: false }).split("\n");
  return wrapAnsi(text.slice(indent), columns - indent, { hard: true, trim: false })
    .split("\n")
    .map((l, i) => `${i === 0 ? text.slice(0, indent) : " ".repeat(indent)}${l}`);
}

/** One line, cut to the width of the screen. */
export function cutLine(text: string, columns: number): string {
  const line = text.replace(/\n+/g, " ");
  if (stringWidth(line) <= columns) return line;
  return columns < 2 ? "…".slice(0, columns) : `${wrapAnsi(line, columns - 1, { hard: true, trim: false, wordWrap: false }).split("\n")[0]!}…`;
}

/** Leave out the middle: the end of a message says which key to press, and a line says what is missing. */
function shorten(lines: string[], most: number, columns: number): string[] {
  if (lines.length <= most) return lines;
  const tail = most >= 4 ? 2 : 1;
  const head = Math.max(0, most - tail - 1);
  return [...lines.slice(0, head), ...(most > tail ? [cutLine(`… ${lines.length - head - tail} more lines …`, columns)] : []), ...lines.slice(-tail)];
}

const INPUT_ROWS = 4;
const MIN_TEXT_ROWS = 4;
const MIN_LIST_ROWS = 2;

/** Where everything goes in a window of this size. Pure. */
export function layoutScreen(view: ScreenView, size: { columns: number; rows: number }): ScreenLayout {
  const columns = Math.max(1, size.columns);
  const message = shorten(view.message === "" ? [] : plain(view.message).split("\n").flatMap((l) => wrapLine(l, columns)), Math.max(1, Math.floor(size.rows / 3)), columns);
  // A line break that the user pasted is part of their text, and shown as a sign.
  const typed = view.input === null ? [] : wrapAnsi(plain(`${view.input.label}${view.input.value.replace(/\r\n?|\n/g, "↵")}`), Math.max(1, columns - 1), { hard: true, trim: false, wordWrap: false }).split("\n");
  const input = typed.slice(-INPUT_ROWS);
  const bottom = [...message.map((l) => pc.yellow(l)), ...input, pc.dim(cutLine(plain(view.keys), columns))];

  const room = Math.max(0, size.rows - bottom.length - 1);
  const text = view.text.flatMap((l) => plain(l.text).split("\n").flatMap((part) => wrapLine(part, columns)).map((part) => (l.heading === true ? pc.bold(part) : part)));
  // The list gives way to the text only as far as the text needs it, and never below half of the room.
  const share = Math.max(0, Math.min(text.length, Math.max(MIN_TEXT_ROWS, Math.floor(room / 2)), room - MIN_LIST_ROWS - 1));
  const listRows = Math.min(view.list.length, share === 0 ? room : room - share - 1);

  // Keep the highlighted line in sight, with the lines above it where they fit.
  const hidden = Math.max(0, view.list.length - listRows);
  const first = Math.min(hidden, Math.max(0, view.selected - Math.max(0, listRows - 2)));
  const list = view.list.slice(first, first + listRows).map((l, i) => {
    const line = plain(l.text);
    if (first + i === view.selected) return pc.bold(cutLine(`❯ ${line}`, columns));
    return l.heading === true ? pc.bold(cutLine(line, columns)) : cutLine(`  ${line}`, columns);
  });

  const page = text.length === 0 ? 0 : Math.max(0, room - list.length - 1);
  const scroll = Math.min(Math.max(0, view.scroll), Math.max(0, text.length - page));
  const below = text.length - page - scroll;
  const rule = text.length <= page ? "" : ` ${scroll > 0 ? "↑" : " "}${below > 0 ? "↓" : " "} lines ${scroll + 1}-${scroll + page} of ${text.length} `;
  const body = text.length === 0 || page === 0 ? [] : [pc.dim(cutLine(`${"─".repeat(Math.max(0, Math.min(3, columns)))}${rule}${"─".repeat(Math.max(0, columns - 3 - stringWidth(rule)))}`, columns)), ...text.slice(scroll, scroll + page)];
  const top = [pc.dim(cutLine(plain(view.title), columns)), ...list, ...body];
  const filler = Array.from({ length: Math.max(0, size.rows - bottom.length - top.length) }, () => "");
  const all = [...top, ...filler, ...bottom].slice(-size.rows);
  return {
    lines: all,
    scroll,
    page,
    cursor: input.length === 0 || all.length < 2 ? null : { row: all.length - 2, column: stringWidth(input.at(-1)!) },
  };
}

const NAMED: Record<string, Key["name"]> = {
  "\x1b[A": "up", "\x1bOA": "up", "\x1b[B": "down", "\x1bOB": "down", "\x1b[5~": "pageup", "\x1b[6~": "pagedown",
  "\r": "enter", "\n": "enter", "\x7f": "backspace", "\b": "backspace", "\x15": "clear", "\x03": "interrupt", "\x04": "interrupt", "\x1b": "escape",
};
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Turn what the terminal sends into keys. A pasted text arrives as one key, so
 * that a line break in it is never taken for Enter; for a terminal that does not
 * mark a paste, text around a line break in one piece of input gives it away.
 * Escape in front of another character is that key with Alt, not Esc: Alt+Enter
 * is a line break in the text, and any other such key does nothing.
 */
export function keyReader(): (input: string) => Key[] {
  let pasted: string | null = null;
  let begun = "";
  return (input) => {
    const keys: Key[] = [];
    // What seemed to be the start of a sequence was a key with Alt when a control character follows.
    if (begun !== "" && /^[\u0000-\u001f\u007f]/.test(input)) {
      keys.push({ name: "other", text: "" });
      begun = "";
    }
    let rest = begun + input;
    begun = "";
    while (rest !== "") {
      if (pasted !== null) {
        // The end mark can be split between two pieces of input.
        const all: string = pasted + rest;
        const end = all.indexOf(PASTE_END);
        if (end === -1) {
          pasted = all;
          return keys;
        }
        keys.push({ name: "paste", text: all.slice(0, end) });
        rest = all.slice(end + PASTE_END.length);
        pasted = null;
        continue;
      }
      if (rest.startsWith(PASTE_START)) {
        pasted = "";
        rest = rest.slice(PASTE_START.length);
        continue;
      }
      const text = /^[^\u0000-\u001f\u007f]+/.exec(rest)?.[0];
      if (text !== undefined) {
        const block = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/.exec(rest)![0];
        if (/[\r\n]+[^\r\n]/.test(block)) {
          keys.push({ name: "paste", text: block });
          rest = rest.slice(block.length);
          continue;
        }
        // Fast typing arrives in one piece, but the first letter can be a command and the rest an answer.
        for (const { segment } of new Intl.Segmenter().segment(text)) keys.push({ name: "text", text: segment });
        rest = rest.slice(text.length);
        continue;
      }
      // A sequence can be split between two pieces of input; its rest comes with the next one.
      if (/^\x1b(?:\[[0-?]*[ -/]*|O)$/.test(rest)) {
        begun = rest;
        return keys;
      }
      const alt = /^\x1b([^\x1b[O])/.exec(rest);
      if (alt !== null) {
        keys.push(alt[1] === "\r" || alt[1] === "\n" ? { name: "paste", text: "\n" } : { name: "other", text: "" });
        rest = rest.slice(alt[0].length);
        continue;
      }
      const code = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|(?=\x1b|$))|^[\s\S]/.exec(rest)![0];
      keys.push({ name: NAMED[code] ?? "other", text: "" });
      rest = rest.slice(code.length);
    }
    return keys;
  };
}

export interface Screen {
  /** Draw the view; returns how the text was placed, for the next key that scrolls. */
  draw(view: ScreenView): ScreenLayout;
  /** Give the terminal to `use`, as for another full-screen program, and take it back afterwards. */
  suspend<T>(use: () => T): T;
  /** Put the terminal back in order. Safe to call more than once. */
  close(): void;
}

// The other screen, no line wrapping, marked pastes; and the way back. The last part of
// LEAVE also ends what a program that broke off can have left on: styles and mouse reports.
const ENTER = "\x1b[?1049h\x1b[?7l\x1b[?2004h\x1b[?25l";
const LEAVE = "\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1049l";

/**
 * Take over the terminal. `onKey` gets every key; `onEnd` is called once when the
 * terminal closes or the program is told to stop. Needs a terminal on stdin and stdout.
 */
export function openScreen(on: { key: (key: Key) => void; end: () => void }): Screen {
  const { stdin, stdout } = process;
  let decoder = new StringDecoder("utf8");
  let read = keyReader();
  let last: ScreenView | null = null;
  let shown = "";
  let active = false;
  let closed = false;

  const paint = (): ScreenLayout => {
    const layout = layoutScreen(last!, { columns: stdout.columns || 80, rows: stdout.rows || 24 });
    const cursor = layout.cursor === null ? "\x1b[?25l" : `\x1b[${layout.cursor.row + 1};${layout.cursor.column + 1}H\x1b[?25h`;
    // Every line overwrites the old one, and the terminal shows the result in one step.
    const frame = `${layout.lines.map((l, i) => `\x1b[${i + 1};1H${l}\x1b[0m\x1b[K`).join("")}\x1b[J${cursor}`;
    if (active && frame !== shown) stdout.write(`\x1b[?2026h${frame}\x1b[?2026l`);
    if (active) shown = frame;
    return layout;
  };
  const onData = (data: Buffer): void => {
    for (const key of read(decoder.write(data))) if (active) on.key(key);
  };
  const onResize = (): void => {
    shown = "";
    if (last !== null) paint();
  };
  const end = (): void => on.end();
  // A terminal that is gone cannot be written to; the end of the input says so.
  const ignore = (): void => undefined;

  const enter = (): void => {
    decoder = new StringDecoder("utf8");
    read = keyReader();
    shown = "";
    active = true;
    stdout.write(ENTER);
    stdin.setRawMode(true);
    stdin.on("data", onData);
    stdin.resume();
  };
  const leave = (): void => {
    if (!active) return;
    active = false;
    stdin.off("data", onData);
    try {
      stdin.setRawMode(false);
    } catch {
      // The terminal is gone.
    }
    // Nothing may read here while another program has the terminal.
    stdin.pause();
    stdout.write(LEAVE);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const close = (): void => {
    if (closed) return;
    closed = true;
    leave();
    stdout.off("resize", onResize);
    stdin.off("end", end);
    process.off("exit", close);
    for (const s of signals) process.off(s, end);
  };

  stdout.on("error", ignore);
  stdin.on("error", end);
  stdin.on("end", end);
  stdout.on("resize", onResize);
  process.on("exit", close);
  for (const s of signals) process.on(s, end);
  enter();
  return {
    draw(view) {
      last = view;
      return paint();
    },
    suspend(use) {
      leave();
      try {
        return use();
      } finally {
        if (!closed) {
          enter();
          if (last !== null) paint();
        }
      }
    },
    close,
  };
}
