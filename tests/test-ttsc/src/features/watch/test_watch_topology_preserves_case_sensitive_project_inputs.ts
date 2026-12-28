import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { prepareCaseSensitiveFixture } from "../../../../utils/src/prepareCaseSensitiveFixture";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies authored case-sensitive project declarations with actual identities.
 *
 * Native capability preparation preserves case-only twins when representable. A
 * refused collision proves identity and bytes remain unchanged; distinct-name
 * recovery still exercises the complete input and output role sequence.
 *
 * 1. Establish the required native case-distinct physical paths.
 * 2. Preserve exact and glob input roles and assert their live observer roots.
 * 3. Deliver authored byte changes through the actual source directory adapter.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual source topology retains the original exact/glob registration and project callback assertions using supplied notifications.
 * @evidence contracts/testing.md#independent-expectations Authored case-distinct paths, independently checked filesystem identities and literal compiler membership establish the exact and glob input expectations independently.
 * @evidence contracts/testing.md#distinguishing-cases Case-distinct roots and nested glob roots must not collapse. Both exact inputs and both glob members report, then removing only the lower glob makes its next edit quiet. Native preparation independently probes case-only entries. An observed EEXIST must preserve identity and bytes; distinct-name recovery still exercises both exact/glob roles and removal. Unavailable case-only coverage is reported, not certified.
 * @evidence contracts/testing.md#execution-ownership This source unit owns manually supplied project declarations and actual path/content decisions through recorded observers. No compiler process or native observer runs; the original platform capability operation remains actual.
 */
export const test_watch_topology_preserves_case_sensitive_project_inputs =
  async (): Promise<void> => {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-case-project-"),
    );
    const source = path.join(root, "src", "main.ts");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export const value = 1;\n", "utf8");
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          outDir: "dist",
          rootDir: "src",
        },
        files: ["src/main.ts"],
      }),
      "utf8",
    );

    const externalParent = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-project-input-case-external-"),
    );
    const { directory: external, caseDistinct } =
      prepareCaseSensitiveFixture(externalParent);
    const upperRoot = path.join(external, "Project");
    const lowerRoot = path.join(
      external,
      caseDistinct ? "project" : "declared-project",
    );
    fs.mkdirSync(upperRoot);
    fs.mkdirSync(lowerRoot);
    assert.notEqual(realpath(upperRoot), realpath(lowerRoot));
    const upperApi = path.join(upperRoot, "Api");
    const lowerApi = path.join(
      upperRoot,
      caseDistinct ? "api" : "declared-api",
    );
    fs.mkdirSync(upperApi);
    fs.mkdirSync(lowerApi);
    assert.notEqual(realpath(upperApi), realpath(lowerApi));

    const upperExact = path.join(upperRoot, "nested", "evidence.md");
    const lowerExact = path.join(lowerRoot, "nested", "evidence.md");
    const upperGlob = path.join(upperApi, "**", "*.json");
    const lowerGlob = path.join(lowerApi, "**", "*.json");
    const watch = new AuthoredTopology(root, () => [source], {
      files: [source],
    });
    try {
      watch.topology.refresh(false);
      watch.declare([upperExact, lowerExact], [upperGlob, lowerGlob]);
      assert.deepEqual(
        watch.inputRoots,
        [realpath(upperRoot), realpath(lowerRoot)].sort(),
      );

      await watch.editInput(upperExact, "upper\n");
      await watch.editInput(lowerExact, "lower\n");
      const upperJson = path.join(upperApi, "openapi.json");
      const lowerJson = path.join(lowerApi, "openapi.json");
      await watch.editInput(upperJson, "{}\n");
      await watch.editInput(lowerJson, "{}\n");

      watch.declare([upperExact, lowerExact], [upperGlob]);
      assert.deepEqual(
        await watch.edit(lowerJson, '{"removed":true}\n', true),
        [],
      );
      assert.equal(watch.topologyChanges, 0, "an input altered the members");
    } finally {
      watch.close();
    }
  };

function realpath(location: string): string {
  return fs.realpathSync.native?.(location) ?? fs.realpathSync(location);
}
