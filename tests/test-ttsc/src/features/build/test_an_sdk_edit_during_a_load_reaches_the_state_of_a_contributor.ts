import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { AuthoredHostProject } from "../../internal/AuthoredHostProject";

/**
 * Verifies a load asks the disk for the SDK again after its caller decided,
 * because the caller's function can change files without a Go command
 * (samchon/ttsc#3242).
 *
 * 1. Load a check inside its host twice, so nothing is left to build.
 * 2. Edit the SDK while the load asks whether the check's own binary can be left
 *    out. Compare the reported state of the contributor and of the host.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole over real files, and the edit happens in the function the caller passes.
 * @evidence contracts/testing.md#independent-expectations The state of a contributor is taken after the decision and covers the toolchain. The host's was fixed with its key before the decision, and a later edit cannot rewrite it.
 * @evidence contracts/testing.md#distinguishing-cases Both loads have the same sources and differ in the edit alone. One state moves with it and one must not.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: Go and the descriptor runtime are answered by `AuthoredHostProject`.
 */
export function test_an_sdk_edit_during_a_load_reaches_the_state_of_a_contributor(): void {
  const project = new AuthoredHostProject();
  const edited = project.file("sdk/src/runtime/unit0.go");
  const names = ["check", "host"];
  fs.writeFileSync(edited, "package x\n");
  AuthoredGoTool.settle();

  // 1.
  project.load(names);
  const before = project.load(names);
  assert.deepEqual(before.builds, []);

  // 2.
  let asked = 0;
  const after = project.load(names, () => {
    ++asked;
    fs.appendFileSync(edited, "// edited\n");
    return true;
  });
  assert.ok(asked > 0, "the load never asked its caller");
  const rules = project.file("rules");
  assert.ok(before.states[rules]);
  assert.ok(after.states[rules]);
  assert.notEqual(after.states[rules], before.states[rules]);
  const host = project.file("host");
  assert.ok(before.states[host]);
  assert.equal(after.states[host], before.states[host]);
}
