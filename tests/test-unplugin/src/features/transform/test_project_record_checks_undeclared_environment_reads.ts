import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectRecordArgumentsMatch } from "../../../../../packages/unplugin/src/core/bridge/projectRecordArgumentsMatch";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { captureTransformGeneration } from "../../../../../packages/unplugin/src/core/transform/generation/captureTransformGeneration";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies that host restoration respects plugins with undeclared reads.
 *
 * 1. Compile with the current environment and with an extra user variable.
 * 2. Persist the resulting arguments and read them under the current environment.
 * 3. Check both fresh and adopted compiles, with and without declared reads.
 *
 * @evidence contracts/testing.md#behavioral-verification A supplied compile goes through generation capture, publication, adoption and record serialization before the host checks its arguments.
 * @evidence contracts/testing.md#independent-expectations Only a plugin with undeclared reads can depend on the added variable. The worker number never matters.
 * @evidence contracts/testing.md#distinguishing-cases A removed variable contrasts with an unchanged environment, a changed worker and an answer with complete declarations.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its project and store. No compiler, host or watch starts.
 */
export async function test_project_record_checks_undeclared_environment_reads(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const store = TestProject.tmpdir("ttsc-unplugin-undeclared-");
  const record = path.join(project.root, "record.json");
  const tsconfig = path.join(project.root, "tsconfig.json");
  const secret = "private-plugin-value";
  const file = project.file("a.ts");
  try {
    for (const undeclared of [false, true]) {
      project.write("a.ts", `export const a = ${undeclared};\n`);
      project.answer = async () => ({
        ...project.compiled(),
        ...(undeclared ? { environmentReadsUndeclared: true as const } : {}),
      });
      for (const [changes, matches] of [
        [{}, true],
        [{ JEST_WORKER_ID: "another" }, true],
        [{ USER_PLUGIN_PRIVATE: secret }, !undeclared],
      ] as const) {
        let compiles = 0;
        for (let attempt = 0; attempt < 2; ++attempt) {
          const cached = await captureTransformGeneration({
            aliasPaths: {},
            compilerEnvironment: resolveCompilerEnvironment(undefined, {
              ...process.env,
              ...changes,
            }),
            compilerOptions: {},
            currentFile: file,
            currentSource: fs.readFileSync(file, "utf8"),
            filesystem: {
              ...DEFAULT_FILESYSTEM_OPERATIONS,
              compile: () => {
                ++compiles;
                return project.answer();
              },
              watch: () => assert.fail("nothing is watched"),
            },
            projectRoot: project.root,
            retainNotifications: false,
            retainProjectMembership: false,
            session: store,
            trackProjectMembership: false,
            tsconfig,
          });
          assert.ok(cached.compilerArguments);
          writeProjectRecordFile(record, {
            compilerArguments: cached.compilerArguments,
            inputs: {},
            membership: null,
            root: project.root,
            signal: 0,
            tsconfig,
          });
          assert.equal(fs.readFileSync(record, "utf8").includes(secret), false);
          const restored = readProjectRecordFile(record);
          assert.ok(restored);
          assert.equal(projectRecordArgumentsMatch(restored), matches);
          assert.equal(
            projectRecordArgumentsMatch(
              restored,
              cached.compilerArguments.identity,
            ),
            matches,
          );
        }
        assert.ok(compiles <= 1, "a second capture adopts the publication");
      }
    }
  } finally {
    project.release();
  }
}
