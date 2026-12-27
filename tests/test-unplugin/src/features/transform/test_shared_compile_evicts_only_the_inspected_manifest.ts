import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that history eviction retires only the inspected file (#3490).
 *
 * 1. Publish two states and let a different identity trim all history.
 * 2. Replace the first state during inventory or at the retirement move.
 * 3. Replace it by a file whose id differs only beyond the precision of a double.
 * 4. Also hold its lock or deny the second inspection without replacing it.
 * 5. Adopt the surviving module, then allow an uncontested eviction.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish, prune and adopt from disk. A supplied filesystem orders a second publisher around native operations.
 * @evidence contracts/testing.md#independent-expectations The replacement owns the new bytes. A busy or unreadable generation must keep the original bytes until an uncontested prune.
 * @evidence contracts/testing.md#distinguishing-cases A replacement before locking tests the file identity, and one with a neighboring id, the same size and the same creation time tests its precision. A takeover at the move tests the destination. A later eviction rules out disabling pruning.
 * @evidence contracts/testing.md#execution-ownership Each scenario owns an isolated store. A supplied clock advances the competing claim without sleeping or running a compiler.
 */
export async function test_shared_compile_evicts_only_the_inspected_manifest(): Promise<void> {
  const identity = "a".repeat(32);
  const other = "b".repeat(32);
  const first = "c".repeat(64);
  const second = "d".repeat(64);
  for (const stage of ["inventory", "move", "busy", "unreadable", "neighbor"]) {
    const store = TestProject.tmpdir("ttsc-evict-");
    const file = path.join(store, `${identity}-${first}.json`);
    let time = 0;
    const publish = async (
      owner: string,
      state: string,
      text: string,
      io = fs.promises,
    ) => {
      const claim = await claimSharedCompile(store, owner, state, {
        adopt: false,
        io,
        limits: owner === other ? { publications: 0, bytes: 0 } : undefined,
        now: () => time,
        pause: async () => {
          time += 1_000;
          if (time > 20_000) throw new Error("no takeover");
        },
      });
      assert.ok(claim?.kind === "compile");
      try {
        await claim.publish({
          externalInputHashes: {},
          externalInputRealpaths: {},
          result: { type: "success", typescript: { "main.ts": text } },
          scratchDirectory: path.resolve(text),
        });
      } finally {
        claim.release();
      }
    };
    await publish(identity, first, "original");
    await publish(identity, second, "current");
    const holder =
      stage === "busy"
        ? await claimSharedCompile(store, identity, first, { adopt: false })
        : undefined;
    let inspections = 0;
    let replaced = false;
    const io = new Proxy(fs.promises, {
      get(host, property) {
        const member = Reflect.get(host, property);
        if (property !== "stat" && property !== "rename" && property !== "rm")
          return member;
        return async (...args: unknown[]) => {
          if (args[0] !== file) return Reflect.apply(member, host, args);
          if (property === "stat") {
            inspections++;
            if (stage === "unreadable" && inspections === 2)
              throw Object.assign(new Error("denied"), { code: "EACCES" });
            const stat = await Reflect.apply(member, host, args);
            if (stage === "neighbor") {
              const exact = {
                ino: 2n ** 53n + (replaced ? 1n : 0n),
                birthtimeMs: 1n,
                birthtimeNs: 1n,
                size: 1n,
              };
              for (const [key, value] of Object.entries(exact))
                stat[key] =
                  typeof stat[key] === "bigint" ? value : Number(value);
            }
            if (
              (stage === "inventory" || stage === "neighbor") &&
              inspections === 1
            ) {
              await publish(identity, first, "replacement");
              replaced = true;
            }
            return stat;
          }
          if (stage === "move") {
            await publish(identity, first, "replacement");
            replaced = true;
          }
          return Reflect.apply(member, host, args);
        };
      },
    });
    try {
      await publish(other, first, "trigger", io);
    } finally {
      if (holder?.kind === "compile") holder.release();
    }
    if (stage === "busy") assert.equal(holder?.kind, "compile");
    if (stage === "unreadable") assert.equal(inspections, 2);
    assert.equal(replaced, ["inventory", "move", "neighbor"].includes(stage));
    const reader = await claimSharedCompile(store, identity, first, {
      adopt: true,
      environment: {},
    });
    if (reader?.kind === "compile") reader.release();
    assert.ok(
      reader?.kind === "adopt",
      `${stage}: an old prune removed the replacement`,
    );
    const result = reader.publication.result;
    assert.ok(result.type === "success");
    assert.equal(
      result.typescript["main.ts"],
      replaced ? "replacement" : "original",
      stage,
    );
    await publish(identity, second, "current");
    await publish(other, first, "quiet");
    assert.equal(fs.existsSync(file), false, stage);
  }
}
