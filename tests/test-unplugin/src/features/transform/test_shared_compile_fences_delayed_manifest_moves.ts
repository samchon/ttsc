import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a delayed manifest move cannot replace a successor (#3487).
 *
 * 1. Stop the former holder at a move, a refusal, retirement or retry.
 * 2. Reclaim the silent lock and publish a second result before resuming.
 * 3. Release both claims and adopt the result that survived each race.
 *
 * @evidence contracts/testing.md#behavioral-verification Both holders use claimSharedCompile. The injected operations order native moves around an actual takeover and a third claim reads the manifest.
 * @evidence contracts/testing.md#independent-expectations Only the successor owns the lock at the delayed move. Its distinct scratch path must survive both replacement and cleanup.
 * @evidence contracts/testing.md#distinguishing-cases Covers a successful move attempted late and every point of a refused replacement. The refused operations unit owns retries under continuous ownership.
 * @evidence contracts/testing.md#execution-ownership One process uses temporary stores and a supplied clock. No compiler or actual Windows sharing violation is required.
 */
export async function test_shared_compile_fences_delayed_manifest_moves(): Promise<void> {
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const publication = (name: string) => ({
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: { type: "success" as const, typescript: {} },
    scratchDirectory: path.resolve(name),
  });
  const stages = ["move", "refusal", "retire", "retry"];
  const answers: (string | undefined)[] = [];
  for (const stage of stages) {
    const store = TestProject.tmpdir("ttsc-manifest-move-");
    const manifest = path.join(store, `${identity}-${state}.json`);
    let moves = 0;
    let time = 0;
    let successor: Awaited<ReturnType<typeof claimSharedCompile>>;
    const takeOver = async () => {
      successor = await claimSharedCompile(store, identity, state, {
        adopt: false,
        now: () => time,
        pause: async () => {
          time += 1_000;
          if (time > 20_000) throw new Error("no takeover");
        },
      });
      if (successor?.kind === "compile")
        await successor.publish(publication("successor"));
    };
    const former = await claimSharedCompile(store, identity, state, {
      adopt: false,
      io: {
        ...fs.promises,
        rename: async (from, to) => {
          if (to === manifest && ++moves === 1) {
            if (stage === "move" || stage === "refusal") await takeOver();
            if (stage !== "move")
              throw Object.assign(new Error("busy"), { code: "EPERM" });
          } else if (to === manifest && stage === "retry") await takeOver();
          else if (from === manifest && stage === "retire") await takeOver();
          await fs.promises.rename(from, to);
        },
        rm: async (file, options) => {
          if (file === manifest && stage === "retire") await takeOver();
          await fs.promises.rm(file, options);
        },
      },
    });
    assert.ok(former?.kind === "compile");
    try {
      await former.publish(publication("former"));
      assert.equal(successor?.kind, "compile", stage);
    } finally {
      former.release();
      if (successor?.kind === "compile") successor.release();
    }
    const reader = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
    });
    if (reader?.kind === "compile") reader.release();
    const adopted = reader?.kind === "adopt" ? reader.publication : undefined;
    answers.push(adopted?.scratchDirectory);
    assert.deepEqual(
      fs
        .readdirSync(store)
        .filter((entry) => /\.(lock|tmp|retired)$/.test(entry)),
      [],
      stage,
    );
  }
  assert.deepEqual(
    answers,
    stages.map(() => path.resolve("successor")),
    "a delayed manifest move replaced the successor",
  );
}
