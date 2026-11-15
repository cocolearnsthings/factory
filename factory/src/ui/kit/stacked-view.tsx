import type { ReactNode } from "react";

export function StackedView({ isTop, width, height, children }: StackedViewProps) {
  const isHiddenAndKeepsItsCursor = !isTop;
  return (
    <box visible={!isHiddenAndKeepsItsCursor} flexDirection="column" width={width} height={height} overflow="hidden">
      {children}
    </box>
  );
}

export interface StackedViewProps {
  isTop: boolean;
  width: number;
  height: number;
  children: ReactNode;
}
