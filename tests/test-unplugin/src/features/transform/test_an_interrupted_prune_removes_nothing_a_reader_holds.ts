import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { SharedCompileStoreLimits } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";
import { interceptFilesystem } from "../../internal/shared-compile/interceptFilesystem";

/**
 * Verifies a prune that cannot inspect one file removes nothing, so a worker
 * that adopted a result still reads its texts, and that the next one catches
 * up.
 *
 * An adopter reads each text when it needs it. A prune that took a failed
 * inspection for an absence removed the files of a live reader
 * (samchon/ttsc#3276).
 *
 * 1. Adopt a result beside a damaged manifest and an older publication.
 * 2. Refuse one inspection of a prune that has no room for history.
 * 3. Read the adopted text, prune without a refusal, and read it again.
 *
 * @evidence contracts/testing.md#behavioral-verification A real publication prunes a real store through a view that refuses one operation. The files and the adopted text are compared.
 * @evidence contracts/testing.md#independent-expectations The text is a literal. A budget of nothing leaves only live results, so the test names what must stay and what must go.
 * @evidence contracts/testing.md#distinguishing-cases Each inspection of a prune, namely the marker folder, the presence, the metadata and the text of a manifest and the size of a payload, and a refused against a complete prune.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a temporary store for each row. The refusals are supplied, so every system runs every row.
 */
export async function test_an_interrupted_prune_removes_nothing_a_reader_holds(): Promise<void> {
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const text = "export const value = 1;\n";
  const sha256 = (value: string): string =>
    crypto.createHash("sha256").update(value).digest("hex");
  // The publisher uses another store, so no memory of this process replaces an
  // inspection of the pruned one.
  const origin = createSharedCompileStore();
  await origin.publish(
    identity,
    state,
    origin.publication({ "main.ts": text }),
  );
  const published = fs.readFileSync(origin.manifest(identity, state), "utf8");

  const ledger = new TestFailureLedger();
  for (const [operation, target] of [
    ["stat", "manifest"],
    ["readFile", "manifest"],
    ["readdir", "uses"],
    ["access", "manifest"],
    ["stat", "payload"],
  ] as const)
    await ledger.rowAsync(`${operation} of the ${target}`, async () => {
      const store = createSharedCompileStore();
      const held = store.manifest(identity, state);
      const payload = store.payload(sha256("previous"));
      fs.mkdirSync(path.dirname(payload));
      fs.writeFileSync(held, published);
      fs.writeFileSync(store.payload(sha256(text)), text);
      const reader = await store.adopt(identity, state);
      if (reader?.kind === "compile") reader.release();
      assert.ok(reader?.kind === "adopt");
      const { result } = reader.publication;
      assert.ok(result.type === "success");
      const [marker, ...others] = store.uses();
      assert.deepEqual(others, []);
      // Only the marker of a publisher rests on the presence of the manifest. A
      // reader's marker holds its own keys.
      const publisher = store.use(`${identity}-${state}.${process.pid}`);
      if (operation === "access") fs.writeFileSync(publisher, "");

      const broken = store.manifest("d".repeat(32), state);
      const history = store.manifest("e".repeat(32), state);
      const record = JSON.parse(published);
      record.result.typescript["main.ts"] = sha256("previous");
      fs.writeFileSync(broken, "{");
      fs.writeFileSync(payload, "previous");
      fs.writeFileSync(history, JSON.stringify(record));

      const refused = {
        manifest: held,
        payload,
        uses: path.dirname(publisher),
      }[target];
      const native = fs.promises;
      const prune = (limits: Partial<SharedCompileStoreLimits>, io = native) =>
        store.publish("f".repeat(32), state, store.publication(), {
          io,
          limits,
        });
      let attempts = 0;
      await prune(
        { publications: target === "payload" ? 1 : 0 },
        interceptFilesystem(async (method, args, call) => {
          if (method !== operation || args[0] !== refused) return call();
          attempts++;
          throw Object.assign(new Error("refused"), {
            code: operation === "access" ? "EACCES" : "EIO",
          });
        }),
      );
      assert.equal(attempts, 1);
      for (const file of [held, store.use(marker!), broken, history])
        assert.equal(fs.existsSync(file), true, path.basename(file));
      if (operation === "access") assert.ok(fs.existsSync(publisher));
      assert.equal(result.typescript["main.ts"], text);

      await prune({ publications: 0 });
      assert.equal(fs.existsSync(broken), false);
      assert.equal(fs.existsSync(history), false);
      assert.deepEqual(store.payloads(), [sha256(text)]);
      assert.equal(result.typescript["main.ts"], text);
    });
  ledger.throwIfFailed("prunes that were interrupted");
}
