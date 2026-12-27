import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { workspaceReferenceDependencies } from "../../../../../packages/ttsc/src/launcher/internal/runtime/workspaceReferenceDependencies";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one unusable prebuild hint cannot consume its siblings (#3472).
 *
 * 1. Point two sibling references at one package and one link back to the app.
 * 2. Include an invalid path alongside them, then remove it.
 * 3. Require exactly the two sibling spellings on each pass.
 * 4. Reach a previously cyclic spelling from an independent branch.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader traverses real directory links and package manifests.
 * @evidence contracts/testing.md#independent-expectations Both sibling paths expose TypeScript. Only the third link returns to an active ancestor.
 * @evidence contracts/testing.md#distinguishing-cases The two passes separate a failed filesystem probe from a cycle. A global physical set loses the second sibling.
 * @evidence contracts/testing.md#execution-ownership The test owns a temporary directory and invokes no worker or compiler.
 */
export function test_workspace_references_stop_at_linked_ancestors(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-links-"));
  const app = path.join(root, "app");
  const shared = path.join(root, "shared");
  for (const folder of [app, shared]) {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "package.json"), '{"main":"src.ts"}');
  }
  fs.writeFileSync(path.join(shared, "tsconfig.json"), "{}");
  const config = path.join(app, "tsconfig.json");
  const siblings = ["first", "second"];
  for (const name of siblings)
    fs.symlinkSync(shared, path.join(app, name), "junction");
  fs.symlinkSync(app, path.join(app, "again"), "junction");
  const reason = "a cyclic or invalid reference disturbed its siblings";
  const expected = [
    path.join(app, "first", "tsconfig.json"),
    path.join(app, "second", "tsconfig.json"),
  ];
  for (const extra of [["bad\0path"], []]) {
    const references = [...extra, "again", ...siblings].map((path) => ({
      path,
    }));
    fs.writeFileSync(config, JSON.stringify({ references }));
    let seeds: string[] = [];
    assert.doesNotThrow(() => {
      seeds = workspaceReferenceDependencies(config, []);
    }, reason);
    assert.deepEqual(seeds, expected, reason);
  }

  // The stack reads second first. Its reference to alias points back to
  // itself, while the same spelling from other is a valid dependency.
  const other = path.join(app, "other");
  fs.mkdirSync(other);
  fs.symlinkSync(shared, path.join(app, "alias"), "junction");
  const edge = '{"references":[{"path":"../alias"}]}';
  fs.writeFileSync(path.join(shared, "tsconfig.json"), edge);
  fs.writeFileSync(path.join(other, "tsconfig.json"), edge);
  fs.writeFileSync(path.join(other, "package.json"), '{"main":"src.ts"}');
  fs.writeFileSync(
    config,
    '{"references":[{"path":"other"},{"path":"second"}]}',
  );
  assert.deepEqual(workspaceReferenceDependencies(config, []), [
    path.join(other, "tsconfig.json"),
    path.join(app, "second", "tsconfig.json"),
    path.join(app, "alias", "tsconfig.json"),
  ]);
}
