import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

/**
 * Verifies every selected file supplies its named callable to the runner and
 * runs, unless the population expects it to skip, and starts no process.
 *
 * A successful neighbor cannot conceal an empty, misnamed or noncallable case,
 * one that ends its process, one that skips where it must run, or one that
 * starts a program and hides the refusal.
 *
 * 1. Run a healthy file and an expected skip, with an unexpected one excluded.
 * 2. Run them alongside three invalid modules, a throwing import, a case that
 *    exits, an unexpected skip, an expected skip that runs, and cases that start
 *    processes in every way Node offers.
 * 3. Require a failed verdict that names each bad file and no other.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual TestExecutor runs authored fixture modules in its workers. A Node child isolates its ordinary process exit verdict and captures the real diagnostics and callback output.
 * @evidence contracts/testing.md#independent-expectations Literal filenames and authored callback messages identify discovery, execution, skips and failures independently of the runner's counters.
 * @evidence contracts/testing.md#distinguishing-cases A filtered healthy file, an empty module, a misnamed callable, a noncallable named export, an import exception and a successful early exit distinguish independent failure from correct neighbor execution. Skips differ by whether the population expects them, and an additional callable still runs in the healthy file. All seven functions of node:child_process are tried through both module systems with the error swallowed, and a listed helper differs from an unlisted one and from a listed case that runs a script.
 * @evidence contracts/testing.md#execution-ownership The ordinary test-ttsc runner discovers this test. The child isolates the JavaScript test harness's process state without starting a compiler, installing a fixture or launching a product host.
 */
export function test_test_executor_requires_each_named_case(): void {
  const root = TestProject.tmpdir("ttsc-unit-discovery-");
  const executor = new URL(
    "../../../../utils/src/TestExecutor.ts",
    import.meta.url,
  );
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  );
  const entry = `import { TestExecutor } from ${JSON.stringify(executor.href)};
await TestExecutor.main({ location: ${JSON.stringify(root)} }, {
  skips: {
    test_h_expected_skip: [process.platform],
    test_i_runs_anyway: [process.platform],
  },
  helpers: {
    test_l_helper: "its subject is a process",
    test_m_not_a_bare_helper: "its subject is a process",
  },
});`;
  const starting = (name: string, statement: string): string =>
    `import { execFileSync, spawnSync } from "node:child_process";
void [execFileSync, spawnSync];
export function ${name}() { ${statement}; }
`;
  const hiding = `import * as named from "node:child_process";
import { createRequire } from "node:module";
const required = createRequire(import.meta.url)("node:child_process");
export function test_j_hides_refusals() {
  for (const owner of [named, required])
    for (const start of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
      try {
        owner[start]("go");
        console.log("STARTED_A_PROCESS");
      } catch {}
}
`;
  TestProject.writeFiles(root, {
    "test_a_empty.ts": "export {};\n",
    "test_b_misnamed.ts":
      'export function test_other() { console.log("MISNAMED_CALLBACK"); }\n',
    "test_c_noncallable.ts": 'export const test_c_noncallable = "value";\n',
    "test_d_import_throws.ts": 'throw new Error("AUTHORED_IMPORT_FAILURE");\n',
    "test_e_healthy.ts":
      'export function test_e_healthy() { console.log("HEALTHY_CALLBACK"); }\n' +
      'export function test_extra() { console.log("SECOND_CALLBACK"); }\n',
    "test_f_exits.ts": "export function test_f_exits() { process.exit(0); }\n",
    "test_g_unexpected_skip.ts":
      "export const test_g_unexpected_skip = () => false;\n",
    "test_h_expected_skip.ts":
      "export const test_h_expected_skip = () => false;\n",
    "test_i_runs_anyway.ts": "export const test_i_runs_anyway = () => {};\n",
    "test_j_hides_refusals.ts": hiding,
    "test_k_unlisted_helper.ts": starting(
      "test_k_unlisted_helper",
      'spawnSync(process.execPath, ["-e", ""])',
    ),
    "test_l_helper.ts": starting(
      "test_l_helper",
      'console.log(String(execFileSync(process.execPath, ["-e", "console.log(6 * 7)"])))',
    ),
    "test_m_not_a_bare_helper.ts": starting(
      "test_m_not_a_bare_helper",
      'spawnSync(process.execPath, ["launcher.js"])',
    ),
  });
  const run = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        loader.href,
        "--input-type=module",
        "-e",
        entry,
        "--",
        "runner",
        ...args,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TTSC_UNIT_TRACE: "", TTSC_E2E_TRACE: "" },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const healthy = run("--include=healthy,skip,l_helper", "--exclude=unexpected");
  assert.equal(healthy.status, 0, healthy.output);
  assert.match(healthy.output, /HEALTHY_CALLBACK/);
  assert.match(healthy.output, /SECOND_CALLBACK/);
  assert.match(healthy.output, /test_h_expected_skip: SKIPPED/);
  assert.match(healthy.output, /^42$/m);
  assert.doesNotMatch(healthy.output, /test_g_unexpected_skip/);

  const invalid = run();
  assert.equal(invalid.status, 1, invalid.output);
  for (const name of ["test_a_empty", "test_b_misnamed", "test_c_noncallable"])
    assert.ok(
      invalid.output.includes(`Missing callable export ${name}`),
      invalid.output,
    );
  assert.doesNotMatch(invalid.output, /MISNAMED_CALLBACK/);
  assert.doesNotMatch(invalid.output, /STARTED_A_PROCESS/);
  assert.match(invalid.output, /The case started .*go, go, go/);
  assert.match(invalid.output, /AUTHORED_IMPORT_FAILURE/);
  assert.match(invalid.output, /HEALTHY_CALLBACK/);
  assert.match(invalid.output, /SECOND_CALLBACK/);
  assert.deepEqual(
    [
      ...invalid.output
        .slice(invalid.output.lastIndexOf("Failed\n"))
        .matchAll(/^ {2}- (\w+)/gm),
    ]
      .map((match) => match[1])
      .sort(),
    [
      "test_a_empty",
      "test_b_misnamed",
      "test_c_noncallable",
      "test_d_import_throws",
      "test_f_exits",
      "test_g_unexpected_skip",
      "test_i_runs_anyway",
      "test_j_hides_refusals",
      "test_k_unlisted_helper",
      "test_m_not_a_bare_helper",
    ],
    invalid.output,
  );
}
