// The full-screen view: how it fits a window, what it does with foreign text, and
// how it reads keys. None of this needs a terminal.
import { describe, expect, it } from "vitest";
import stringWidth from "fast-string-width";
import { stripVTControlCharacters } from "node:util";
import { editText } from "../../lib/core/text-input.ts";
import { cutLine, keyReader, layoutScreen, plain, wrapLine, type Key, type ScreenView } from "../../lib/ui/screen.ts";

const view = (over: Partial<ScreenView> = {}): ScreenView => ({ title: "title", list: [], selected: -1, text: [], scroll: 0, message: "", input: null, keys: "q: quit", ...over });
const list = (n: number): { text: string }[] => Array.from({ length: n }, (_, i) => ({ text: `row-${i}` }));
const drawn = (v: ScreenView, columns: number, rows: number): string[] => layoutScreen(v, { columns, rows }).lines.map(stripVTControlCharacters);

describe("layoutScreen", () => {
  it("fits every window, also with wide characters, emoji and long words", () => {
    const v = view({ list: [{ text: "日本語 👩‍💻 a-very-long-word-without-a-break", heading: true }, ...list(30)], selected: 20, text: [{ text: `- ${"日本語 👩‍💻 text ".repeat(30)}` }, ...list(30)], scroll: 7, message: "m".repeat(300), input: { label: "> ", value: "語".repeat(200) } });
    for (const columns of [1, 2, 3, 7, 40, 200]) {
      for (const rows of [1, 2, 3, 5, 9, 24, 80]) {
        const { lines, cursor } = layoutScreen(v, { columns, rows });
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) expect(stringWidth(line)).toBeLessThanOrEqual(Math.max(2, columns));
        if (cursor !== null) expect(cursor.row).toBeLessThan(rows);
      }
    }
  });

  it("marks the highlighted row with a sign and keeps it in sight", () => {
    for (const selected of [0, 1, 15, 29]) {
      const lines = drawn(view({ list: list(30), selected, text: list(30) }), 40, 20);
      expect(lines.filter((l) => l.startsWith("❯"))).toEqual([`❯ row-${selected}`]);
    }
  });

  it("gives the text the room that the list leaves, and scrolls it no further than its end", () => {
    const v = view({ list: list(3), selected: 0, text: list(50) });
    const top = layoutScreen(v, { columns: 40, rows: 20 });
    expect(top.page).toBe(14);
    const end = layoutScreen({ ...v, scroll: 999 }, { columns: 40, rows: 20 });
    expect(end.scroll).toBe(36);
    expect(end.lines.map(stripVTControlCharacters)).toContain("row-49");
    expect(drawn({ ...v, scroll: 5 }, 40, 20).join("\n")).toMatch(/↑↓ lines 6-19 of 50/);
    // A short text does not take room from the list.
    expect(drawn(view({ list: list(15), selected: 0, text: list(1) }), 40, 20).join("\n")).toContain("row-14");
  });

  it("says what it leaves out of a long message, and keeps the end, which names the keys", () => {
    const lines = drawn(view({ message: `${Array.from({ length: 30 }, (_, i) => `document ${i}`).join("\n")}\nPress y to approve` }), 80, 24);
    expect(lines).toContain("document 0");
    expect(lines).toContain("… 24 more lines …");
    expect(lines).toContain("Press y to approve");
  });

  it("shows the end of a long input, and a pasted line break as a sign", () => {
    const { lines, cursor } = layoutScreen(view({ input: { label: "> ", value: `one\ntwo ${"x".repeat(20)}END` } }), { columns: 12, rows: 10 });
    expect(lines.map(stripVTControlCharacters).join("\n")).toContain("one↵two");
    expect(lines.map(stripVTControlCharacters)[cursor!.row]).toMatch(/END$/);
  });
});

