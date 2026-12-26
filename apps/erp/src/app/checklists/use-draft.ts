'use client';
/** T-779 / WO-16 - typed and ticked work kept on the device until the server accepts it, so a reload, a refusal or a dead connection loses nothing. */
import { useCallback, useEffect, useRef, useState } from 'react';

function read<T>(key: string, initial: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? { ...initial, ...(JSON.parse(raw) as Partial<T>) } : initial;
  } catch {
    return initial;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full or blocked storage only loses the reload safety net.
  }
}

/** `ready` turns true once the kept copy has been read: the first render must equal the server's. */
export function useDraft<T extends object>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  const current = useRef(initial);
  const empty = useRef(initial);

  useEffect(() => {
    current.current = read(key, empty.current);
    setValue(current.current);
    setReady(true);
  }, [key]);

  const update = useCallback(
    (change: (prev: T) => T) => {
      current.current = change(current.current);
      write(key, current.current);
      setValue(current.current);
    },
    [key],
  );
  const clear = useCallback(() => {
    write(key, null);
    current.current = empty.current;
    setValue(empty.current);
  }, [key]);

  return { value, update, clear, ready };
}
