import { useRef, useState } from "react";

export function useValueAfterLastKey<Value>(initial: Value): ValueAfterLastKey<Value> {
  const [atLastDraw, setAtLastDraw] = useState(initial);
  const afterLastKey = useRef(initial);
  return {
    atLastDraw,
    afterLastKey: () => afterLastKey.current,
    set(value) {
      afterLastKey.current = value;
      setAtLastDraw(value);
    },
  };
}

export interface ValueAfterLastKey<Value> {
  atLastDraw: Value;
  afterLastKey(): Value;
  set(value: Value): void;
}
