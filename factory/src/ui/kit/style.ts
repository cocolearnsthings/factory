export type Tone = "normal" | "dim" | "good" | "warning" | "error";

export const TONE_COLOURS: Record<Tone, string> = {
  normal: "#d7dae0",
  dim: "#8b93a1",
  good: "#7ec97e",
  warning: "#e5c07b",
  error: "#f07178",
};

export const HEADING_COLOUR = "#7fb4ff";

export const SELECTED_BACKGROUND = "#2f3b52";

export const ONE_LINE = { wrapMode: "none", height: 1, flexShrink: 0 } as const;
