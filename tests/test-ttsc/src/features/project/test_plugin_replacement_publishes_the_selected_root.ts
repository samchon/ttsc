import assert from "node:assert/strict";
import path from "node:path";

import { CapabilityProject } from "../../internal/CapabilityProject";

/**
 * Verifies that a replacement link selects a physical build root (#3457).
 *
 * 1. Load a module with a replacement through a directory link.
 * 2. Check both paths at registration and the physical roots after the build.
 * 3. Keep both paths registered for a continuing watch on a cache hit.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader publishes inputs and reports the sources its build keyed.
 * @evidence contracts/testing.md#independent-expectations The fixture owns one link and the two directories supplying the build.
 * @evidence contracts/testing.md#distinguishing-cases A completed load reports physical roots. A continuing watch must still observe the selecting link.
 * @evidence contracts/testing.md#execution-ownership A private project answers descriptor and Go commands in process.
 */
export function test_plugin_replacement_publishes_the_selected_root(): void {
  const project = new CapabilityProject({
    "plugin/go.mod":
      "module example.com/plugin\n\nrequire example.com/shared v0.0.0\n\nreplace example.com/shared => ../current\n",
    "shared/go.mod": "module example.com/shared\n",
    "shared/shared.go": "package shared\n",
  });
  const link = path.join(project.root, "current");
  const target = path.join(project.root, "shared");
  const source = path.join(project.root, "plugin");
  project.link("shared", link);
  const roots = [source, target].sort();
  for (const watching of [false, true]) {
    const reports: (readonly string[])[] = [];
    const loaded = project.load((inputs) => reports.push(inputs), watching);
    assert.ok(
      reports
        .slice(0, -1)
        .some((paths) => paths.includes(link) && paths.includes(target)),
      "registration lost the physical replacement",
    );
    const final = watching ? [...roots, link].sort() : roots;
    assert.deepEqual(reports.at(-1), final);
    assert.deepEqual(Object.keys(loaded.pluginSources).sort(), roots);
    assert.equal(loaded.hostInputRealpaths[link], target);
  }
}
