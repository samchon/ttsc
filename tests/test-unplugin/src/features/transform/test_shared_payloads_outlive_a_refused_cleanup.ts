import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { SharedCompilePayloads } from "../../../../../packages/unplugin/src/core/transform/session/SharedCompilePayloads";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a payload write, a read and a retirement end with the right answer
 * when a removal is refused or a directory stands in the place of a file.
 *
 * Another process can hold any file of the store open. A write that failed over
 * its own cleanup would lose a finished compile, and a retirement that stopped
 * there would leave every payload behind it in the store.
 *
 * 1. Write a payload whose partial file cannot be removed.
 * 2. Read a payload whose name is a directory, and one whose saved copy is.
 * 3. Retire payloads while the date, the removal or the return is refused, and
 *    require the next retirement to finish the work.
 *
 * @evidence contracts/testing.md#behavioral-verification The payload store writes, reads and retires real files, and supplied operations refuse one step.
 * @evidence contracts/testing.md#independent-expectations The text and its SHA-256 name are authored. Only content that matches its name may be delivered, and only an unnamed payload may go.
 * @evidence contracts/testing.md#distinguishing-cases A refused date changes nothing, a refused removal leaves the saved copy, and a refused return keeps the only copy of a named payload.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary store.
 */
export async function test_shared_payloads_outlive_a_refused_cleanup(): Promise<void> {
  const native = fs.promises;
  const text = "export const value = 1;\n";
  const key = crypto.createHash("sha256").update(text).digest("hex");
  const refuse = async (): Promise<never> => {
    throw Object.assign(new Error("EIO"), { code: "EIO" });
  };
  const open = (content?: string) => {
    const store = TestProject.tmpdir("ttsc-unplugin-cleanup-");
    const directory = path.join(store, "payloads");
    fs.mkdirSync(directory);
    const file = SharedCompilePayloads.locate(store, key);
    if (content !== undefined) fs.writeFileSync(file, content);
    let refusals = 0;
    const record = SharedCompilePayloads.lazy(
      store,
      { "main.ts": key },
      (module) => module,
      () => (refusals += 1),
    );
    return {
      directory,
      file,
      names: (): string[] => fs.readdirSync(directory).sort(),
      read: (): string | undefined => record["main.ts"],
      refusals: (): number => refusals,
      retire: (
        named: readonly string[],
        io: Partial<SharedCompilePayloads.IO> = {},
      ) =>
        SharedCompilePayloads.retire(
          store,
          new Set(),
          async () => new Set(named),
          () => true,
          { ...native, ...io },
        ),
      store,
    };
  };
  const saved = `${key}.retired.${process.pid}.${crypto.randomUUID()}.tmp`;
  const ledger = new TestFailureLedger();

  await ledger.rowAsync("a partial file that cannot be removed", async () => {
    const at = open();
    const { typescript } = await SharedCompilePayloads.write(
      at.store,
      { type: "success", typescript: { "main.ts": text } },
      { ...native, rm: refuse },
    );
    assert.deepEqual(typescript, { "main.ts": key });
    assert.equal(at.read(), text);
  });

  ledger.row("a directory under the name of a payload", () => {
    const at = open();
    fs.mkdirSync(at.file);
    assert.throws(at.read, TtscSharedPayloadError);
    assert.equal(at.refusals(), 1, "the publication is refused");
  });
  ledger.row("a directory under the name of a saved copy", () => {
    const at = open();
    fs.mkdirSync(path.join(at.directory, saved));
    assert.throws(at.read, TtscSharedPayloadError);
    const copy = saved.replace(/[0-9a-f-]{36}\.tmp$/, "");
    fs.writeFileSync(
      path.join(at.directory, `${copy}${crypto.randomUUID()}.tmp`),
      text,
    );
    assert.equal(at.read(), text, "a real copy beside it is delivered");
  });

  await ledger.rowAsync("a partial name that is a directory", async () => {
    const at = open(text);
    const partial = `${key}.${process.pid}.0.tmp`;
    fs.mkdirSync(path.join(at.directory, partial));
    await at.retire([]);
    assert.deepEqual(at.names(), [partial], "the payload after it is retired");
  });
  await ledger.rowAsync("a refused date", async () => {
    const at = open(text);
    await at.retire([], { utimes: refuse });
    assert.deepEqual(at.names(), []);
  });
  await ledger.rowAsync("a refused removal", async () => {
    const at = open(text);
    await at.retire([], { rm: refuse });
    assert.equal(at.names().length, 1);
    assert.equal(fs.existsSync(at.file), false);
    await at.retire([]);
    assert.deepEqual(at.names(), []);
  });
  await ledger.rowAsync("a return whose target cannot be read", async () => {
    const at = open(text);
    await at.retire([key], {
      link: refuse,
      lstat: (async (file: string) => {
        if (file === at.file) return refuse();
        return native.lstat(file);
      }) as SharedCompilePayloads.IO["lstat"],
    });
    assert.equal(at.names().length, 1, "the only copy stays");
    assert.equal(at.read(), text);
    await at.retire([key]);
    assert.deepEqual(at.names(), [key]);
  });
  ledger.throwIfFailed("a refused cleanup changed the store");
}
