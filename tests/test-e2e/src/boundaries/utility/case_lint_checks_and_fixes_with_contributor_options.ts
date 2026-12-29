import { TestLint, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

import { runtimeTraceDirectory } from "../../batch/runtimeTraceDirectory";
import { readE2eTraceMeasurements } from "../../internal/readE2eTraceMeasurements";
import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";

/**
 * Verifies installed check, fix and format reuse valid typed config inputs.
 *
 * 1. Configure the demo's marker rule next to a builtin fixable error.
 * 2. Repeat the strict check and require the same diagnostics with no config
 *    evaluation.
 * 3. Change the marker option, check exact fixed bytes and publish through an
 *    explicit output override without a new plugin build.
 * 4. Format, repeat without a write, and edit the imported format option. Then
 *    compare a clean native check with recovery after a broken configuration.
 *
 * @evidence contracts/testing.md#behavioral-verification The packed CLI reports ordered strict diagnostics on cold and unchanged checks. Launcher and native traces distinguish evaluation, build, and standalone checker attempts, and one edit of the typed config is evaluated once: the native host reads the result of the descriptor's evaluation. The clean native check omits the standalone compiler. A broken lint config triggers it and the unbuilt reference supplies its recovery diagnostic. Changing the marker updates the fix diagnostic. A settled format preserves bytes and mtime, while changing the imported option forces evaluation and a new format.
 * @evidence contracts/testing.md#independent-expectations Literal fixture lines prescribe the XXX warning, no-var error and TS18047 in source order. Literal complete output covers the authorized fix and both semicolon styles. The settled file receives an authored old mtime so a rewrite can be distinguished on a coarse filesystem. An actual config disk-hit is required separately from the absence of process attempts and starts.
 * @evidence contracts/testing.md#distinguishing-cases Cold and unchanged strict checks expose repeated evaluation. YYY and the semicolon edit distinguish stale config from valid binary reuse. A settled format performs no write. The unbuilt project reference distinguishes a complete native report from recovery through the standalone checker.
 * @evidence contracts/testing.md#execution-ownership The utility boundary registers this scenario over an installed launcher. It runs the actual three CLI entry points and their native diagnostic and write results.
 * @evidence contracts/e2e.md#necessary-boundary Direct rules cannot verify the packed launcher's descriptor extraction, sidecar disk cache or actual native contributor and write boundaries.
 * @evidence contracts/e2e.md#shared-execution All requests share one installed consumer and the same plugin build inputs. Unchanged requests measure reuse across fresh command processes. Config edits vary only the inputs needed to exercise invalidation and write behavior.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The boundary owns a child consumer and observations below the CI sink or its fixture. Trace sequences separate the actual commands. The boundary performs synchronous launches and retains the child root on unresolved direct launcher failure. The toolchain cache belongs to the installed consumer.
 * @evidence contracts/e2e.md#preserved-coverage Custom marker controls, strict forwarding, typed input changes, explicit output placement and the fix and format bytes remain covered. The original cold and warm binary build contrast uses actual process attempts.
 */
export function case_lint_checks_and_fixes_with_contributor_options(
  root: string,
  run: (args: string[], env?: NodeJS.ProcessEnv) => SpawnSyncReturns<string>,
): void {
  TestUtilityPlugins.seedPackages(root, ["lint"]);
  fs.symlinkSync(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "lint",
      "test",
      "lint-contributor-demo",
    ),
    path.join(root, "node_modules", "lint-contributor-demo"),
    "junction",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: { "@ttsc/lint": "*" },
    }),
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: false,
        noEmit: true,
        types: [],
      },
      files: ["index.ts"],
    }),
  );
  const config = path.join(root, "lint.config.ts");
  fs.writeFileSync(
    config,
    `import type { ITtscLintConfig } from "@ttsc/lint";
import demo from "lint-contributor-demo";
import marker from "./marker.ts";
export default {
  plugins: { demo },
  rules: { "no-var": "error", "demo/no-marker-comment": ["warning", { markers: [marker] }] },
} satisfies ITtscLintConfig;
`,
  );
  const marker = path.join(root, "marker.ts");
  fs.writeFileSync(marker, 'export default "XXX";\n');
  const source = path.join(root, "index.ts");
  const comments = "// TODO default\n// XXX first\n// YYY second\n";
  const nullable =
    "export const lengthOf = (value: string | null): number => value.length";
  const input =
    comments + "var counter = 1;\nexport { counter };\n" + nullable + ";\n";
  fs.writeFileSync(source, input);

  const traceRoot = runtimeTraceDirectory(root, "utility-lint");
  let cursor: Record<string, number> = {};
  const evaluators = [
    "lint-config-node-runtime-probe",
    "lint-typescript-config-plugin-extractor",
    "lint-config-loader",
  ];
  const observed = (args: string[]) => {
    const result = run(args, {
      TTSC_E2E_TRACE: traceRoot,
      TTSC_LINT_DISABLE_CONFIG_CACHE: undefined,
    });
    const traces = readE2eTraceMeasurements(traceRoot, [result.pid], cursor);
    assert.deepEqual(traces.integrityProblems, []);
    assert.deepEqual(traces.incompleteProcessInvocations, []);
    cursor = traces.lastWriterSequences;
    const attempts: string[] = [];
    const starts: string[] = [];
    const standaloneChecks: string[][] = [];
    for (const { observation } of traces.processObservations) {
      const owner = observation.data?.owner;
      const argv = "argv" in observation ? observation.argv : undefined;
      if (
        observation.event === "process-attempt" &&
        observation.writerPid === result.pid &&
        Array.isArray(argv) &&
        typeof argv[0] === "string" &&
        /^tsc(?:\.exe)?$/.test(path.basename(argv[0])) &&
        argv.includes("--noEmit")
      )
        standaloneChecks.push(argv);
      const isGoBuild =
        Array.isArray(argv) &&
        typeof argv[0] === "string" &&
        /^go(?:\d[\d.]*)?(?:\.exe)?$/.test(path.basename(argv[0])) &&
        argv[1] === "build";
      const work = isGoBuild ? "go build" : owner;
      if (
        typeof work !== "string" ||
        (!isGoBuild && !evaluators.includes(work))
      )
        continue;
      if (observation.event === "process-attempt") attempts.push(work);
      if (
        observation.event === "process-result" &&
        (observation.started ?? observation.data?.started) === true
      )
        starts.push(work);
    }
    const events = traces.writerObservations.map(
      ({ observation }) => observation,
    );
    const configOutcomes = events.flatMap(({ data, event }) =>
      event === "config-cache-outcome" && data?.location === config
        ? [data.outcome]
        : [],
    );
    const pluginCompiles = events.filter(
      ({ event, data }) =>
        event === "capability-resolution" &&
        data?.phase === "plugin-build-cache-admission" &&
        data.pluginName === "@ttsc/lint" &&
        data.outcome === "compile-owned",
    ).length;
    return {
      ...result,
      attempts,
      starts,
      configOutcomes,
      pluginCompiles,
      standaloneChecks,
    };
  };
  const hasInProcessRegisterHooks =
    typeof (globalThis as { Bun?: unknown }).Bun !== "object" &&
    typeof (Module as { registerHooks?: unknown }).registerHooks ===
      "function" &&
    !process.env.TTSC_NODE_BINARY;
  const assertEvaluated = (result: ReturnType<typeof observed>) => {
    const extractor = "lint-typescript-config-plugin-extractor";
    assert.ok(result.attempts.includes(extractor), extractor);
    assert.ok(result.starts.includes(extractor), extractor);
    if (hasInProcessRegisterHooks) {
      assert.ok(
        !result.attempts.includes("lint-config-node-runtime-probe"),
        "lint-config-node-runtime-probe",
      );
    } else {
      assert.ok(
        result.attempts.includes("lint-config-node-runtime-probe"),
        "lint-config-node-runtime-probe",
      );
      assert.ok(
        result.starts.includes("lint-config-node-runtime-probe"),
        "lint-config-node-runtime-probe",
      );
    }
    // The native host reads the descriptor's result, not the config again.
    assert.ok(!result.attempts.includes("lint-config-loader"));
    assert.ok(result.configOutcomes.includes("disk-hit"));
  };
  const assertReused = (result: ReturnType<typeof observed>) => {
    assert.ok(result.configOutcomes.includes("disk-hit"));
    assert.deepEqual(result.attempts, []);
    assert.deepEqual(result.starts, []);
    assert.equal(result.pluginCompiles, 0);
  };
  const rows = (output: string) =>
    TestLint.parseDiagnostics(output).map(({ file, line, rule, severity }) => [
      path.basename(file),
      line,
      rule,
      severity,
    ]);
  const warning = (line: number) => [
    "index.ts",
    line,
    "demo/no-marker-comment",
    "warn",
  ];
  const build = /building source plugin "@ttsc\/lint"/g;
  const assertStrictDiagnostics = (result: ReturnType<typeof observed>) => {
    assert.equal(result.status, 2, result.stderr);
    assert.deepEqual(
      rows(result.stderr),
      [warning(2), ["index.ts", 4, "no-var", "error"]],
      result.stderr,
    );
    assert.deepEqual(
      result.stderr.match(/XXX marker is not allowed\.|\[no-var\]|TS18047/g),
      ["XXX marker is not allowed.", "[no-var]", "TS18047"],
      result.stderr,
    );
    assert.equal(fs.readFileSync(source, "utf8"), input);
    assert.deepEqual(result.standaloneChecks, []);
  };
  const strictArgs = ["--cwd", root, "--noEmit", "--strict"];
  const check = observed(strictArgs);
  assertStrictDiagnostics(check);
  assert.equal(check.stderr.match(build)?.length, 1, check.stderr);
  assertEvaluated(check);
  assert.ok(check.attempts.includes("go build"));
  assert.ok(check.starts.includes("go build"));
  assert.equal(check.pluginCompiles, 1);

  const warm = observed(strictArgs);
  assertStrictDiagnostics(warm);
  assert.deepEqual(
    TestLint.parseDiagnostics(warm.stderr),
    TestLint.parseDiagnostics(check.stderr),
  );
  assert.doesNotMatch(warm.stderr, build);
  assertReused(warm);

  fs.writeFileSync(marker, 'export default "YYY";\n');
  const fix = observed(["fix", "--cwd", root]);
  assert.equal(fix.status, 0, fix.stderr);
  assert.doesNotMatch(fix.stderr, build);
  assertEvaluated(fix);
  assert.ok(!fix.attempts.includes("go build"));
  assert.ok(!fix.starts.includes("go build"));
  assert.equal(fix.pluginCompiles, 0);
  assert.deepEqual(rows(fix.stderr), [warning(3)], fix.stderr);
  assert.match(fix.stderr, /YYY marker is not allowed\./);
  const withSemicolons =
    comments + "let counter = 1;\nexport { counter };\n" + nullable + ";\n";
  assert.equal(fs.readFileSync(source, "utf8"), withSemicolons);

  const formatOptions = path.join(root, "format-options.ts");
  fs.writeFileSync(
    formatOptions,
    "export default { format: { semi: false } };\n",
  );
  fs.writeFileSync(
    config,
    `import demo from "lint-contributor-demo";
import options from "./format-options.ts";
export default { plugins: { demo }, ...options };
`,
  );
  const assertFormatted = (
    result: ReturnType<typeof observed>,
    expected: string,
  ) => {
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, build);
    assert.ok(!result.attempts.includes("go build"));
    assert.ok(!result.starts.includes("go build"));
    assert.equal(result.pluginCompiles, 0);
    assert.deepEqual(rows(result.stderr), [], result.stderr);
    assert.equal(fs.readFileSync(source, "utf8"), expected);
  };
  const formatArgs = ["format", "--cwd", root];
  const withoutSemicolons =
    comments + "let counter = 1\nexport { counter }\n" + nullable + "\n";
  const format = observed(formatArgs);
  assertFormatted(format, withoutSemicolons);
  assertEvaluated(format);

  const oldTime = new Date("2000-01-01T00:00:00.000Z");
  fs.utimesSync(source, oldTime, oldTime);
  const modified = fs.statSync(source, { bigint: true }).mtimeNs;
  const settled = observed(formatArgs);
  assertFormatted(settled, withoutSemicolons);
  assert.equal(fs.statSync(source, { bigint: true }).mtimeNs, modified);
  assertReused(settled);

  fs.writeFileSync(
    formatOptions,
    "export default { format: { semi: true } };\n",
  );
  const reformatted = observed(formatArgs);
  assertFormatted(reformatted, withSemicolons);
  assertEvaluated(reformatted);

  const emitted = observed(["--cwd", root, "--emit", "--outDir", "custom"]);
  assert.equal(emitted.status, 0, emitted.stderr);
  assert.doesNotMatch(emitted.stderr, build);
  assert.ok(!emitted.attempts.includes("go build"));
  assert.ok(!emitted.starts.includes("go build"));
  assert.equal(emitted.pluginCompiles, 0);
  assert.match(
    fs.readFileSync(path.join(root, "custom", "index.js"), "utf8"),
    /let counter = 1/,
  );
  assert.equal(fs.existsSync(path.join(root, "dist", "index.js")), false);

  const tsconfig = path.join(root, "tsconfig.json");
  const project = JSON.parse(fs.readFileSync(tsconfig, "utf8"));
  project.references = [{ path: "./reference" }];
  fs.writeFileSync(tsconfig, JSON.stringify(project));
  TestProject.writeFiles(root, {
    "reference/tsconfig.json":
      '{"compilerOptions":{"composite":true,"outDir":"dist"},"files":["value.ts"]}\n',
    "reference/value.ts": 'export const value = "reference-value";\n',
  });
  fs.appendFileSync(
    source,
    '\nimport { value } from "./reference/value.js";\nexport { value };\n',
  );
  const checkArgs = ["--cwd", root, "--noEmit"];
  const clean = observed(checkArgs);
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(clean.standaloneChecks, []);
  assert.doesNotMatch(clean.stderr, /TS6305/);
  fs.renameSync(config, path.join(root, "previous-lint-config.ts"));
  fs.writeFileSync(path.join(root, "lint.config.json"), "{");
  const recovered = observed(checkArgs);
  assert.equal(recovered.status, 2, recovered.stderr);
  assert.match(recovered.stderr, /lint\.config\.json/);
  assert.match(recovered.stderr, /TS6305/);
  assert.equal(
    recovered.standaloneChecks.length,
    1,
    JSON.stringify(recovered.standaloneChecks),
  );
}
