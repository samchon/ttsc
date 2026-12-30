import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PluginDescriptorInputObserver } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObserver";
import { PluginDescriptorProjectInputs } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorProjectInputs";

/**
 * Verifies the config of a descriptor evaluation is certified only with files
 * that stood still while it was read.
 *
 * The evaluation is reused as long as its reported inputs hold. A config read
 * while its chain was being rewritten would otherwise be reused for bytes it
 * never saw. Each case answers the read from a list of steps, so the exact
 * moment of a change is authored rather than raced.
 *
 * 1. Read an unmoved chain twice and report each file with its bytes, a missing
 *    candidate included.
 * 2. Rewrite an extended file during the second read, then create and delete the
 *    missing candidate during it. Each needs one more read.
 * 3. Rewrite the chain in every read, and expect the fourth project with every
 *    file ever seen reported as unstable.
 * 4. Throw from the first and from a later read, and expect the same error after
 *    the files were reported as unstable.
 * 5. Withdraw completeness for a config that cannot name its whole chain, and drop
 *    a template option that the last read no longer inherits.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production read over real files and checks the returned project, the number of reads and the reported records.
 * @evidence contracts/testing.md#independent-expectations Authored bytes and their SHA-256, literal read counts and the authored moment of each change decide the results.
 * @evidence contracts/testing.md#distinguishing-cases A still chain, one change, a candidate that came and went, endless change, two throws, an incomplete chain and a dropped option each expect another outcome.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary directory; the config reader is a list of steps, and no compiler or child runs.
 */
export function test_plugin_descriptor_project_inputs_certify_only_a_settled_read(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-descriptor-config-")),
  );
  try {
    const tsconfig = path.join(root, "tsconfig.json");
    const base = path.join(root, "base.json");
    const first = path.join(root, "first.json");
    const missing = path.join(root, "candidate", "missing.json");
    fs.mkdirSync(path.dirname(missing));

    interface Step {
      /** Runs inside the read, before it answers. */
      during?: () => void;
      extended?: string;
      complete?: boolean;
      option?: string;
    }
    const run = (steps: Step[]) => {
      fs.writeFileSync(tsconfig, "{ project }");
      fs.writeFileSync(base, "{ base }");
      fs.writeFileSync(first, "{ first }");
      // An old directory time makes every later entry change visible.
      fs.utimesSync(path.dirname(missing), 1, 1);
      const records: PluginDescriptorInputObserver.InputRecord[] = [];
      const templateOptions: Record<string, unknown> = {};
      let reads = 0;
      let withdrawn = 0;
      let project: { read: number } | undefined;
      let error: unknown;
      try {
        project = PluginDescriptorProjectInputs.read({
          tsconfig,
          readProject: () => {
            const step = steps[reads++];
            assert.ok(step, `read ${reads} was not expected`);
            step.during?.();
            if (step.option !== undefined) templateOptions[step.option] = true;
            return {
              configInputs: [missing],
              configInputsComplete: step.complete ?? true,
              configPaths: [tsconfig, step.extended ?? base],
              read: reads,
            };
          },
          templateOptions,
          report: (lines) =>
            records.push(...lines.map((line) => JSON.parse(line))),
          invalidate: () => {
            withdrawn += 1;
          },
        });
      } catch (caught) {
        error = caught;
      }
      return {
        error,
        options: Object.keys(templateOptions),
        read: project?.read,
        reads,
        records: records
          .map((record) => ({
            file: path.relative(root, record.resolved),
            hash: record.hash,
            unstable: record.unstable === true,
          }))
          .sort((x, y) => (x.file < y.file ? -1 : 1)),
        withdrawn,
      };
    };
    const digest = (text: string) =>
      crypto.createHash("sha256").update(text).digest("hex");
    const candidate = path.relative(root, missing);
    const stable = (baseText: string) => [
      { file: "base.json", hash: digest(baseText), unstable: false },
      { file: candidate, hash: null, unstable: false },
      { file: "tsconfig.json", hash: digest("{ project }"), unstable: false },
    ];
    const unstable = (records: { file: string; unstable: boolean }[]) =>
      records.map(({ file, unstable }) => [file, unstable]);

    const still = run([{}, {}]);
    assert.equal(still.error, undefined);
    assert.equal(still.read, 2);
    assert.deepEqual(still.records, stable("{ base }"));
    assert.equal(still.withdrawn, 0);

    const changed = run([
      {},
      { during: () => fs.writeFileSync(base, "{ changed base }") },
      {},
    ]);
    assert.equal(changed.read, 3);
    assert.deepEqual(changed.records, stable("{ changed base }"));

    const flickered = run([
      {},
      {
        during: () => {
          fs.writeFileSync(missing, "{}");
          fs.rmSync(missing);
        },
      },
      {},
    ]);
    assert.equal(flickered.read, 3);
    assert.deepEqual(flickered.records, stable("{ base }"));

    const rewrite = (text: string) => () => fs.writeFileSync(base, text);
    const restless = run([
      { extended: first },
      { during: rewrite("{ one }") },
      { during: rewrite("{ second }") },
      { during: rewrite("{ the third }") },
    ]);
    assert.equal(restless.error, undefined);
    assert.equal(restless.read, 4);
    assert.deepEqual(unstable(restless.records), [
      ["base.json", true],
      [candidate, true],
      ["first.json", true],
      ["tsconfig.json", true],
    ]);

    const refusal = new Error("the config cannot be read");
    const fail = () => {
      throw refusal;
    };
    const refused = run([{ during: fail }]);
    assert.equal(refused.error, refusal);
    assert.equal(refused.reads, 1);
    assert.deepEqual(unstable(refused.records), [["tsconfig.json", true]]);

    const interrupted = run([{}, { during: fail }]);
    assert.equal(interrupted.error, refusal);
    assert.equal(interrupted.reads, 2);
    assert.deepEqual(unstable(interrupted.records), [
      ["base.json", true],
      [candidate, true],
      ["tsconfig.json", true],
    ]);

    const unnamed = run([
      { complete: false, option: "typeRoots" },
      { complete: false, option: "baseUrl" },
    ]);
    assert.equal(unnamed.read, 2);
    assert.equal(unnamed.withdrawn, 2);
    assert.deepEqual(unnamed.options, ["baseUrl"]);
    assert.deepEqual(unnamed.records, stable("{ base }"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
