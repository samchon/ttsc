import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a worker can finish reading a replaced publication (#3299).
 *
 * 1. Adopt a project and give its marker a separate live process identity.
 * 2. Replace the same state under a different plugin environment. Read both
 *    versions and their maps for the first time after pruning, including a
 *    map moved aside by an interrupted prune.
 * 3. Release the old marker and keep the shared module and current bytes.
 * 4. Keep two live names with identical contents under zero history.
 *
 * @evidence contracts/testing.md#behavioral-verification Claims publish and adopt through the store. A copied process identity simulates an independent owner without replacing any process API.
 * @evidence contracts/testing.md#independent-expectations The authored texts and maps determine the lazy results. Only live payloads survive the zero count and byte budgets.
 * @evidence contracts/testing.md#distinguishing-cases One name changes bytes while two names share identical bytes. A common module survives both replacement and release.
 * @evidence contracts/testing.md#execution-ownership A unit owns the store, markers and project inputs. It starts no process or compiler.
 */
export async function test_shared_compile_keeps_replaced_live_payloads(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-replaced-");
  const uses = path.join(store, "uses");
  const payloads = path.join(store, "payloads");
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const limits = { publications: 0, bytes: 0 };
  const common = "export {};";
  const sourceMap = (name: string) => ({
    version: 3 as const,
    sources: [name],
    names: [],
    mappings: "AAAA",
  });
  const claim = (mode: string, key = state) =>
    claimSharedCompile(store, identity, key, {
      adopt: true,
      environment: { MODE: mode },
      limits,
    });
  const publish = async (mode: string, key = state) => {
    const owner = await claim(mode, key);
    assert.ok(owner?.kind === "compile");
    try {
      await owner.publish({
        externalInputHashes: {},
        externalInputRealpaths: {},
        scratchDirectory: store,
        result: {
          type: "success",
          typescript: { "main.ts": mode, "common.ts": common },
          sourceMaps: { "main.ts": sourceMap(mode) },
          environmentInputs: { MODE: mode },
        },
      });
    } finally {
      owner.release();
    }
  };
  const adopt = async (mode: string, key = state) => {
    const reader = await claim(mode, key);
    assert.ok(reader?.kind === "adopt");
    const result = reader.publication.result;
    assert.ok(result.type === "success");
    return result;
  };
  const otherOwner = (pid: number) => {
    const current = fs
      .readdirSync(uses)
      .filter((entry) => entry.endsWith(`.${ProcessOwner.name()}`));
    assert.equal(current.length, 1);
    const owner = ProcessOwner.format({
      pid,
      hostname: "elsewhere",
      scope: "another table",
    });
    const file = path.join(uses, current[0]!.replace(/\.[^.]+$/, `.${owner}`));
    fs.renameSync(path.join(uses, current[0]!), file);
    return file;
  };
  const payload = (text: string) =>
    path.join(payloads, crypto.createHash("sha256").update(text).digest("hex"));
  const present = (text: string) => fs.existsSync(payload(text));
  await publish("first");
  const first = await adopt("first");
  const held = otherOwner(123);
  await publish("second");
  assert.ok(
    present("first"),
    "a replacement discarded another reader's module",
  );
  const second = await adopt("second");
  otherOwner(124);
  const map = payload(JSON.stringify(sourceMap("first")));
  fs.renameSync(map, `${map}.retired.123.${crypto.randomUUID()}.tmp`);
  await publish("third", "d".repeat(32));
  for (const [result, mode] of [
    [first, "first"],
    [second, "second"],
  ] as const) {
    assert.equal(result.typescript["main.ts"], mode);
    assert.equal(result.typescript["common.ts"], common);
    assert.deepEqual(result.sourceMaps?.["main.ts"], sourceMap(mode));
  }

  fs.unlinkSync(held);
  const copy = "c".repeat(32);
  const file = (key: string) => path.join(store, `${identity}-${key}.json`);
  fs.copyFileSync(file(state), file(copy));
  await adopt("second", copy);
  otherOwner(125);
  await publish("fourth", "e".repeat(32));
  assert.ok(fs.existsSync(file(state)));
  assert.ok(fs.existsSync(file(copy)));
  assert.ok(!present("first"));
  assert.ok(!present(JSON.stringify(sourceMap("first"))));
  assert.ok(present(common));
  assert.ok(present("second"));
  assert.ok(!present("third"));
  assert.ok(present("fourth"));
  assert.equal(fs.readdirSync(payloads).length, 5);
}
