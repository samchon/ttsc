import type { ITtscEvidenceBenchmarkTokenUsage } from "../structures/ITtscEvidenceBenchmarkTokenUsage";

/** Arithmetic of the native token counters, which only rise within a thread. */
export namespace TokenUsage {
  const FIELDS: readonly (keyof ITtscEvidenceBenchmarkTokenUsage)[] = [
    "totalTokens",
    "inputTokens",
    "cachedInputTokens",
    "cacheWriteInputTokens",
    "outputTokens",
    "reasoningOutputTokens",
  ];

  /** The counters of a thread that has not spent anything. */
  export function zero(): ITtscEvidenceBenchmarkTokenUsage {
    return map(() => 0);
  }

  export function add(
    left: ITtscEvidenceBenchmarkTokenUsage,
    right: ITtscEvidenceBenchmarkTokenUsage,
  ): ITtscEvidenceBenchmarkTokenUsage {
    return map((field) => left[field] + right[field]);
  }

  /**
   * What a thread spent between two readings of its counters.
   *
   * No thread takes tokens back, so readings of which one counter falls do not
   * belong together, and the answer is `undefined`.
   */
  export function subtract(
    end: ITtscEvidenceBenchmarkTokenUsage,
    start: ITtscEvidenceBenchmarkTokenUsage,
  ): ITtscEvidenceBenchmarkTokenUsage | undefined {
    return FIELDS.some((field) => end[field] < start[field])
      ? undefined
      : map((field) => end[field] - start[field]);
  }

  export function same(
    left: ITtscEvidenceBenchmarkTokenUsage,
    right: ITtscEvidenceBenchmarkTokenUsage,
  ): boolean {
    return FIELDS.every((field) => left[field] === right[field]);
  }

  /** Whether the thread spent at least one token between the two readings. */
  export function advanced(
    end: ITtscEvidenceBenchmarkTokenUsage,
    start: ITtscEvidenceBenchmarkTokenUsage,
  ): boolean {
    return (subtract(end, start)?.totalTokens ?? 0) > 0;
  }

  /**
   * Reads the counters of a native message. A report that misses one of them,
   * or holds one that is no count, is no reading.
   */
  export function read(
    value: unknown,
  ): ITtscEvidenceBenchmarkTokenUsage | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const counters = value as Record<string, unknown>;
    return FIELDS.every(
      (field) =>
        Number.isSafeInteger(counters[field]) &&
        (counters[field] as number) >= 0,
    )
      ? map((field) => counters[field] as number)
      : undefined;
  }

  function map(
    closure: (field: keyof ITtscEvidenceBenchmarkTokenUsage) => number,
  ): ITtscEvidenceBenchmarkTokenUsage {
    return Object.fromEntries(
      FIELDS.map((field) => [field, closure(field)]),
    ) as unknown as ITtscEvidenceBenchmarkTokenUsage;
  }
}
