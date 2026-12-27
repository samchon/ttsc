import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that pruning cannot interrupt an admitted lazy read (#3353).
 *
 * 1. Publish two states and leave the first in history.
 * 2. Adopt the first after a third publication lists the use markers.
 * 3. Read its text and map during their moves and after their return.
 * 4. Remove the text and leave only damaged or unfinished copies.
 *
 * @evidence contracts/testing.md#behavioral-verification The real store admits a reader. Supplied operations arrange its adoption and delivery between native filesystem operations.
 * @evidence contracts/testing.md#independent-expectations Both deliveries must return the authored text and map. Only the prune owns the saved names.
 * @evidence contracts/testing.md#distinguishing-cases Reads before restoration distinguish uninterrupted delivery from eventual recovery. A damaged saved file and a matching partial write cannot supply a missing module.
 * @evidence contracts/testing.md#execution-ownership This unit uses a temporary store and in-process claims. No worker, compiler or timer determines ordering.
 */
export async function test_shared_compile_reads_during_retirement(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-reading-");
  const uses = path.join(store, "uses");
  const identity = "a".repeat(32);
  const state = "1".repeat(32);
  const text = "export const first = true;";
  const map = {
    version: 3 as const,
    sources: ["first.ts"],
    names: [],
    mappings: "AAAA",
  };
  const payload = (value: string) =>
    SharedCompilePayloads.locate(
      store,
      crypto.createHash("sha256").update(value).digest("hex"),
    );
  const moduleFile = payload(text);
  const mapFile = payload(JSON.stringify(map));
  const publish = async (digit: string, io?: typeof fs.promises) => {
    const claim = await claimSharedCompile(store, identity, digit.repeat(32), {
      adopt: false,
      io,
      limits: io && { publications: 0, bytes: 0 },
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish({
        externalInputHashes: {},
        externalInputRealpaths: {},
        scratchDirectory: store,
        result: {
          type: "success",
          typescript: { "main.ts": digit === "1" ? text : digit },
          sourceMaps: digit === "1" ? { "main.ts": map } : undefined,
        },
      });
    } finally {
      claim.release();
    }
  };
  const adopt = async () => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
    });
    if (claim?.kind === "compile") claim.release();
    assert.ok(claim?.kind === "adopt");
    const result = claim.publication.result;
    assert.ok(result.type === "success");
    return () => [result.typescript["main.ts"], result.sourceMaps?.["main.ts"]];
  };
  await publish("1");
  await publish("2");
  const manifest = path.join(store, `${identity}-${state}.json`);
  const saved = fs.readFileSync(manifest);
  const reader: { read?: () => unknown[] } = {};
  const during: unknown[] = [];
  const io = new Proxy(fs.promises, {
    get(host, property) {
      const member = Reflect.get(host, property);
      if (property !== "readdir" && property !== "rename") return member;
      return async (...args: unknown[]) => {
        const value = await Reflect.apply(member, host, args);
        if (property === "readdir" && args[0] === uses)
          reader.read ??= await adopt();
        if (
          property === "rename" &&
          (args[0] === moduleFile || args[0] === mapFile)
        ) {
          try {
            during.push(reader.read!());
          } catch (error) {
            // Publication suppresses errors from pruning. Assert outside it.
            during.push(error);
          }
        }
        return value;
      };
    },
  });
  await publish("3", io);
  assert.ok(reader.read);
  const expected = [text, map];
  assert.deepEqual(
    during,
    [expected, expected],
    "an admitted reader lost its payload during retirement",
  );
  assert.deepEqual(reader.read(), expected);
  assert.ok(fs.existsSync(moduleFile) && fs.existsSync(mapFile));
  fs.writeFileSync(manifest, saved);
  assert.deepEqual((await adopt())(), expected);

  fs.unlinkSync(moduleFile);
  const aside = `${moduleFile}.retired.123.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(aside, "other");
  fs.writeFileSync(`${moduleFile}.123.${crypto.randomUUID()}.tmp`, text);
  fs.writeFileSync(`${moduleFile}.retired.123.unfinished.tmp`, text);
  assert.throws(reader.read, TtscSharedPayloadError);
  assert.equal(fs.readFileSync(aside, "utf8"), "other");
}
