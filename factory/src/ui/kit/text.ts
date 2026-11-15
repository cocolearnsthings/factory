export type ScreenText = string & { readonly [NO_CONTROL_CHARACTER_EXCEPT_LINE_FEED]: true };

/** The line has no control character. Each run of white space becomes one space. */
export function oneLine(text: string): ScreenText {
  return text.replace(/\s+/g, " ").replace(CONTROL_CHARACTER_EXCEPT_LINE_FEED, "").trim() as ScreenText;
}

/** Gives the text with its line breaks and with no other control character. A tab becomes two spaces. */
export function block(text: string): ScreenText {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(CONTROL_CHARACTER_EXCEPT_LINE_FEED, "") as ScreenText;
}

export function screenText(textOfTheSourceCode: TemplateStringsArray, ...values: readonly (ScreenText | number)[]): ScreenText {
  return textOfTheSourceCode.map((text, index) => text + (values[index] ?? "")).join("") as ScreenText;
}

export function capitalizedOneLine(message: string): ScreenText {
  const line = oneLine(message);
  return (line.charAt(0).toUpperCase() + line.slice(1)) as ScreenText;
}

export function terminalColumnsOf(text: string): number {
  return Bun.stringWidth(text);
}

/** Gives the text in at most `width` columns. A text that is too long ends with `…`. */
export function fit(text: string, width: number): string {
  if (terminalColumnsOf(text) <= width) return text;
  if (width <= 0) return "";
  let fitted = "";
  let used = 0;
  for (const { segment } of GRAPHEMES.segment(text)) {
    const next = terminalColumnsOf(segment);
    if (used + next > width - 1) break;
    fitted += segment;
    used += next;
  }
  return `${fitted}…`;
}

export function padEndToColumns(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - terminalColumnsOf(text)));
}

/** Divides one line of text into lines of at most `width` columns. It breaks at a space when it can. */
export function wrap(text: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  let line = "";
  const push = (word: string) => {
    for (const { segment } of GRAPHEMES.segment(word)) {
      if (terminalColumnsOf(line) + terminalColumnsOf(segment) > width) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
  };
  for (const word of text.split(" ")) {
    if (line === "") push(word);
    else if (terminalColumnsOf(line) + 1 + terminalColumnsOf(word) <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = "";
      push(word);
    }
  }
  if (line !== "" || lines.length === 0) lines.push(line);
  return lines;
}

export function withThousandsSeparators(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function localTimeOfDay(isoTimestamp: string): ScreenText {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return oneLine(isoTimestamp);
  return oneLine([date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":"));
}

declare const NO_CONTROL_CHARACTER_EXCEPT_LINE_FEED: unique symbol;

const C0_AND_C1_CONTROL_EXCEPT_LINE_FEED = String.raw`\u0000-\u0009\u000b-\u001f\u007f-\u009f`;

const DIRECTION_CONTROL = String.raw`\u200e\u200f\u202a-\u202e\u2066-\u2069`;

const CONTROL_CHARACTER_EXCEPT_LINE_FEED = new RegExp(`[${C0_AND_C1_CONTROL_EXCEPT_LINE_FEED}${DIRECTION_CONTROL}]`, "g");

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
