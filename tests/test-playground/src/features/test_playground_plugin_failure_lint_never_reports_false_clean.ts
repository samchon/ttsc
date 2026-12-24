import assert from "node:assert/strict";

import { BASE_OPTIONS, envelope, makeFakeWorker } from "../internal/fakeWorker";

/**
 * Verifies a lint plugin failure is surfaced rather than reported as a clean
 * file.
 *
 * A lint plugin that fails to run must stay visible; it can never collapse into
 * an empty (clean) diagnostic list. A lint run that _completed_ — even with a
 * nonzero exit because it found violations — reports its parsed findings
 * unchanged.
 *
 * RA-03 (#664): the pre-fix lint path always parsed stderr and its catch branch
 * returned `{ diagnostics: [] }`, so a crashed or nonzero-with-no-output plugin
 * looked identical to a clean file.
 *
 * 1. Code 2 whose stderr yields no parseable diagnostic → exactly one error
 *    diagnostic (a surfaced failure, not an empty clean result).
 * 2. Rejected plugin call → exactly one error diagnostic.
 * 3. Negative twin: code 2 whose stderr parses into real findings → those findings
 *    are preserved, not replaced by a generic failure. The entry keeps its
 *    position; the configuration file's location moves into the message.
 * 4. Boundary: code 0 with empty stderr → genuinely clean empty result.
 *
 * @evidence contracts/testing.md#behavioral-verification createWorkerCompilerService.lint surfaces nonzero/unparseable output and plugin rejection as contextual errors, preserves completed linter findings exactly, places only those of the entry on the source, and permits genuine clean code0/empty stderr.
 * @evidence contracts/testing.md#independent-expectations Literal panic/terminated messages and a complete authored TS9001 no-magic diagnostic independently pin source coordinates, severity, span and message; empty findings are expected only for the completed clean control.
 * @evidence contracts/testing.md#distinguishing-cases Nonzero no-findings, rejected call, nonzero parsed findings and zero clean output separate failure from completed violation/clean outcomes, and the entry spelled relative and absolute contrasts with another file; no count-only diagnostic oracle certifies a generic substituted finding.
 * @evidence contracts/testing.md#execution-ownership This named entry owns its makeFakeWorker service instances and injected plugin envelopes, calling the authored lint pipeline/parser in process without native/WASM producer, browser Worker or host transport.
 */
export const test_playground_plugin_failure_lint_never_reports_false_clean =
  async () => {
    const source = "export const x = 1;\n";
    const opts = { ...BASE_OPTIONS, lintPlugin: {} } as const;

    // 1. Nonzero exit, no parseable diagnostic → surfaced failure.
    {
      const { service } = makeFakeWorker(opts, {
        plugin: () =>
          envelope({ code: 2, stderr: "panic: lint host exploded" }),
      });
      const { diagnostics } = await service.lint({ source });
      assert.equal(diagnostics.length, 1, "a failed lint must not look clean");
      assert.equal(diagnostics[0]?.severity, "error");
      assert.deepEqual(diagnostics, [
        {
          line: 1,
          column: 1,
          length: 1,
          severity: "error",
          message: "panic: lint host exploded",
          code: "PLUGIN",
        },
      ]);
    }

    // 2. Rejected call → surfaced failure.
    {
      const { service } = makeFakeWorker(opts, {
        plugin: () => {
          throw new Error("worker terminated");
        },
      });
      const { diagnostics } = await service.lint({ source });
      assert.equal(
        diagnostics.length,
        1,
        "a rejected lint must not look clean",
      );
      assert.match(String(diagnostics[0]?.message), /worker terminated/);
      assert.deepEqual(diagnostics, [
        {
          line: 1,
          column: 1,
          length: 1,
          severity: "error",
          message: "worker terminated",
          code: "PLUGIN",
        },
      ]);
    }

    // 3. Negative twin: a completed linter's real findings survive intact,
    //    whether it prints the entry relative to the project or absolute.
    for (const file of ["src/playground.ts", "/work/src/playground.ts"]) {
      const { service } = makeFakeWorker(opts, {
        plugin: () =>
          envelope({
            code: 2,
            stderr: [
              `${file}:1:14 - error TS9001: [no-magic] avoid literals`,
              "lint.config.ts:1:14 - error TS9002: unknown rule",
              "",
            ].join("\n"),
          }),
      });
      const { diagnostics } = await service.lint({ source });
      assert.deepEqual(diagnostics, [
        {
          line: 1,
          column: 14,
          length: 1,
          severity: "error",
          code: "TS9001",
          message: "[no-magic] avoid literals",
        },
        {
          line: 1,
          column: 1,
          length: 1,
          severity: "error",
          code: "TS9002",
          message: "lint.config.ts:1:14 - unknown rule",
        },
      ]);
    }

    // 4. Boundary: a completed clean run is genuinely empty.
    {
      const { service } = makeFakeWorker(opts, {
        plugin: () => envelope({ code: 0, stderr: "" }),
      });
      const { diagnostics } = await service.lint({ source });
      assert.equal(diagnostics.length, 0, "a clean lint is legitimately empty");
    }
  };
