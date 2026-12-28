"use client";
import { useRef, useState } from "react";

/** Local control identity; never sent as part of an editing command. */
export function useEditorRowKeys(initialCount: number) {
  const next = useRef(initialCount);
  const [keys, setKeys] = useState(() => Array.from({ length: initialCount }, (_, index) => index));
  return {
    keys,
    append: () => { const key = next.current++; setKeys(current => [...current, key]); },
    remove: (index: number) => setKeys(current => current.filter((_, position) => position !== index)),
    reset: (count: number) => { const start = next.current; next.current += count; setKeys(Array.from({ length: count }, (_, index) => start + index)); },
  };
}
