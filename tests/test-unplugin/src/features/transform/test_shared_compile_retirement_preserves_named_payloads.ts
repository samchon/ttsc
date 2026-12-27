import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a refused return cannot discard the last named payload. A lazy
 * reader still needs its bytes after pruning (#3284).
 *
 * 1. Move a payload, then name it or refuse the second manifest listing.
 * 2. Deny the return rename or hard link and read the held module.
 * 3. Leave a competing file or deny both operations. Retry two prunes with and
 *    without a surviving publication or intact bytes.
 * 4. Leave malformed names and a live partial write beside a missing result.
 *
 * @evidence contracts/testing.md#behavioral-verification The store moves real bytes. Supplied operations refuse only the selected returns. A lazy reader verifies delivery after recovery.
 * @evidence contracts/testing.md#independent-expectations The fixture supplies the text, its SHA-256 name and each manifest answer. A named module needs its original text. No unclaimed copy needs to survive a successful prune.
 * @evidence contracts/testing.md#distinguishing-cases A named payload and an unknown listing require a return. Matching and conflicting replacements, single and double refusals, a retry and an orphan distinguish safe cleanup from data loss. The refused operations unit covers live and dead partial writes.
 * @evidence contracts/testing.md#execution-ownership The test-unplugin unit owns temporary files and supplied asynchronous operations. It starts no worker.
 */
export async function test_shared_compile_retirement_preserves_named_payloads(): Promise<void> {
  const native = fs.promises;
  const text = "export const value = 1;\n";
  const key = crypto.createHash("sha256").update(text).digest("hex");
  const named = new Set([key]);
  const refuse = (): never => {
    throw Object.assign(new Error("refused"), { code: "EIO" });
  };
  for (const mode of [
    "named",
    "unknown",
    "no links",
    "published",
    "conflict",
    "retry",
    "damaged",
    "replaced",
    "orphan",
  ]) {
    const store = TestProject.tmpdir("ttsc-retire-");
    const target = SharedCompilePayloads.locate(store, key);
    const directory = path.dirname(target);
    fs.mkdirSync(directory);
    fs.writeFileSync(target, text);
    const reader = SharedCompilePayloads.lazy(
      store,
      { "main.ts": key },
      (module) => module,
      () => assert.fail("a held publication lost its payload"),
    );
    let listings = 0;
    await SharedCompilePayloads.retire(
      store,
      new Set(),
      async () => {
        listings++;
        if (mode === "unknown") refuse();
        if (mode === "published") fs.writeFileSync(target, text);
        if (mode === "conflict") fs.writeFileSync(target, "other");
        return named;
      },
      () => true,
      {
        ...native,
        link: async (from, to) => {
          if (mode === "named" || mode === "unknown")
            return native.link(from, to);
          return refuse();
        },
        rename: async (from, to) => {
          if (to === target && mode !== "no links") refuse();
          return native.rename(from, to);
        },
      },
    );
    assert.equal(listings, 1);
    if (["retry", "orphan", "conflict", "damaged", "replaced"].includes(mode)) {
      if (mode === "conflict") {
        assert.equal(fs.readFileSync(target, "utf8"), "other");
        fs.unlinkSync(target);
      }
      const saved = fs.readdirSync(directory);
      assert.equal(saved.length, 1, mode);
      const aside = path.join(directory, saved[0]!);
      assert.equal(fs.readFileSync(aside, "utf8"), text);
      if (mode === "damaged" || mode === "replaced")
        fs.writeFileSync(aside, "damaged");
      if (mode === "replaced") fs.writeFileSync(target, text);
      const kept = mode === "orphan" ? new Set<string>() : named;
      const retry = () =>
        SharedCompilePayloads.retire(
          store,
          kept,
          async () => kept,
          () => true,
          native,
        );
      await Promise.all([retry(), retry()]);
      if (mode === "orphan" || mode === "damaged") {
        assert.deepEqual(fs.readdirSync(directory), []);
        continue;
      }
    }
    assert.deepEqual(
      fs.readdirSync(directory),
      [key],
      "refused return discarded a named payload",
    );
    assert.equal(reader["main.ts"], text, mode);
  }

  const store = TestProject.tmpdir("ttsc-unfinished-");
  const directory = path.join(store, "payloads");
  fs.mkdirSync(directory);
  const unfinished = [
    `${key}.${process.pid}.${crypto.randomUUID()}.tmp`,
    `${key}.retired.${process.pid}.invalid.tmp`,
    `invalid.retired.${process.pid}.${crypto.randomUUID()}.tmp`,
  ];
  for (const entry of unfinished)
    fs.writeFileSync(path.join(directory, entry), text);
  let listings = 0;
  await SharedCompilePayloads.retire(
    store,
    new Set(),
    async () => {
      listings++;
      return named;
    },
    () => false,
    native,
  );
  assert.equal(listings, 0);
  assert.deepEqual(fs.readdirSync(directory).sort(), unfinished.sort());
}
