import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCompileWorkers } from "../../internal/shared-compile/createCompileWorkers";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a module whose stored text was altered is never delivered, its
 * intact neighbor is, and the next compile writes the right text again.
 *
 * Payloads are named by their content and shared between states. Reading all of
 * them at each publication or adoption would cost every worker the whole
 * project (samchon/ttsc#2313), so each reader proves the text that it takes.
 *
 * 1. Alter one text of a publication, and ask for it.
 * 2. Alter a text that the next state shares, publish that state and ask for it.
 * 3. Adopt a publication, alter one of its two texts, and read both.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish and adopt in one store whose files the test alters. Compiles are counted, and the files are compared.
 * @evidence contracts/testing.md#independent-expectations The name of a payload is the SHA-256 of its text by Node. An altered text is worth one compile, and a publication that reads nothing leaves it as it is.
 * @evidence contracts/testing.md#distinguishing-cases An altered text of the state itself against a shared one, a publisher against an adopter, and an altered module against its neighbor.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a temporary store for each row. No compiler runs; a claim that may compile is counted as a compile.
 */
export async function test_an_altered_payload_is_compiled_again_and_repaired(): Promise<void> {
  const identity = "f".repeat(32);
  const [first, second] = ["1".repeat(32), "2".repeat(32)] as const;
  const texts = (revision: number) => ({
    "a.ts": `export const a = ${revision};\n`,
    "b.ts": "export const b = 1;\n",
  });
  const sha256 = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a text of its own", async () => {
    const store = createSharedCompileStore();
    const { compiles, run } = createCompileWorkers(store);
    await run(identity, first, texts(1));
    const payload = store.payload(sha256(texts(1)["a.ts"]));
    assert.equal(fs.readFileSync(payload, "utf8"), texts(1)["a.ts"]);
    fs.writeFileSync(payload, "export const a = 3;\n");
    assert.deepEqual(await run(identity, first, texts(1)), texts(1));
    assert.equal(compiles(), 2, "an altered payload is not adopted");
  });
  await ledger.rowAsync("a text shared with another state", async () => {
    const store = createSharedCompileStore();
    const { compiles, run } = createCompileWorkers(store);
    await run(identity, first, texts(1));
    const altered = "export const b = 9;\n";
    const shared = store.payload(sha256(texts(1)["b.ts"]));
    fs.writeFileSync(shared, altered);
    await run(identity, second, texts(2));
    assert.equal(compiles(), 2);
    assert.equal(
      fs.readFileSync(shared, "utf8"),
      altered,
      "a publisher does not read what is stored",
    );
    await run(identity, second, texts(2));
    assert.equal(compiles(), 3, "an adopter refuses it");
    assert.equal(fs.readFileSync(shared, "utf8"), texts(2)["b.ts"]);
  });
  await ledger.rowAsync("a neighbor of an altered text", async () => {
    const store = createSharedCompileStore();
    const map = {
      version: 3 as const,
      names: [],
      sources: ["a.ts"],
      sourcesContent: [texts(1)["a.ts"]],
      mappings: "AAAA",
    };
    await store.publish(identity, first, {
      ...store.publication(),
      result: {
        type: "success",
        typescript: texts(1),
        sourceMaps: { "a.ts": map },
      },
    });
    const claim = await store.adopt(identity, first);
    if (claim?.kind === "compile") claim.release();
    assert.ok(claim?.kind === "adopt");
    const { result } = claim.publication;
    assert.ok(result.type === "success");
    fs.writeFileSync(store.payload(sha256(texts(1)["b.ts"])), "altered");
    assert.equal(result.typescript["a.ts"], texts(1)["a.ts"]);
    assert.deepEqual(result.sourceMaps?.["a.ts"], map);
    assert.throws(() => result.typescript["b.ts"], TtscSharedPayloadError);

    const again = await store.adopt(identity, first);
    if (again?.kind === "compile") again.release();
    assert.equal(again?.kind, "compile", "it is not adopted again");
  });
  ledger.throwIfFailed("texts that were altered in the store");
}
