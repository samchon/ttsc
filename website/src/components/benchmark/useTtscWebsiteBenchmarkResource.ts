"use client";

import { useEffect, useState } from "react";

/**
 * Reads one published file while a component is on the page.
 *
 * @param load Loader of the file, the same function at every call.
 * @returns The file or the message of its failure, and neither while it loads.
 */
export default function useTtscWebsiteBenchmarkResource<T>(
  load: () => Promise<T>,
): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    load()
      .then((value) => {
        if (!cancelled) setData(() => value);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  return { data, error };
}
