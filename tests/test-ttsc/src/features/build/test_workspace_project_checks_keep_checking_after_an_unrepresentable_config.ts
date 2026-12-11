import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createWorkspaceProjectChecks } from "../../../../../packages/ttsc/src/launcher/internal/createWorkspaceProjectChecks";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a refused config affects only its own workspace check.
 *
 * 1. Create a workspace alias to a directory with a non-UTF-8 native name.
 * 2. Queue the alias twice before an ordinary config.
 * 3. Require one refusal and a check of the ordinary config in both lanes.
 * 4. Use the alias as a cycle boundary and then as the selected config.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the real sync and async queue with a native directory link and observes which config reaches the check callback.
 * @evidence contracts/testing.md#independent-expectations A POSIX byte path ending in 0xff cannot fit the UTF-8 config protocol. The later ordinary config has no such restriction.
 * @evidence contracts/testing.md#distinguishing-cases A refused delegated alias reports one error. The same alias as the default config preserves cycle suppression. Selecting it as the consumer aborts the queue before any delegated check.
 * @evidence contracts/testing.md#execution-ownership The named test creates actual paths on POSIX and removes the link before removing its byte-path fixture. No compiler or child process starts. Windows and volumes returning EILSEQ have no equivalent POSIX byte-path fixture.
 */
export async function test_workspace_project_checks_keep_checking_after_an_unrepresentable_config(): Promise<void> {
  if (process.platform === "win32") return;
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-opaque-config-"),
  );
  const opaque = Buffer.concat([
    Buffer.from(path.join(root, "opaque-")),
    Buffer.from([0xff]),
  ]);
  const opaqueConfig = Buffer.concat([opaque, Buffer.from("/tsconfig.json")]);
  const alias = path.join(root, "alias");
  const refused = path.join(alias, "tsconfig.json");
  const consumer = path.join(root, "tsconfig.json");
  const ordinary = path.join(root, "ordinary.json");
  try {
    fs.mkdirSync(opaque);
  } catch (error) {
    // A volume that stores only UTF-8 names, as APFS does, cannot hold it.
    if ((error as NodeJS.ErrnoException).code === "EILSEQ") return;
    throw error;
  }
  try {
    fs.writeFileSync(opaqueConfig, "{}");
    fs.symlinkSync(opaque, alias);
    fs.writeFileSync(consumer, "{}");
    fs.writeFileSync(ordinary, "{}");
    for (const startCycle of [
      () => createWorkspaceProjectChecks({}, check),
      () => createWorkspaceProjectChecks.async(async (config) => check(config)),
    ]) {
      const result = await startCycle()(consumer, [refused, refused, ordinary]);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, `ttsc: ${ordinary}\nordinary ok\n`);
      assert.equal(result.stderr.split(`ttsc: ${refused}: `).length, 2);
      assert.equal(result.diagnostics.length, 0);

      const owner = await startCycle()(consumer, [refused, ordinary], refused);
      assert.equal(owner.status, 0);
      assert.equal(owner.stdout, result.stdout);
      assert.equal(owner.stderr, "");

      await assert.rejects(
        async () => startCycle()(refused, [ordinary]),
        /selected config has no UTF-8 physical path/,
      );
    }
  } finally {
    if (fs.existsSync(alias)) fs.unlinkSync(alias);
    if (fs.existsSync(opaqueConfig)) fs.unlinkSync(opaqueConfig);
    fs.rmdirSync(opaque);
  }

  function check(config: string) {
    assert.equal(config, ordinary);
    return { diagnostics: [], status: 0, stderr: "", stdout: "ordinary ok\n" };
  }
}
