import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a payload whose write was refused counts as stored only if the store
 * holds the bytes that its name promises.
 *
 * Windows refuses to replace a file that another worker holds open, and a full
 * disk stops a write halfway. A name that is trusted without its bytes would
 * serve a wrong module to every later worker.
 *
 * 1. Refuse the rename beside equal bytes, other bytes and no file.
 * 2. Stop a write halfway.
 *
 * @evidence contracts/testing.md#behavioral-verification The real write runs over real files. The supplied operation fails as the system would, and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations The text is a literal, and its name is the SHA-256 of its bytes by Node.
 * @evidence contracts/testing.md#distinguishing-cases Equal against other and absent bytes under one name, and a refused rename against a stopped write.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a temporary store for each row. The operations are supplied, so every system runs every row.
 */
export async function test_a_refused_payload_write_is_trusted_only_for_equal_bytes(): Promise<void> {
  const text = "export const value = 1;\n";
  const key = crypto.createHash("sha256").update(text).digest("hex");
  const result = {
    type: "success" as const,
    typescript: { "main.ts": text },
  };
  const refusal = (code: string): Error =>
    Object.assign(new Error(code), { code });
  const ledger = new TestFailureLedger();
  for (const [label, held, accepted] of [
    ["equal bytes", text, true],
    ["other bytes", "export const value = 2;\n", false],
    ["no file", undefined, false],
  ] as const)
    await ledger.rowAsync(label, async () => {
      const store = createSharedCompileStore();
      const writing = SharedCompilePayloads.write(store.directory, result, {
        ...fs.promises,
        rename: async (_from, to) => {
          if (held !== undefined) fs.writeFileSync(to, held);
          throw refusal("EPERM");
        },
      });
      if (accepted)
        assert.deepEqual((await writing).typescript, { "main.ts": key });
      else await assert.rejects(writing, { code: "EPERM" });
      assert.deepEqual(
        store.payloads(),
        held === undefined ? [] : [key],
        "no half file remains",
      );
    });
  await ledger.rowAsync("a full disk", async () => {
    const store = createSharedCompileStore();
    await assert.rejects(
      SharedCompilePayloads.write(store.directory, result, {
        ...fs.promises,
        writeFile: async (file) => {
          fs.writeFileSync(file as string, "export");
          throw refusal("ENOSPC");
        },
      }),
      { code: "ENOSPC" },
    );
    assert.deepEqual(store.payloads(), [], "no half file remains");
  });
  ledger.throwIfFailed("payloads whose write was refused");
}
