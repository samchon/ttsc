import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CapabilityProject } from "../../internal/CapabilityProject";

/**
 * Verifies that the declared local replacement and the source it selected both
 * qualify an executable, even across a watch handoff.
 *
 * 1. Reuse an unchanged link, remove it and restore it on another module.
 * 2. Move the link during discovery and inspect the actual build inputs.
 * 3. Replace the original ordinary plugin directory with a link.
 *
 * @evidence contracts/testing.md#behavioral-verification The real resolver and loader report reuse, freshness, watch interests and selected physical sources.
 * @evidence contracts/testing.md#independent-expectations The two authored modules have distinct bytes. Neither module nor the manifest changes when the link moves.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged, missing, retargeted, raced and repaired declarations distinguish proof of selection from proof of contents.
 * @evidence contracts/testing.md#execution-ownership A private project answers both Go and descriptor commands in process. Native links exercise the host filesystem.
 */
export function test_capability_resolution_tracks_replacement_targets(): void {
  const project = new CapabilityProject({
    "plugin/go.mod":
      "module example.com/plugin\n\nrequire example.com/shared v0.0.0\n\nreplace example.com/shared => ../current\n",
    "a/go.mod": "module example.com/shared\n",
    "a/shared.go": "package shared\nconst Value = 1\n",
    "b/go.mod": "module example.com/shared\n",
    "b/shared.go": "package shared\nconst Value = 2\n",
  });
  const file = (name: string): string => path.join(project.root, name);
  const current = file("current");
  project.link("a", current);
  const first = project.resolve();
  assert.ok(first.binary);
  assert.equal(first.current(), true);
  assert.equal(project.resolve().loads, 0);
  fs.unlinkSync(current);
  assert.equal(first.current(), false, "retained the former replacement");
  project.link("b", current);
  assert.equal(first.current(), false);
  const changed = project.resolve();
  assert.ok(changed.binary);
  assert.notEqual(changed.binary, first.binary);
  assert.equal(changed.loads, 1);
  assert.equal(changed.current(), true);
  assert.equal(project.resolve().loads, 0);

  const handoffs: (readonly string[])[] = [];
  let moved = false;
  const raced = project.load((inputs) => {
    handoffs.push(inputs);
    if (!moved && inputs.includes(current)) {
      fs.unlinkSync(current);
      project.link("a", current);
      moved = true;
    }
  });
  assert.equal(moved, true);
  assert.ok(handoffs.at(-1)!.includes(current));
  assert.ok(Object.hasOwn(raced.pluginSources, file("a")));
  assert.equal(raced.observationsComplete, false);
  const repaired = project.resolve();
  assert.equal(repaired.binary, first.binary);
  assert.equal(repaired.current(), true);
  assert.equal(project.resolve().loads, 0);

  fs.renameSync(file("plugin"), file("moved"));
  project.link("moved", "plugin");
  assert.equal(repaired.current(), false);
  assert.equal(project.resolve().current(), true);
}
