import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies contributor discovery uses the bytes its descriptor identifies. A
 * second read could hide a plugin while a save replaced the config (#3467).
 *
 * 1. Replace or remove the selected file after reading it. Restore the original in
 *    the evaluator and require the contributor and the original digest.
 * 2. Load again unchanged. The original bytes must find the cached evaluation.
 * 3. Count discovery reads for unchanged and replaced plain JSON. Neither needs an
 *    evaluation. A missing explicit config needs no read.
 * 4. Keep a change through evaluation. It must not supply evidence or a cached
 *    answer for the original config.
 *
 * @evidence contracts/testing.md#behavioral-verification The descriptor reads a real file through its supplied reader. Each save happens after the first read. The evaluator records the bytes it sees.
 * @evidence contracts/testing.md#independent-expectations The authored plugin and the SHA-256 of its config determine the contributor and digest. Only the observed config can key its evaluation.
 * @evidence contracts/testing.md#distinguishing-cases Explicit and discovered files cover both selection paths. Replacement, absence and stable contents separate selection from later checks. A persistent edit invalidates the discovery evidence.
 * @evidence contracts/testing.md#execution-ownership This test-lint unit supplies the reader and evaluator in process and writes only its private fixtures.
 */
export function test_plain_json_config_keeps_its_discovery_bytes(): void {
  const fixture = () => {
    const root = LintConfigCase.tree({ "contributor/demo.go": "" });
    const file = path.join(root, "lint.config.json");
    const source = path.join(root, "contributor");
    const active = JSON.stringify({ plugins: { demo: { source } } });
    fs.writeFileSync(file, active);
    return { active, file, root, source };
  };
  const plain = '{"rules":{}}';
  const unexpected = () => assert.fail("unexpected config evaluation");
  const failures = new TestFailureLedger();
  for (const explicit of [true, false]) {
    const found = explicit ? "a named config" : "a discovered config";
    const inputOf = (file: string) => {
      const context = LintConfigCase.context(file);
      return explicit
        ? context
        : { ...context, plugin: { transform: "@ttsc/lint" } };
    };
    for (const replacement of [plain, undefined])
      failures.row(
        `${found}, ${replacement === undefined ? "removed" : "replaced"}`,
        () => {
          const { active, file, source } = fixture();
          const input = inputOf(file);
          let reads = 0;
          const select = describeLintPlugin(input, {
            cached: true,
            readConfig: (name) => {
              const content = fs.readFileSync(name);
              if (++reads === 1) {
                if (replacement === undefined) fs.unlinkSync(name);
                else fs.writeFileSync(name, replacement);
              }
              return content;
            },
            evaluate: (name) => {
              fs.writeFileSync(name, active);
              return {
                dependencies: [LintConfigCase.fileRecord(name)],
                entries: [{ namespace: "demo", source }],
                environment: { reads: [] },
              };
            },
          });
          assert.deepEqual(
            select.contributors,
            [{ name: "demo", source }],
            "lost the contributor between discovery and selection",
          );
          assert.equal(
            select.hostInputHashes?.[file],
            LintConfigCase.sha256(active),
          );
          assert.equal(reads, 1, "discovery read the entry again");
          const cached = describeLintPlugin(input, {
            cached: true,
            evaluate: unexpected,
          });
          assert.deepEqual(cached.contributors, select.contributors);
        },
      );

    for (const [change, nextOf] of [
      ["unchanged", () => plain],
      ["replaced", (active: string) => active],
    ] as const)
      failures.row(`${found} without a plugin, ${change}`, () => {
        const { active, file } = fixture();
        fs.writeFileSync(file, plain);
        let reads = 0;
        const skipped = describeLintPlugin(inputOf(file), {
          cached: false,
          readConfig: (name) => {
            ++reads;
            const content = fs.readFileSync(name);
            fs.writeFileSync(name, nextOf(active));
            return content;
          },
          evaluate: unexpected,
        });
        assert.equal(reads, 1);
        assert.equal(skipped.contributors, undefined);
        assert.equal(
          skipped.hostInputHashes?.[file],
          LintConfigCase.sha256(plain),
        );
      });
  }

  failures.row("a named config that is missing", () => {
    const { file } = fixture();
    fs.unlinkSync(file);
    const missing = describeLintPlugin(LintConfigCase.context(file), {
      cached: true,
      readConfig: unexpected,
      evaluate: unexpected,
    });
    assert.equal(missing.hostInputHashes?.[file], null);
    assert.equal(missing.hostInputRealpaths?.[file], null);
  });

  failures.row("a change that lasts through the evaluation", () => {
    const { active, file, root, source } = fixture();
    const cache = path.join(
      root,
      "node_modules/.cache/ttsc/temp/ttsc-lint-config-cache",
    );
    const context = LintConfigCase.context(file);
    fs.mkdirSync(cache, { recursive: true });
    const moved = withoutSystemTemp(() =>
      describeLintPlugin(context, {
        cached: true,
        evaluate: (name) => {
          fs.writeFileSync(name, plain);
          return {
            dependencies: [LintConfigCase.fileRecord(name)],
            entries: [],
            environment: { reads: [] },
          };
        },
      }),
    );
    assert.equal(Object.hasOwn(moved.hostInputHashes!, file), false);
    assert.deepEqual(fs.readdirSync(cache), [], "published under stale bytes");
    fs.writeFileSync(file, active);
    const recovered = withoutSystemTemp(() =>
      describeLintPlugin(context, {
        cached: true,
        evaluate: (name) => ({
          dependencies: [LintConfigCase.fileRecord(name)],
          entries: [{ namespace: "demo", source }],
          environment: { reads: [] },
        }),
      }),
    );
    assert.deepEqual(recovered.contributors, [{ name: "demo", source }]);
    assert.equal(fs.readdirSync(cache).length, 1);
  });
  failures.throwIfFailed("a config was not read by its discovery bytes");
}
