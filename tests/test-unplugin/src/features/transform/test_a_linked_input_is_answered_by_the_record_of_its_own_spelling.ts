import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { inputSignatureSlot } from "../../../../../packages/unplugin/src/core/transform/validation/inputSignatureSlot";
import { matchesRecordedInput } from "../../../../../packages/unplugin/src/core/transform/validation/matchesRecordedInput";
import { evidencedWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/evidencedWatchInput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies the three readers of a generation take the same record for an input
 * that has several.
 *
 * A link outside of the project walk can lead to a file inside of it. The
 * compiler recorded its text there, and the walk its bytes, so the two hashes
 * differ although nothing changed. A reader that takes the other one compiles
 * again for each module, or keeps a stale output.
 *
 * 1. Link a folder to the sources, whose file starts with a byte order mark.
 * 2. Give the linked spelling one record of each class beside the bytes of the
 *    walk. Let the record of its class be right and all others wrong, and the
 *    other way round.
 * 3. Assert which record decides the comparison, which one the watch input
 *    carries, and where the metadata of the input is kept.
 * 4. Ask for the file by its own name, which no predicate names.
 *
 * @evidence contracts/testing.md#behavioral-verification The comparison, the watch evidence and the slot are read from authored generations over one real file.
 * @evidence contracts/testing.md#independent-expectations The hashes are digests of the bytes the case wrote, with and without the mark. The compiler answered for the spelling it was given, so its record comes before the bytes of the walk, and a predicate before a hash.
 * @evidence contracts/testing.md#distinguishing-cases Each class is right alone and wrong alone, so taking any other record gives the opposite answer. The two hashes of the same file differ.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal generations and a temporary project. No compiler starts.
 */
export function test_a_linked_input_is_answered_by_the_record_of_its_own_spelling(): void {
  const fixture = createCachedDeliveryUnitFixture();
  const ledger = new TestFailureLedger();
  try {
    const root = path.dirname(fixture.good.tsconfig);
    const text = "export {};\n";
    fs.writeFileSync(fixture.file, `\uFEFF${text}`);
    const digest = (value: string): string =>
      createHash("sha256").update(value).digest("hex");
    const bytes = digest(`\uFEFF${text}`);
    const compiled = digest(text);
    const other = digest("another text");
    const link = path.join(root, "linked");
    fs.symlinkSync(path.dirname(fixture.file), link, "junction");
    const linked = path.join(link, "main.ts");
    const physical = fs.realpathSync.native(fixture.file);

    type Records = {
      external?: string;
      graph?: true;
      predicate?: boolean;
      walked: string;
    };
    const read = (records: Records, input: string) => {
      const result = { ...fixture.good.result };
      const state = envelopeDerivation({
        projectRoot: fixture.good.projectRoot,
        result,
      });
      const identity = derivationIdentity(state, linked);
      const cached: TtscCachedProjectTransform = {
        ...fixture.good,
        inputHashes: { "src/main.ts": records.walked },
        result,
        ...(records.external === undefined
          ? {}
          : { externalInputHashes: { [identity]: records.external } }),
        ...(records.graph === undefined
          ? {}
          : { externalInputRealpaths: { [identity]: physical } }),
        ...(records.predicate === undefined
          ? {}
          : {
              externalInputObservations: {
                [linked]: { fileExists: records.predicate },
              },
            }),
      };
      const slot = inputSignatureSlot(cached, state, input);
      return {
        holds: matchesRecordedInput(cached, input),
        slot:
          slot === undefined
            ? undefined
            : [
                slot.signatures === cached.externalInputSignatures
                  ? "external"
                  : slot.signatures === cached.inputSignatures
                    ? "walk"
                    : "unknown",
                slot.key,
                slot.recorded,
              ],
        state: evidencedWatchInput(cached, state, input, (file) => file)
          .evidence?.state,
      };
    };
    const row = (
      name: string,
      input: string,
      records: Records,
      expected: ReturnType<typeof read>,
    ): void =>
      ledger.row(name, () => assert.deepEqual(read(records, input), expected));

    for (const right of [true, false]) {
      const says = right ? "right" : "wrong";
      const walked = right ? bytes : other;
      row(
        `the walk alone is ${says}`,
        linked,
        { walked },
        {
          holds: right,
          slot: ["walk", "src/main.ts", walked],
          state: { codec: "host", hash: walked },
        },
      );
      const host = right ? bytes : other;
      row(
        `the bytes of the link are ${says}`,
        linked,
        { external: host, walked: right ? other : bytes },
        {
          holds: right,
          slot: ["external", linked, host],
          state: { codec: "host", hash: host },
        },
      );
      const graph = right ? compiled : other;
      for (const [spelling, input] of [
        ["link", linked],
        ["file", fixture.file],
      ] as const)
        row(
          `the compiler's text is ${says}, asked by the ${spelling}`,
          input,
          { external: graph, graph: true, walked: right ? other : bytes },
          {
            holds: right,
            slot: ["external", input, graph],
            state: { codec: "graph", hash: graph, realpath: physical },
          },
        );
      row(
        `the predicate is ${says}`,
        linked,
        {
          external: right ? other : compiled,
          graph: true,
          predicate: right,
          walked: right ? other : bytes,
        },
        {
          holds: right,
          slot: undefined,
          state: { codec: "predicates", observation: { fileExists: right } },
        },
      );
    }
    row(
      "a predicate of the link says nothing of the file",
      fixture.file,
      { external: bytes, predicate: false, walked: other },
      {
        holds: true,
        slot: ["external", fixture.file, bytes],
        state: { codec: "host", hash: bytes },
      },
    );
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("a reader took another record");
}
