import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { TtscService } from "../../../../../../packages/ttsc/lib/index.js";

/**
 * Verifies `TtscService.updateFiles` applies a batch of edits as one update:
 * the whole batch is checked together and a rejected batch changes nothing.
 *
 * An editor or a bundler that saves several files at once must not see the
 * Program of any one of them alone, which can be invalid where the batch is
 * valid, and must keep the previous output when the batch is rejected.
 *
 * 1. Change the type of an export and of its only use in one batch, which is
 *    valid only together, and require the new output of both files.
 * 2. Send a batch whose second edit is invalid, and require `false` and the
 *    output of step 1 for both files.
 *
 * @evidence contracts/testing.md#behavioral-verification The built public service runs the real utility host with the paths plugin and answers transformFile after each batch.
 * @evidence contracts/testing.md#independent-expectations The authored constants fix the expected output, and the authored type error fixes the rejection.
 * @evidence contracts/testing.md#distinguishing-cases A batch valid only as a whole is accepted, and a batch with one invalid edit is rejected with neither edit applied.
 * @evidence contracts/testing.md#execution-ownership The case owns a TestProject fixture and disposes the service.
 * @evidence contracts/e2e.md#necessary-boundary The batch crosses the public service, the resident serve protocol and the host's rollback; the Go serve tests cover the host alone.
 * @evidence contracts/e2e.md#shared-execution One service process answers every request, and the Go and plugin caches are shared.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The fixture is fresh, and only the buffered texts change; disk stays as authored.
 * @evidence contracts/e2e.md#preserved-coverage The single-file updateFile path stays covered by the service corpus.
 */
export async function test_ttscservice_update_files_applies_a_batch_whole(): Promise<void> {
  const require = createRequire(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "source.ts": "export const value: number = 1;\n",
      "use.ts":
        'import { value } from "./source";\nexport const used: number = value;\n',
      "tsconfig.json": JSON.stringify({
        compilerOptions: { module: "esnext", strict: true, types: [] },
        files: ["source.ts", "use.ts"],
      }),
    }),
  );
  const service = new TtscService({
    cwd: root,
    binary: TestProject.resolveTsgoBinary(),
    cacheDir: TestProject.sharedPluginCache(),
    env: { GOCACHE: TestProject.sharedGoBuildCache() },
    plugins: [{ transform: require.resolve("@ttsc/paths") }],
  });
  try {
    assert.match(
      (await service.transformFile("source.ts"))!,
      /value: number = 1/,
    );
    assert.equal(
      await service.updateFiles([
        {
          fileName: "source.ts",
          content: 'export const value: string = "batched";\n',
        },
        {
          fileName: "use.ts",
          content:
            'import { value } from "./source";\nexport const used: string = value;\n',
        },
      ]),
      true,
    );
    const source = await service.transformFile("source.ts");
    const use = await service.transformFile("use.ts");
    assert.match(source!, /value: string = "batched"/);
    assert.match(use!, /used: string = value/);

    assert.equal(
      await service.updateFiles([
        {
          fileName: "source.ts",
          content: 'export const value: string = "rejected";\n',
        },
        {
          fileName: "use.ts",
          content:
            'import { value } from "./source";\nexport const used: number = value;\n',
        },
      ]),
      false,
    );
    assert.equal(await service.transformFile("source.ts"), source);
    assert.equal(await service.transformFile("use.ts"), use);
  } finally {
    service.dispose();
  }
}
