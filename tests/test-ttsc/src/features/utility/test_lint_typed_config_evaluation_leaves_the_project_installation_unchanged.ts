import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies evaluating a typed lint config leaves the project's installation
 * untouched when the evaluator's scratch lives in system temp. The evaluator
 * links the project's `node_modules` into its scratch, so runtime storage
 * placed below that link landed in the user's installation, and the moved
 * directory refused the first build's descriptor proof.
 *
 * 1. Build a project with a typed `lint.config.ts` and an installation, and a
 *    sibling directory on the same volume to serve as system temp.
 * 2. Evaluate the `@ttsc/lint` descriptor in a child whose TEMP, TMP and TMPDIR
 *    name that sibling.
 * 3. Assert the descriptor proved the config's bytes, and the installation kept
 *    its entries and its metadata.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained descriptor factory evaluates the typed config through its real ttsx evaluator in a child process whose temp environment is its input; the installation's listing and native metadata are observed before and after.
 * @evidence contracts/testing.md#independent-expectations The authored config bytes define the SHA-256 digest the descriptor must report, and the installation created empty by the test must stay empty with unchanged mtime and ctime.
 * @evidence contracts/testing.md#distinguishing-cases Only a system temp on the project's volume places the evaluator scratch outside the identity store, the placement in which its linked installation received runtime storage.
 * @evidence contracts/testing.md#execution-ownership This utility case starts one Node child running the descriptor factory over a TestProject-owned directory, builds no native plugin, and removes the directory in finally.
 */
export function test_lint_typed_config_evaluation_leaves_the_project_installation_unchanged(): void {
  const base = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-lint-installation-"),
  );
  try {
    const project = path.join(base, "project");
    const installation = path.join(project, "node_modules");
    const temp = path.join(base, "temp");
    const config = 'export default { rules: { "no-var": "error" } };\n';
    fs.mkdirSync(installation, { recursive: true });
    fs.mkdirSync(temp);
    fs.writeFileSync(path.join(project, "lint.config.ts"), config);

    const entry = TestProject.REQUIRE_FROM_TEST.resolve(
      path.join(TestProject.WORKSPACE_ROOT, "packages", "lint"),
    );
    const before = fs.statSync(installation, { bigint: true });
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        [
          "const [entry, project] = process.argv.slice(1);",
          'const path = require("node:path");',
          "const descriptor = require(entry).default({",
          "  binary: process.env.TTSC_BINARY,",
          "  cwd: project,",
          "  dirname: path.dirname(entry),",
          "  filename: entry,",
          '  plugin: { transform: "@ttsc/lint", configFile: path.join(project, "lint.config.ts") },',
          "  pluginConfigDir: project,",
          "  projectRoot: project,",
          '  tsconfig: path.join(project, "tsconfig.json"),',
          "});",
          "process.stdout.write(JSON.stringify(Object.values(descriptor.hostInputHashes ?? {})));",
        ].join("\n"),
        entry,
        project,
      ],
      {
        cwd: project,
        encoding: "utf8",
        env: {
          ...process.env,
          TEMP: temp,
          TMP: temp,
          TMPDIR: temp,
          TTSC_BINARY: TestProject.NATIVE_BINARY,
          TTSC_TSGO_BINARY: TestProject.TSGO_BINARY,
          TTSC_TTSX_BINARY: TestProject.TTSX_BIN,
          TTSC_PLUGIN_RECORD_ROOT: "",
          TTSC_LINT_DISABLE_CONFIG_CACHE: "1",
        },
        windowsHide: true,
      },
    );
    assert.equal(child.status, 0, child.stderr);
    const digests = JSON.parse(child.stdout) as string[];
    assert.ok(
      digests.includes(createHash("sha256").update(config).digest("hex")),
      "the descriptor proves the evaluated config's bytes",
    );

    assert.deepEqual(fs.readdirSync(installation), []);
    const after = fs.statSync(installation, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}
