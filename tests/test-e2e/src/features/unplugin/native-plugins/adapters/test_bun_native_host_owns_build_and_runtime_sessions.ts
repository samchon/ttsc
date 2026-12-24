import {
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";

const { execFile } = E2eProcessTrace;

/**
 * Verifies a real Bun process compiles an edit between its builds and gives the
 * runtime preload a session of its own.
 *
 * Bun's IPC, process lifetime, and loader ordering cannot be faithfully
 * stubbed, and a Windows broker child that kept Bun alive would only show up in
 * a real process. The builds of one process share a generation while its inputs
 * stand (samchon/ttsc#2568), so the second one must notice the edit, and the
 * runtime preload must start a generation of its own.
 *
 * 1. Configure a plugin that logs each compile, and write a script that edits
 *    `main.ts` between two `Bun.build` passes.
 * 2. Run it under Bun and assert each pass delivers its own text by one compile.
 * 3. Run a module under the `bun-register` preload and assert it is transformed by
 *    one more compile.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real Bun.build passes produce PLUGIN and then EDITED by two compiles in total; a separate preload process prints EDITED and raises the count to three.
 * @evidence contracts/testing.md#independent-expectations Literal transformed output and fixture byte count establish the compile of the edit and the distinct runtime session.
 * @evidence contracts/testing.md#distinguishing-cases An edited input between two builds of one process versus a fresh preload runtime process with unchanged input. Whether an unchanged second build compiles depends on what the Bun runtime can observe, so the case leaves it to the unit test_bun_sessions_compile_once_and_end_with_their_build.
 * @evidence contracts/testing.md#execution-ownership The unplugin.bun-sessions receipt awaits this function. The Bun --preload process owns public bun-register forwarding and transformed execution. The source test_bun_register_preloads_the_runtime_transform_plugin owns portable registration policy.
 * @evidence contracts/e2e.md#necessary-boundary Actual Bun processes test IPC shutdown and preload ordering that captured setup cannot prove.
 * @evidence contracts/e2e.md#shared-execution One Bun process runs both original builds; second preload process remains required for independent runtime ownership. The shared experiment supplies the unchanged default native fixture project under its owner. Its source producer/cache are shared with other native fixture profiles, but separate cold options/root preserve this actual Bun process contrast.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Default standalone prepares its own project. Borrowed root has original default source/options before this profile adds its original count plugin and build/runtime scripts. Both execFile operations are awaited with original120s timeout; only successful return permits the parent to restore exact baseline config before its captured registration profiles. This does not independently certify arbitrary descendants, loaded images or abrupt cancellation.
 * @evidence contracts/e2e.md#preserved-coverage Two real Bun.build passes still deliver transformed text and total two compiles, now with an edit between them; a separate preload process still prints the transformed text and raises the count to three, preserving actual public-entry-to-Bun forwarding. The five portable function/error/single-plugin/name/setup assertions formerly in the fake-global registration E2E execute at tests/test-unplugin/src/features/adapters/test_bun_register_preloads_the_runtime_transform_plugin.ts without modifying a foreign global.
 */
export async function test_bun_native_host_owns_build_and_runtime_sessions(
  preparedRoot?: string,
): Promise<void> {
  const root = fs.realpathSync.native(
    preparedRoot ?? TestUnpluginProject.createProject(),
  );
  const log = path.join(root, "dist", "compiles.bin");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const configuration = JSON.parse(
    fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"),
  );
  configuration.compilerOptions.plugins.push({
    transform: "./plugin.cjs",
    name: "runs",
    operation: "count-runs",
    runLog: log,
  });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify(configuration),
  );
  const library = path.dirname(TestUnpluginRuntime.libPath("bun", "mjs"));
  TestProject.writeFiles(root, {
    "build.mjs": [
      'import assert from "node:assert/strict";',
      `import ttsc from ${JSON.stringify(pathToFileURL(path.join(library, "bun.mjs")).href)};`,
      'import fs from "node:fs";',
      "const plugin = ttsc();",
      'for (const value of ["plugin", "edited"]) {',
      '  const source = fs.readFileSync("./src/main.ts", "utf8");',
      '  fs.writeFileSync("./src/main.ts", source.replace(\'"plugin"\', JSON.stringify(value)));',
      '  const result = await Bun.build({ entrypoints: ["./src/main.ts"], plugins: [plugin], target: "bun" });',
      '  assert.equal(result.success, true, result.logs.join("\\n"));',
      "  assert.ok((await result.outputs[0].text()).includes(JSON.stringify(value.toUpperCase())));",
      "}",
    ].join("\n"),
    "runtime.mjs": 'import "./src/main.ts";',
  });
  const run = promisify(execFile);
  const binary = process.env.TTSC_BUN_BINARY ?? "bun";
  const options = {
    cwd: root,
    env: process.env,
    timeout: 120_000,
    windowsHide: true,
  };
  await run(binary, ["build.mjs"], options);
  assert.equal(
    fs.statSync(log).size,
    2,
    "an edit between two Bun builds compiles once more",
  );
  const result = await run(
    binary,
    ["--preload", path.join(library, "bun-register.mjs"), "runtime.mjs"],
    options,
  );
  assert.equal(result.stdout.trim(), "EDITED");
  assert.equal(
    fs.statSync(log).size,
    3,
    "runtime preload owns a new immutable load session",
  );
}
