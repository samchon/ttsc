import assert from "node:assert/strict";

import { mapDiagnostic } from "../../../../packages/playground/src/compiler/mapDiagnostic";
import { describeBundleFailure } from "../../../../packages/playground/src/react/internal/describeBundleFailure";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";
import {
  BASE_OPTIONS,
  type IFakeApi,
  compilePayload,
  envelope,
  makeFakeWorker,
} from "../internal/fakeWorker";

/**
 * Verifies a compile with typia on places every finding on the source in the
 * editor, whatever the transform moved, removed or added.
 *
 * The build reads rewritten files. A rewrite above a type error shifts it, a
 * rewrite of the wrong expression hides it, and generated code can fail on its
 * own. Only a check of the authored text can answer for the editor, and a
 * position elsewhere must be named instead of drawn on the entry.
 *
 * 1. Compile and bundle one source while the transform and the build report the
 *    same error at different positions, with and without the transform's own
 *    findings.
 * 2. Hide the error from the build, move it to generated code, to tsconfig.json
 *    and to a warning, and fail the check itself.
 * 3. Reject the source in the transform, with and without findings.
 * 4. Read the project after a build that succeeded and one that threw, and ask
 *    what Execute says about each result.
 *
 * @evidence contracts/testing.md#behavioral-verification createWorkerCompilerService.compile and bundle return the transform's or the check's findings at their authored line and column together with the JavaScript of the rewritten files, name the location of a finding outside the entry, turn a rejected transform into its findings, and leave the authored text in the project. Complete deep-equal results reject a position of the rewritten text, a lost emit or a hidden error.
 * @evidence contracts/testing.md#independent-expectations The authored source puts the wrong literal on line 3, column 14 and byte 66, counted by hand; the rewritten text has it on line 7. Both sets of coordinates are literals, so an implementation that mapped the build's diagnostic would report line 4 or 7 instead.
 * @evidence contracts/testing.md#distinguishing-cases Reported against absent transform findings (zero against one extra check), a shifted against a removed error, generated code against another file against a warning, a rejection with findings against one with text only, and a build that returns against one that throws.
 * @evidence contracts/testing.md#execution-ownership This entry owns every makeFakeWorker instance and runs the real service, mapping and Execute wording in the unit process with injected boot, API and host doubles; the native transform that produces such envelopes runs only in the website's wasm.
 */
