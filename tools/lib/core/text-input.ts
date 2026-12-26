// text-input.ts — one line of text that the user types, changed key by key.

/** Add a key to the text. Typed and pasted text is taken as it is; other keys leave it alone. */
export function editText(value: string, key: { name: string; text: string }): string {
  if (key.name === "text" || key.name === "paste") return value + key.text.replace(/\r\n?/g, "\n");
  if (key.name === "clear") return "";
  if (key.name !== "backspace") return value;
  return [...new Intl.Segmenter().segment(value)].slice(0, -1).map((s) => s.segment).join("");
}
