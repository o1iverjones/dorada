import { useState, useRef, useCallback } from "react";

export function useDebouncedSearch(delay = 250) {
  const [value, setValue] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onChange = useCallback((text: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setValue(text), delay);
  }, [delay]);
  return [value, onChange] as const;
}
