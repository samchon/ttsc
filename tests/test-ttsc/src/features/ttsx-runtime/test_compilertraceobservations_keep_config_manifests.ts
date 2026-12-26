import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { recordReferenceTrace } from "../../internal/recordReferenceTrace";

/**
 * Verifies that package metadata cannot hide compiler option changes in a
 * config named package.json (#3358).
 *
 * 1. Reference the manifest directly and then inherit it from a config.
 * 2. Change a metadata-only description, then disable referenced emit.
 *
 * @evidence contracts/testing.md#behavioral-verification The trace recorder supplies projections to a fresh replay of the project after each edit.
 * @evidence contracts/testing.md#independent-expectations Changing noEmit can trigger TS6310 in the parent. The package decoder ignores description.
 * @evidence contracts/testing.md#distinguishing-cases The referenced and inherited configs must both retain compiler options. An ordinary manifest still benefits from projection.
 * @evidence contracts/testing.md#execution-ownership This unit owns temporary projects and authored file lists. No compiler starts.
 */
export function test_compilertraceobservations_keep_config_manifests(): void {
  const library = (noEmit: boolean) =>
    JSON.stringify({
      name: "lib",
      compilerOptions: { composite: true, noEmit },
      files: ["entry.ts"],
    });
  for (const config of ["package.json", "tsconfig.json"]) {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "main.ts": "export {};",
        "tsconfig.json": JSON.stringify({
          files: ["main.ts"],
          references: [{ path: "./lib/" + config }],
        }),
        "package.json": '{"name":"app"}',
        "lib/tsconfig.json": '{"extends":"./package.json"}',
        "lib/package.json": library(false),
        "lib/entry.ts": "export {};",
      }),
    );
    const replay = recordReferenceTrace(root);
    fs.writeFileSync(
      path.join(root, "package.json"),
      '{"name":"app","description":"updated"}',
    );
    assert.equal(replay(), undefined);
    const manifest = path.join(root, "lib/package.json");
    fs.writeFileSync(manifest, library(true));
    assert.equal(
      replay(),
      manifest,
      "a config used the package metadata projection",
    );
  }
}
