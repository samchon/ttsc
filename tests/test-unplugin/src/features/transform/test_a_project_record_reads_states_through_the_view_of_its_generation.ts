import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import { notifyProjectRecord } from "../../../../../packages/unplugin/src/core/transform/watch/notifyProjectRecord";
import { watchInputEvidenceMatchesDisk } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesDisk";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a project record takes the state of an input without evidence from
 * the view that its generation was compiled from.
 *
 * The state came from the disk. A record then agreed with the disk although the
 * output was made of the bytes of the view, and a later start restored it
 * (samchon/ttsc#3941).
 *
 * 1. Deliver a generation of a view that shows other bytes for one input and for
 *    one routing config, and hides a file.
 * 2. Change the view of the routing config, and deliver in a new pass.
 * 3. Repeat the first step with a generation that has no view.
 *
 * @evidence contracts/testing.md#behavioral-verification The production delivery writes real records, the production reader reads them, and the production proof compares them with the disk.
 * @evidence contracts/testing.md#independent-expectations Each expected state is the digest of an authored text. The bytes of the view and of the disk differ, so agreement with the disk would be wrong.
 * @evidence contracts/testing.md#distinguishing-cases An input, a routing config, a hidden file and a second pass, against the same generation without a view.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler or host starts.
 */
export function test_a_project_record_reads_states_through_the_view_of_its_generation(): void {
  const ledger = new TestFailureLedger();
  const digest = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  for (const viewed of [true, false])
    ledger.row(viewed ? "a view" : "no view", () => {
      const fixture = createCachedDeliveryUnitFixture();
      try {
        const root = fixture.good.projectRoot;
        const at = (name: string): string => path.join(root, name);
        const shown = new Map<string, string | undefined>();
        for (const name of ["input", "routing", "hidden"]) {
          fs.writeFileSync(at(name), `${name} of the disk`);
          shown.set(
            at(name),
            name === "hidden" ? undefined : `${name} of the view`,
          );
        }
        const result = { ...fixture.good.result };
        if (viewed)
          TRANSFORM_RESULT_FILESYSTEM.set(result, {
            ...DEFAULT_FILESYSTEM_OPERATIONS,
            readFile: (file) => {
              if (!shown.has(file))
                return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
              const text = shown.get(file);
              if (text !== undefined) return Buffer.from(text);
              throw Object.assign(new Error("hidden"), { code: "ENOENT" });
            },
            stat: (file) => {
              if (!shown.has(file) || shown.get(file) !== undefined)
                return DEFAULT_FILESYSTEM_OPERATIONS.stat(file);
              throw Object.assign(new Error("hidden"), { code: "ENOENT" });
            },
          });
        const cached = { ...fixture.good, result };
        const handed: TtscProjectRegistration[] = [];
        /** The recorded state of each file, and whether the disk has it. */
        const deliver = (epoch: number) => {
          cached.deliveryEpoch = epoch;
          notifyProjectRecord(
            {
              register: (registration) => void handed.push(registration),
              toolDirectory: path.join(root, ".ttsc", "record"),
              watching: false,
            },
            cached,
            false,
            () => [{ file: at("input") }, { file: at("hidden") }],
            epoch === 1 ? [{ file: at("routing") }] : [],
          );
          const record = readProjectRecordFile(handed.at(-1)!.record);
          return Object.fromEntries(
            ["input", "routing", "hidden"].map((name) => {
              const evidence = record!.inputs[at(name)]!;
              const { state } = evidence;
              assert.ok(state?.codec === "host");
              return [
                name,
                {
                  disk: watchInputEvidenceMatchesDisk(at(name), evidence),
                  missing: evidence.missing,
                  state: [`${name} of the view`, `${name} of the disk`, "later"]
                    .filter((text) => state.hash.endsWith(digest(text)))
                    .join(),
                },
              ];
            }),
          );
        };
        const present = (state: string) => ({
          disk: !viewed,
          missing: false,
          state,
        });
        const place = viewed ? "view" : "disk";
        const hidden = viewed
          ? { disk: false, missing: true, state: "" }
          : present("hidden of the disk");
        const told = "a record states what its generation read";
        assert.deepEqual(
          deliver(1),
          {
            input: present(`input of the ${place}`),
            routing: present(`routing of the ${place}`),
            hidden,
          },
          told,
        );
        shown.set(at("routing"), "later");
        assert.deepEqual(
          deliver(2),
          {
            input: present(`input of the ${place}`),
            routing: present(viewed ? "later" : "routing of the disk"),
            hidden,
          },
          told,
        );
      } finally {
        fixture.dispose();
      }
    });
  ledger.throwIfFailed("a record read another file system");
}
