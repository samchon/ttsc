import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a delayed creator preserves a successor that reclaimed its unnamed
 * directory before the first heartbeat (#3569).
 *
 * 1. Hold the first owner write while a peer observes 15 seconds of silence.
 * 2. Resume the write after publication or refuse it before publication.
 * 3. Check the successor's token and adopt its result after release.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Both workers claim one native lock. A third reads its publication.
 * @evidence contracts/testing.md#independent-expectations
 *   Only the successor acquired a token before the delayed write resumed.
 *   Its token must survive and its scratch path must reach the reader.
 * @evidence contracts/testing.md#distinguishing-cases
 *   The resumed write can truncate a token. Failure cleanup can delete it.
 *   A publication after the failure requires continued ownership.
 * @evidence contracts/testing.md#execution-ownership
 *   A per-claim write and a supplied clock order the calls in one process.
 */
export async function test_shared_compile_fences_delayed_owner_writes(): Promise<void> {
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const publication = {
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: { type: "success" as const, typescript: {} },
    scratchDirectory: path.resolve("successor"),
  };
  const answers = [];
  for (const fail of [false, true]) {
    const store = TestProject.tmpdir("ttsc-owner-write-");
    const lock = path.join(store, `${identity}-${state}.lock`);
    const owner = path.join(lock, "owner");
    let successor: Awaited<ReturnType<typeof claimSharedCompile>>;
    let token: string | undefined;
    let time = 0;
    let waits = 0;
    const creator = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
      io: {
        ...fs.promises,
        writeFile: async (file, data, options) => {
          if (file === owner) {
            successor = await claimSharedCompile(store, identity, state, {
              adopt: false,
              now: () => time,
              pause: async () => {
                time += 1_000;
                if (time > 15_000) throw new Error("no takeover");
              },
            });
            if (successor?.kind === "compile") {
              token = fs.readFileSync(owner, "utf8");
              if (fail) throw new Error("owner write refused");
              await successor.publish(publication);
            }
          }
          await fs.promises.writeFile(file, data, options);
        },
      },
      pause: async () => {
        if (++waits > 1) throw new Error("missed publication");
      },
    });
    let owned: boolean;
    try {
      assert.equal(time, 15_000);
      assert.ok(successor?.kind === "compile");
      assert.ok(token);
      if (fail) await successor.publish(publication);
      owned = fs.existsSync(owner) && fs.readFileSync(owner, "utf8") === token;
    } finally {
      if (creator?.kind === "compile") creator.release();
      if (successor?.kind === "compile") successor.release();
    }
    assert.equal(fs.existsSync(lock), false);
    const reader = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
    });
    if (reader?.kind === "compile") reader.release();
    const adopted = reader?.kind === "adopt" ? reader.publication : undefined;
    answers.push({
      creator: creator?.kind,
      owned,
      scratch: adopted?.scratchDirectory,
    });
  }
  const scratch = publication.scratchDirectory;
  assert.deepEqual(
    answers,
    [
      { creator: "adopt", owned: true, scratch },
      { creator: undefined, owned: true, scratch },
    ],
    "a delayed owner write displaced the successor",
  );
}
