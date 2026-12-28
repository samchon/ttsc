import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { projectWorkspaceGoEnvironmentFile } from "../../../../../packages/ttsc/src/plugin/internal/source/projectWorkspaceGoEnvironmentFile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies where the evidence of a relative Go settings file stays.
 *
 * Go reads a relative `GOENV` from the generated workspace, which is removed
 * after the build. The evidence must name a path that remains, or be dropped
 * with the workspace.
 *
 * 1. Name the settings by a link out of the workspace, directly, through a linked
 *    folder, and by the home folder that Go falls back to.
 * 2. Name settings inside the workspace, the workspace itself, and settings nobody
 *    observed.
 * 3. Name the settings by a link that has no end.
 *
 * @evidence contracts/testing.md#behavioral-verification Projects real evidence records and compares the whole record.
 * @evidence contracts/testing.md#independent-expectations The laid links determine the place outside the workspace. The state is the one observed before the projection.
 * @evidence contracts/testing.md#distinguishing-cases Settings that remain stand against settings that leave with the workspace, against unobserved ones and against a link that cannot be resolved.
 * @evidence contracts/testing.md#execution-ownership Every entry is below one temporary folder. No Go tool runs.
 */
export function test_relative_go_settings_survive_the_workspace_that_named_them(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-goenv-"));
  const workspace = path.join(root, "workspace");
  const settings = path.join(root, "settings");
  const file = path.join(settings, "go", "env");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.join(workspace, "own"), { recursive: true });
  fs.writeFileSync(file, "GOFLAGS=-mod=mod\n");
  const link = (target: string, name: string): void =>
    fs.symlinkSync(
      target,
      path.join(workspace, name),
      process.platform === "win32" ? "junction" : "dir",
    );
  link(settings, "linked");
  link(path.join(workspace, "second"), "first");
  link(path.join(workspace, "first"), "second");

  const observe = (location: string): PluginBuildEnvironmentWitness.Record => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.add(witness, location);
    return witness;
  };
  /** The evidence of settings Go reads as `spelling` from the workspace. */
  const project = (
    spelling: string,
    env: NodeJS.ProcessEnv = { GOENV: spelling },
  ): [string, string][] => [
    ...projectWorkspaceGoEnvironmentFile(
      workspace,
      env,
      observe(GoToolResolution.workingPath(workspace, spelling)),
    ),
  ];

  // The end of a link is a folder here. Its state is evidence as a file's is.
  assert.deepEqual(project("linked"), [...observe(settings)]);
  const linked = ["linked", "go", "env"].join(path.sep);
  assert.deepEqual(project(linked), [...observe(file)]);
  // Without `GOENV`, Go looks below the home folder, or `APPDATA` on Windows.
  assert.deepEqual(project(linked, { APPDATA: "linked", HOME: "linked" }), [
    ...observe(file),
  ]);

  assert.deepEqual(project("own"), []);
  assert.deepEqual(project("absent"), []);
  assert.deepEqual(project("."), []);
  const other = observe(settings);
  assert.equal(
    projectWorkspaceGoEnvironmentFile(workspace, { GOENV: "linked" }, other),
    other,
  );

  assert.deepEqual(project("first"), [
    ...observe(path.join(workspace, "first")),
  ]);
}
