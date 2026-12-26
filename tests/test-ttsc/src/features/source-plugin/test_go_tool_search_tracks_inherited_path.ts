import assert from "node:assert/strict";

import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";

/**
 * Verifies Windows Go search and cache validation read the same parent
 * variables (samchon/ttsc#3085).
 *
 * 1. Search with an absent, empty or supplied child path. Change the parent path
 *    and require invalidation only when the search inherited it.
 * 2. Change the selected alias and a shadowed one separately.
 * 3. Count enumerations for two inherited variables and for a qualified tool.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual search records its witness and the validator checks it against later environments.
 * @evidence contracts/testing.md#independent-expectations Literal candidate paths and verdicts follow the supplied search order and exact-name precedence.
 * @evidence contracts/testing.md#distinguishing-cases Missing and empty values, competing aliases, and a qualified tool distinguish the origins of the candidates.
 * @evidence contracts/testing.md#execution-ownership This unit supplies both environments and invokes no tool or native file operation.
 */
export function test_go_tool_search_tracks_inherited_path(): void {
  const parent: NodeJS.ProcessEnv = {
    path: "C:\\shadow",
    Path: "C:\\first",
    nodefaultcurrentdirectoryinexepath: "",
  };
  let scans = 0;
  const host = {
    platform: "win32" as const,
    env: new Proxy(parent, {
      ownKeys(target) {
        ++scans;
        return Reflect.ownKeys(target);
      },
    }),
  };
  const search = (env: NodeJS.ProcessEnv, binary = "go") => {
    const witness = new Map<string, string>();
    const paths = GoToolResolution.executableSearchBases(
      binary,
      env,
      "C:\\work",
      witness,
      host,
    );
    const holds = () =>
      PluginBuildEnvironmentWitness.holds(
        witness,
        undefined,
        undefined,
        undefined,
        host,
      );
    return { paths, holds };
  };
  const inherited = search({});
  assert.deepEqual(inherited.paths, ["C:\\first\\go"]);
  const lookupScans = scans;
  const empty = search({ PATH: "" });
  const supplied = search({ Path: "C:\\own" });
  assert.deepEqual(empty.paths, []);
  assert.deepEqual(supplied.paths, ["C:\\own\\go"]);
  parent.Path = "C:\\next";
  assert.equal(inherited.holds(), false, "changed inherited PATH");
  assert.equal(empty.holds(), true);
  assert.equal(supplied.holds(), true);
  assert.equal(lookupScans, 1);
  parent.Path = "C:\\first";
  parent.path = "C:\\other";
  scans = 0;
  assert.equal(inherited.holds(), true);
  assert.equal(scans, 1);
  parent.PATH = "C:\\exact";
  assert.equal(inherited.holds(), false);
  const exact = search({});
  assert.deepEqual(exact.paths, ["C:\\exact\\go"]);
  assert.equal(exact.holds(), true);
  delete parent.PATH;
  delete parent.Path;
  delete parent.path;
  const absent = search({});
  assert.deepEqual(absent.paths, []);
  parent.Path = "C:\\new";
  assert.equal(absent.holds(), false);
  scans = 0;
  const qualified = search({}, "C:\\sdk\\go.exe");
  assert.deepEqual(qualified.paths, ["C:\\sdk\\go.exe"]);
  assert.equal(qualified.holds(), true);
  assert.equal(scans, 0);
}
