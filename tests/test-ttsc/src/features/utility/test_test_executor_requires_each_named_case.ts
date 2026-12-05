import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

/**
 * Verifies every selected file supplies its named callable to the runner.
 *
 * A successful neighbor cannot conceal an empty, misnamed or noncallable case.
 *
 * 1. Run a healthy file containing its named callable and an additional case.
 * 2. Run that file alongside three invalid modules and a throwing import.
 * 3. Require a failed verdict and an individual diagnostic for each bad file.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual TestExecutor imports authored fixture modules. A Node child isolates its ordinary process exit verdict and captures the real diagnostics and callback output.
 * @evidence contracts/testing.md#independent-expectations Literal filenames and authored callback messages identify discovery, execution and a failed import independently of the runner's counters.
 * @evidence contracts/testing.md#distinguishing-cases A filtered healthy file, an empty module, a misnamed callable, a noncallable named export and an import exception distinguish independent failure from correct neighbor execution. An additional callable still runs in the healthy file.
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
  TestProject.writeFiles(root, {
    "entry.mjs": `import { TestExecutor } from ${JSON.stringify(executor.href)};
await TestExecutor.main({ location: ${JSON.stringify(root)} });
`,
    "test_a_empty.ts": "export {};\n",
    "test_b_misnamed.ts":
      'export function test_other() { console.log("MISNAMED_CALLBACK"); }\n',
    "test_c_noncallable.ts": 'export const test_c_noncallable = "value";\n',
    "test_d_import_throws.ts": 'throw new Error("AUTHORED_IMPORT_FAILURE");\n',
    "test_e_healthy.ts":
      'export function test_e_healthy() { console.log("HEALTHY_CALLBACK"); }\n' +
      'export function test_extra() { console.log("SECOND_CALLBACK"); }\n',
  });
  const run = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      ["--import", loader.href, path.join(root, "entry.mjs"), ...args],
      {
        encoding: "utf8",
        env: { ...process.env, TTSC_UNIT_TRACE: "", TTSC_E2E_TRACE: "" },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const healthy = run("--include=healthy");
  assert.equal(healthy.status, 0, healthy.output);
  assert.match(healthy.output, /HEALTHY_CALLBACK/);
  assert.match(healthy.output, /SECOND_CALLBACK/);

  const invalid = run();
  assert.equal(invalid.status, 1, invalid.output);
  for (const name of ["test_a_empty", "test_b_misnamed", "test_c_noncallable"])
    assert.ok(
      invalid.output.includes(`Missing callable export ${name}`),
      invalid.output,
    );
  assert.doesNotMatch(invalid.output, /MISNAMED_CALLBACK/);
  assert.match(invalid.output, /AUTHORED_IMPORT_FAILURE/);
  assert.match(invalid.output, /HEALTHY_CALLBACK/);
  assert.match(invalid.output, /SECOND_CALLBACK/);
}
