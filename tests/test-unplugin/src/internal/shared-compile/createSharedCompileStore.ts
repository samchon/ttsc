import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/** A store of shared compiles in a folder of its own, and what lies in it. */
export function createSharedCompileStore() {
  const directory = TestProject.tmpdir("ttsc-unplugin-shared-");
  const list = (folder: string): string[] =>
    fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
  const at = (...names: string[]): string => path.join(directory, ...names);

  /** A result of these texts, which tells its publisher by `scratch`. */
  const publication = (
    typescript: Record<string, string> = {},
    scratch = "/scratch",
  ): TtscSharedCompilePublication => ({
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: { type: "success", typescript },
    scratchDirectory: scratch,
  });
  return {
    directory,
    /** Claim a state whose publication may be adopted. */
    adopt: (
      identity: string,
      state: string,
      options: Omit<
        Parameters<typeof claimSharedCompile>[3],
        "adopt" | "environment"
      > = {},
    ) =>
      claimSharedCompile(directory, identity, state, {
        ...options,
        adopt: true,
        environment: {},
      }),
    /** The names of the publications, by identity and state. */
    published: (): string[] =>
      list(directory)
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -".json".length)),
    lock: (identity: string, state: string): string =>
      at(`${identity}-${state}.lock.v3`),
    /** What the directory holds of locks, by name. */
    locks: (): string[] =>
      list(directory).filter((name) => name.includes(".lock")),
    manifest: (identity: string, state: string): string =>
      at(`${identity}-${state}.json`),
    payload: (key: string): string => at("payloads", key),
    payloads: (): string[] => list(at("payloads")),
    publication,
    /** Compile a state, publish it and release its lock. */
    publish: async (
      identity: string,
      state: string,
      value: TtscSharedCompilePublication = publication(),
      options: Omit<Parameters<typeof claimSharedCompile>[3], "adopt"> = {},
    ): Promise<void> => {
      const claim = await claimSharedCompile(directory, identity, state, {
        ...options,
        adopt: false,
      });
      assert.ok(claim?.kind === "compile", "the lock was free");
      try {
        await claim.publish(value);
      } finally {
        claim.release();
      }
    },
    /** Claim a state to compile it, whatever is published for it. */
    refuse: (
      identity: string,
      state: string,
      options: Omit<Parameters<typeof claimSharedCompile>[3], "adopt"> = {},
    ) =>
      claimSharedCompile(directory, identity, state, {
        ...options,
        adopt: false,
      }),
    use: (marker: string): string => at("uses", marker),
    /** The names of the use markers. */
    uses: (): string[] => list(at("uses")),
  };
}
