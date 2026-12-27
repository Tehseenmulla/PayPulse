import { useCallback, useEffect, useRef, useState } from 'react';

// Har intervalMs par fn chalata hai aur nateeja state mein rakhta hai.
// fn null ho to kuch nahi karta. deps badalne par (jaise naya payment chuna) dobara shuru hota hai.
export function usePolling(fn, intervalMs, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const tickRef = useRef(() => {});

  useEffect(() => {
    let active = true;

    async function tick() {
      if (!fnRef.current) return;
      try {
        const result = await fnRef.current();
        if (active) {
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err.message);
      }
    }

    tickRef.current = tick;
    setData(null);
    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      active = false;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  const refresh = useCallback(() => tickRef.current(), []);
  return { data, error, refresh };
}