describe("text from elsewhere", () => {
  it("cannot reach the terminal", () => {
    expect(plain("a\x1b[2Jb\x1b]0;title\x07c\x1b[31md \x08e\r\nf\tg\x9b2J\u202eh")).toBe("abcd e\nf  gh");
    for (const line of layoutScreen(view({ title: "\x1b[2Jt", list: [{ text: "\x1b[2Jrow" }], selected: 0, text: [{ text: "\x1b[2Jtext" }], message: "\x1b[2Jm", input: { label: "", value: "\x1b[2Ji" }, keys: "\x1b[2Jk" }), { columns: 40, rows: 12 }).lines) expect(line).not.toContain("[2J");
  });

  it("is wrapped with its indentation and cut by its width", () => {
    expect(wrapLine("- one two three", 8)).toEqual(["- one ", "  two ", "  three"]);
    expect(wrapLine("abcdef", 3)).toEqual(["abc", "def"]);
    expect(cutLine("日本語", 5)).toBe("日本…");
    expect(cutLine("日本語", 6)).toBe("日本語");
    expect(cutLine("a\nb", 6)).toBe("a b");
  });
});

describe("keyReader", () => {
  const names = (input: string): string[] => keyReader()(input).map((k) => (k.text === "" ? k.name : `${k.name}:${k.text}`));

  it("tells keys, text and Esc apart", () => {
    expect(names("a\x1b[A\x1b[B\x1bOA\x1b[5~\x1b[6~")).toEqual(["text:a", "up", "down", "up", "pageup", "pagedown"]);
    expect(names("\x1b")).toEqual(["escape"]);
    expect(names("\x1b\x1b[B")).toEqual(["escape", "down"]);
    expect(names("\x03\x7f\x15\x1b[1;5C\x01")).toEqual(["interrupt", "backspace", "clear", "other", "other"]);
    expect(names("ok\r")).toEqual(["text:o", "text:k", "enter"]);
  });

  it("takes a key with Alt for neither Esc nor that key, and Alt+Enter for a line break", () => {
    expect(names("\x1b\r")).toEqual(["paste:\n"]);
    expect(names("\x1b\x7f\x1bqx")).toEqual(["other", "other", "text:x"]);
  });

  it("puts a sequence together that arrives in two pieces", () => {
    const read = keyReader();
    for (const [first, second] of [["\x1b[", "A"], ["\x1bO", "A"], ["\x1b[1", ";5C"]] as const) {
      expect(read(first)).toEqual([]);
      expect(read(second).map((k) => k.name)).toEqual([first === "\x1b[1" ? "other" : "up"]);
    }
    expect(read("\x1bO")).toEqual([]);
    expect(read("\r").map((k) => k.name)).toEqual(["other", "enter"]);
    expect(read("\x1b[20")).toEqual([]);
    expect(read("0~a\rb\x1b[201~")).toEqual([{ name: "paste", text: "a\rb" }]);
  });

  it("never takes a line break in a pasted text for Enter", () => {
    const read = keyReader();
    expect(read("\x1b[200~one\rtw")).toEqual([]);
    expect(read("o\x1b[20")).toEqual([]);
    expect(read("1~\r")).toEqual([{ name: "paste", text: "one\rtwo" }, { name: "enter", text: "" }]);
    // A terminal that does not mark a paste.
    expect(names("one\ntwo\n")).toEqual(["paste:one\ntwo\n"]);
  });
});

describe("editText", () => {
  const type = (value: string, name: Key["name"], text = ""): string => editText(value, { name, text });
  it("adds text, removes whole characters, and ignores other keys", () => {
    expect(type("a", "text", "b")).toBe("ab");
    expect(type("a", "paste", "1\r\n2\r3")).toBe("a1\n2\n3");
    expect(type("a👩‍💻", "backspace")).toBe("a");
    expect(type("", "backspace")).toBe("");
    expect([type("abc", "clear"), type("abc", "up")]).toEqual(["", "abc"]);
  });
});
