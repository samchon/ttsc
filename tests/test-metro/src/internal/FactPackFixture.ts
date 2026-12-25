import path from "node:path";

import { buildTransformEvidence } from "../../../../packages/metro/src/core/transformEvidence";

export namespace FactPackFixture {
  export interface MemoryStore {
    /** Encoded values by hexadecimal key. */
    entries: Map<string, string>;
    name: string;
    get(key: Buffer): unknown | Promise<unknown>;
    set(key: Buffer, value: unknown): void | Promise<void>;
    clear(): void;
  }

  export function createMemoryStore(): MemoryStore {
    const entries = new Map<string, string>();
    return {
      entries,
      name: "memory",
      get(key) {
        const stored = entries.get(key.toString("hex"));
        return stored === undefined ? null : JSON.parse(stored);
      },
      set(key, value) {
        entries.set(key.toString("hex"), JSON.stringify(value));
      },
      clear() {
        entries.clear();
      },
    };
  }

  /** Evidence whose facts are told apart by their names alone. */
  export function evidence(...names: string[]) {
    return buildTransformEvidence(
      names.map((name) => ({
        file: path.resolve(name),
        evidence: {
          identity: name,
          missing: false,
          state: { codec: "host" as const, hash: name },
        },
      })),
      undefined,
    );
  }
}
