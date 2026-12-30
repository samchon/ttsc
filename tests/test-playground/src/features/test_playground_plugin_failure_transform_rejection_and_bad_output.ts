import assert from "node:assert/strict";

import {
  BASE_OPTIONS,
  compilePayload,
  envelope,
  makeFakeWorker,
} from "../internal/fakeWorker";

/**
 * Verifies a rejected or unparseable transform completion fails the build while
 * empty output succeeds.
 *
 * Abnormal transform completions — a rejected plugin call and code-0 output
 * that cannot be parsed — are failures, not fall-throughs to an untransformed
 * build. A code-0 call with empty stdout is the boundary: it is a legitimate
 * "nothing to rewrite" success.
 *
 * RA-03 (#664): the pre-fix code caught rejections and parse errors and then
 * compiled the original source, reporting success. Each abnormal case must now
 * return `type: "error"` with the build never invoked.
 *
 * 1. `api.plugin` rejects with an error, a record or a text → error with that
 *    message, build skipped.
 * 2. Code 0 with non-JSON stdout → error (unusable configured transform).
 * 3. Boundary: code 0 with empty stdout → success, build runs once (no rewrite was
 *    produced, so the original source is compiled legitimately).
 *
 * @evidence contracts/testing.md#behavioral-verification createWorkerCompilerService.compile rejects a throwing transform and unusable code0 JSON without invoking build, while empty code0 output legitimately builds the original source once.
 * @evidence contracts/testing.md#independent-expectations Independent build logs, literal wasm host crashed message, authored malformed JSON and exact originalTS/emittedJS define rejection/no-op semantics without deriving expected values from the service.
 * @evidence contracts/testing.md#distinguishing-cases Rejected call, nonJSON stdout and empty successful stdout preserve three separate instances; the no-op control must retain the original source bytes passed to the host.
 * @evidence contracts/testing.md#execution-ownership This source entry owns all three makeFakeWorker instances and envelope/record assertions, exercising the actual service parser/gating with injected operations and no browser Worker or native/WASM artifact.
 */
export const test_playground_plugin_failure_transform_rejection_and_bad_output =
  async () => {
    const source = "export const x = 1;";
    const opts = {
      ...BASE_OPTIONS,
      typiaPlugin: {},
      lintPlugin: false,
    } as const;

    // 1. Rejected plugin call. A value of another realm is no `Error` here.
    for (const thrown of [
      new Error("wasm host crashed"),
      { message: "wasm host crashed" },
      "wasm host crashed",
    ]) {
      const { service, record } = makeFakeWorker(opts, {
        plugin: () => {
          throw thrown;
        },
        build: () => envelope({ result: compilePayload({ "index.js": "1;" }) }),
      });
      const result = await service.compile({ source });
      assert.equal(result.type, "error", "a rejected transform must error");
      assert.equal(
        record.build.length,
        0,
        "no build after a rejected transform",
      );
      assert.deepEqual(result.value, { message: "wasm host crashed" });
    }

    // 2. code 0 but unparseable transform output.
    {
      const { service, record } = makeFakeWorker(opts, {
        plugin: () => envelope({ code: 0, stdout: "<<<not json>>>" }),
        build: () => envelope({ result: compilePayload({ "index.js": "1;" }) }),
      });
      const result = await service.compile({ source });
      assert.equal(
        result.type,
        "error",
        "unparseable transform output must error",
      );
      assert.equal(record.build.length, 0, "no build after unusable output");
    }

    // 3. Boundary: code 0 with empty stdout is a legitimate no-op success.
    {
      const { service, record } = makeFakeWorker(opts, {
        plugin: () => envelope({ code: 0, stdout: "" }),
        build: () =>
          envelope({ result: compilePayload({ "src/playground.js": "x=1;" }) }),
      });
      const result = await service.compile({ source });
      assert.equal(result.type, "success", "empty transform output is a no-op");
      assert.equal(result.value, "x=1;");
      assert.equal(record.build.length, 1, "no-op transform still builds once");
      assert.equal(
        record.writes["/work/src/playground.ts"],
        source,
        "a no-op transform must preserve original source bytes",
      );
    }
  };