export const test_playground_compile_reports_findings_on_the_authored_source =
  async (): Promise<void> => {
    // Lines 1 and 2 take 27 and 26 bytes, so the `x` of line 3 is byte 66.
    const source = [
      'import typia from "typia";',
      "typia.is<{ a: 1 }>(null);",
      "export const x: number = 'a';",
    ].join("\n");
    const entry = "/work/src/playground.ts";
    const sibling = "/work/src/sibling.ts";
    const rewritten = {
      "src/playground.ts": "// 4 generated lines\n\n\n\n\n\nconst x = 'a';",
      "src/sibling.ts": "GENERATED",
    };
    const js = { "dist/src/playground.js": "EMITTED" };

    const message = "Type 'string' is not assignable to type 'number'.";
    const error = {
      file: entry,
      category: "error",
      code: 2322,
      start: 66,
      length: 1,
      line: 3,
      character: 14,
      messageText: message,
    };
    const onSource = {
      line: 3,
      column: 14,
      length: 1,
      severity: "error" as const,
      message,
      code: "TS2322",
    };
    const shifted = { ...error, start: 32, line: 7, character: 7 };
    const elsewhere = (text: string, code: string) => ({
      line: 1,
      column: 1,
      length: 1,
      severity: "error" as const,
      message: text,
      code,
    });
    const failure = (
      value: string,
      ...diagnostics: ICompilerService.IDiagnostic[]
    ): ICompilerService.IResult => ({
      type: "failure",
      target: "javascript",
      value,
      diagnostics,
    });
    const transform = (over: object) => () =>
      envelope({ stdout: JSON.stringify({ typescript: rewritten, ...over }) });
    const result = (output: Record<string, string>, ...found: object[]) =>
      envelope({
        code: found.length === 0 ? 0 : 2,
        result: compilePayload(output, found),
      });

    const rows: {
      name: string;
      api: IFakeApi;
      expected: ICompilerService.IResult;
      checks: number;
      builds: number;
      /** What Execute prints instead of running; null when it runs. */
      execute: string | null;
    }[] = [
      {
        name: "the transform reports the error itself",
        api: {
          plugin: transform({ diagnostics: [error] }),
          build: () => result(js, shifted),
        },
        expected: failure("EMITTED", onSource),
        checks: 0,
        builds: 1,
        execute: null,
      },
      {
        name: "a clean transform report needs no check",
        api: {
          plugin: transform({ diagnostics: [] }),
          build: () => result(js),
        },
        expected: { type: "success", target: "javascript", value: "EMITTED" },
        checks: 0,
        builds: 1,
        execute: null,
      },
      {
        name: "a transform without findings costs one check",
        api: {
          plugin: transform({}),
          check: () => result({}, error),
          build: () => result(js, shifted),
        },
        expected: failure("EMITTED", onSource),
        checks: 1,
        builds: 1,
        execute: null,
      },
      {
        name: "null findings of a Go plugin read as absent",
        api: {
          plugin: transform({ diagnostics: null }),
          check: () => result({}, error),
          build: () => result(js),
        },
        expected: failure("EMITTED", onSource),
        checks: 1,
        builds: 1,
        execute: null,
      },
      {
        // Its warnings are not the author's, so only the error is shown.
        name: "only the generated code fails",
        api: {
          plugin: transform({ diagnostics: [] }),
          build: () => result(js, { ...shifted, category: "warning" }, shifted),
        },
        expected: failure(
          "EMITTED",
          elsewhere(`typia output ${entry}:7:7 - ${message}`, "TS2322"),
        ),
        checks: 0,
        builds: 1,
        execute: null,
      },
      {
        name: "a finding of another file names its place",
        api: {
          plugin: transform({
            diagnostics: [
              {
                file: "/work/tsconfig.json",
                category: "error",
                code: 5023,
                start: 30,
                length: 4,
                line: 2,
                character: 5,
                messageText: "Unknown compiler option 'nope'.",
              },
            ],
          }),
          build: () => result({}),
        },
        expected: failure(
          "",
          elsewhere(
            "/work/tsconfig.json:2:5 - Unknown compiler option 'nope'.",
            "TS5023",
          ),
        ),
        checks: 0,
        builds: 1,
        execute:
          "1:1 - TS5023: /work/tsconfig.json:2:5 - Unknown compiler option 'nope'.",
      },
      {
        name: "a warning of the source is not a failure",
        api: {
          plugin: transform({
            diagnostics: [{ ...error, category: "warning" }],
          }),
          build: () => result(js),
        },
        expected: { type: "success", target: "javascript", value: "EMITTED" },
        checks: 0,
        builds: 1,
        execute: null,
      },
      {
        name: "a check that cannot run stops the compile",
        api: {
          plugin: transform({}),
          check: () => envelope({ code: 2, stderr: "check trapped" }),
          build: () => result(js),
        },
        expected: {
          type: "error",
          target: "javascript",
          value: { message: "check trapped" },
        },
        checks: 1,
        builds: 0,
        execute: "check trapped",
      },
      {
        name: "typia rejects a type",
        api: {
          plugin: () =>
            envelope({
              code: 3,
              stdout: JSON.stringify({
                typescript: rewritten,
                diagnostics: [
                  {
                    file: entry,
                    category: "error",
                    code: "typia.is",
                    start: 27,
                    length: 24,
                    line: 2,
                    character: 1,
                    messageText: "typia transform error: unsupported type",
                  },
                ],
              }),
            }),
          build: () => result(js),
        },
        expected: failure("", {
          line: 2,
          column: 1,
          length: 24,
          severity: "error",
          message: "typia transform error: unsupported type",
          code: "typia.is",
        }),
        checks: 0,
        builds: 0,
        execute: "2:1 - typia.is: typia transform error: unsupported type",
      },
      {
        name: "a rejection without findings keeps its text",
        api: {
          plugin: () => envelope({ code: 2, stderr: "bad flag" }),
          build: () => result(js),
        },
        expected: {
          type: "error",
          target: "javascript",
          value: { message: "bad flag" },
        },
        checks: 0,
        builds: 0,
        execute: "bad flag",
      },
      {
        name: "a rejection with a warning alone keeps its text",
        api: {
          plugin: () =>
            envelope({
              code: 2,
              stderr: "typia stopped",
              stdout: JSON.stringify({
                typescript: {},
                diagnostics: [{ ...error, category: "warning" }],
              }),
            }),
          build: () => result(js),
        },
        expected: {
          type: "error",
          target: "javascript",
          value: { message: "typia stopped" },
        },
        checks: 0,
        builds: 0,
        execute: "typia stopped",
      },
    ];

    const failures: unknown[] = [];
    for (const verb of ["compile", "bundle"] as const)
      for (const row of rows)
        try {
          const label = `${verb}: ${row.name}`;
          const { service, record } = makeFakeWorker(
            { ...BASE_OPTIONS, lintPlugin: false },
            {
              ...row.api,
              check: (opts) => {
                assert.equal(record.writes[entry], source, label);
                return row.api.check!(opts);
              },
            },
          );
          const actual = await service[verb]({ source });
          assert.deepEqual(actual, row.expected, label);
          assert.equal(record.check.length, row.checks, `${label} (checks)`);
          assert.equal(record.build.length, row.builds, `${label} (builds)`);
          assert.equal(record.writes[entry], source, `${label} (restored)`);
          assert.equal(describeBundleFailure(actual), row.execute, label);
        } catch (thrown) {
          failures.push(thrown);
        }
    if (failures.length)
      throw new AggregateError(failures, "Authored finding matrix failed");

    // Another rewritten file returns to its authored text as well, also when
    // the build throws, so the next request never transforms generated code.
    for (const fail of [false, true]) {
      const { service, record } = makeFakeWorker(
        { ...BASE_OPTIONS, lintPlugin: false },
        {
          plugin: transform({ diagnostics: [] }),
          build: () => {
            assert.equal(record.writes[sibling], "GENERATED");
            if (fail) throw new Error("wasm runtime trapped");
            return result(js);
          },
        },
      );
      record.writes[sibling] = "AUTHORED";
      const actual = await service.compile({ source });
      assert.equal(actual.type, fail ? "error" : "success");
      assert.equal(record.writes[sibling], "AUTHORED");
    }

    // A configured path may be spelled differently from the resolved one.
    const file = { ...error, category: "error" as const };
    assert.deepEqual(
      mapDiagnostic(file, source, "/work//./src/playground.ts"),
      onSource,
    );
    assert.equal(mapDiagnostic(file, source, "/other/playground.ts").line, 1);
    assert.equal(
      mapDiagnostic({ ...file, file: null }, source, entry).line,
      3,
      "a finding without a file belongs to the source",
    );
    assert.equal(
      describeBundleFailure({ type: "error", target: "javascript", value: {} }),
      "Bundle failed",
      "an error without a message must not look like a run",
    );
  };
