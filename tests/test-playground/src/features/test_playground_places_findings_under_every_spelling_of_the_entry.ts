import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import {
  BASE_OPTIONS,
  compilePayload,
  envelope,
  makeFakeWorker,
} from "../internal/fakeWorker";

/**
 * Verifies a finding keeps its place however the entry file is spelled (#4016).
 *
 * The virtual filesystem opens a path with `..` or a backslash, so the program
 * compiles. Its findings lay at the first line, as if they were of another
 * file.
 *
 * 1. Name one entry file by a plain path, by paths with `..`, and with a
 *    backslash.
 * 2. Compile and lint it while the compiler and the linter report the same place,
 *    and another file beside it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real service maps the findings and picks the JavaScript for the editor.
 * @evidence contracts/testing.md#independent-expectations The place is counted by hand in the authored source. The compiler reports the resolved path, and the linter one relative to the work directory.
 * @evidence contracts/testing.md#distinguishing-cases The other file has the same name in another folder, so a comparison of names alone places its finding too. Its JavaScript comes first in the output.
 * @evidence contracts/testing.md#execution-ownership A source unit over a fake compiler. It owns every worker that it makes.
 */
export const test_playground_places_findings_under_every_spelling_of_the_entry =
  async (): Promise<void> => {
    const source = "const x = 1;\nconst y: number = x;";
    const finding = {
      category: "error",
      code: 2322,
      start: 19,
      length: 1,
      line: 2,
      character: 7,
      messageText: "wrong",
    };
    const place = { line: 2, column: 7, length: 1, severity: "error" };
    const start = { line: 1, column: 1, length: 1, severity: "error" };
    const failures = new TestFailureLedger();
    for (const [workDir, entryFile] of [
      ["/app", "src/main.ts"],
      ["/work/../app", "src/main.ts"],
      ["/app", "lib/../src/main.ts"],
      ["/app", "src\\main.ts"],
    ] as const)
      await failures.rowAsync(`${workDir} and ${entryFile}`, async () => {
        const { service } = makeFakeWorker(
          { ...BASE_OPTIONS, workDir, entryFile, typiaPlugin: false },
          {
            build: () =>
              envelope({
                code: 2,
                result: compilePayload(
                  { "dist/lib/main.js": "OTHER", "dist/main.js": "ENTRY" },
                  [
                    { ...finding, file: "/app/src/main.ts" },
                    { ...finding, file: "/app/lib/main.ts" },
                  ],
                ),
              }),
            plugin: () =>
              envelope({
                code: 1,
                stderr: [
                  "src/main.ts:2:7 - error TS9001: [no-y] wrong",
                  "lib/main.ts:2:7 - error TS9001: [no-y] wrong",
                ].join("\n"),
              }),
          },
        );
        assert.deepEqual(await service.compile({ source }), {
          type: "failure",
          target: "javascript",
          value: "ENTRY",
          diagnostics: [
            { ...place, message: "wrong", code: "TS2322" },
            {
              ...start,
              message: "/app/lib/main.ts:2:7 - wrong",
              code: "TS2322",
            },
          ],
        });
        assert.deepEqual(await service.lint({ source }), {
          diagnostics: [
            { ...place, message: "[no-y] wrong", code: "TS9001" },
            {
              ...start,
              message: "lib/main.ts:2:7 - [no-y] wrong",
              code: "TS9001",
            },
          ],
        });
      });
    failures.throwIfFailed("a finding lost its place in the entry file");
  };
