import { type CliRenderer, SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { block } from "./text.ts";

/** The text is data: it gets no control character to the screen. */
export function Markdown({ content }: { content: string }) {
  return <markdown content={block(content)} syntaxStyle={styleOwnedBy(useRenderer())} />;
}

function styleOwnedBy(renderer: CliRenderer): SyntaxStyle {
  let style = STYLE_OWNED_BY_RENDERER.get(renderer);
  if (style === undefined) {
    style = SyntaxStyle.fromStyles(
      {
        default: { fg: "#d7dae0" },
        "markup.heading": { fg: "#7fb4ff", bold: true },
        "markup.strong": { bold: true },
        "markup.italic": { italic: true },
        "markup.raw": { fg: "#e5c07b" },
        "markup.link.label": { fg: "#7fb4ff", underline: true },
        "markup.link.url": { fg: "#8b93a1" },
        "markup.quote": { fg: "#8b93a1", italic: true },
        "markup.list": { fg: "#8b93a1" },
        keyword: { fg: "#c792ea" },
        string: { fg: "#7ec97e" },
        number: { fg: "#f78c6c" },
        comment: { fg: "#8b93a1", italic: true },
      },
      renderer.nativeScene,
    );
    STYLE_OWNED_BY_RENDERER.set(renderer, style);
  }
  return style;
}

const STYLE_OWNED_BY_RENDERER = new WeakMap<CliRenderer, SyntaxStyle>();
