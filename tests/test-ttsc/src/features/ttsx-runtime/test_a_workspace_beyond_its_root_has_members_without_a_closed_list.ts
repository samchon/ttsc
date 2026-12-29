import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeProjectOwnership } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectOwnership";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a workspace that lists packages beyond its root still knows them.
 *
 * No bounded set of folders can prove which packages such a list names, so the
 * build may not be reused by that proof. The packages themselves stay known.
 *
 * 1. List a package beside the workspace, and one through a link beside it.
 * 2. Ask for the candidates: there is no closed list, also when asked again.
 * 3. Ask for the config of a source in each package and in one that is not listed.
 * 4. Read which link the observer was told, and compare with a build without it.
 *
 * @evidence contracts/testing.md#behavioral-verification The ownership of one build answers over real packages and a real link.
 * @evidence contracts/testing.md#independent-expectations The list names two packages, so only they have a config of their own for the build. A link can lead elsewhere later, so its target has to be a witness.
 * @evidence contracts/testing.md#distinguishing-cases A package beside the root, a linked one and an unlisted neighbor stand in one folder. A missing list and an empty list would be told apart by the null.
 * @evidence contracts/testing.md#execution-ownership This unit owns the workspace in its temporary folder. The workspace plan owns what a build without a closed list may do.
 */
export function test_a_workspace_beyond_its_root_has_members_without_a_closed_list(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-beyond-"),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  TestProject.writeFiles(root, {
    "workspace/pnpm-workspace.yaml": 'packages: ["../beside", "../linked"]\n',
    "workspace/package.json": '{"name":"root"}',
    "workspace/tsconfig.json": "{}",
    ...Object.fromEntries(
      ["beside", "stored/linked", "unlisted"].flatMap((name) => [
        [`${name}/package.json`, JSON.stringify({ name })],
        [`${name}/tsconfig.json`, "{}"],
        [`${name}/src/index.ts`, "export {};"],
      ]),
    ),
  });
  fs.symlinkSync(at("stored", "linked"), at("linked"), "junction");

  const links: [string, string | undefined][] = [];
  const build = (observed: boolean) => {
    const scope = RuntimeProjectOwnership.workspaceBuild(
      at("workspace", "tsconfig.json"),
      observed
        ? (paths, kind) => {
            if (paths.includes(at("linked"))) links.push([paths[0]!, kind]);
          }
        : undefined,
    );
    assert.ok(scope);
    return scope;
  };
  for (const observed of [true, false]) {
    const scope = build(observed);
    assert.equal(scope.candidates(), null);
    assert.equal(scope.candidates(), null);
    assert.deepEqual(
      [at("beside"), at("stored", "linked"), at("unlisted")].map((directory) =>
        scope.owner(path.join(directory, "src", "index.ts")),
      ),
      [
        at("beside", "tsconfig.json"),
        at("stored", "linked", "tsconfig.json"),
        null,
      ],
    );
  }
  assert.deepEqual(links, [
    [at("linked"), `realpath:${at("stored", "linked")}`],
  ]);
}
