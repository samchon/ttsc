import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that an unproved Go dispatch cannot share manifest syntax. The SDK
 * path alone cannot establish which tool parsed the manifest.
 *
 * 1. Omit GOVERSION or return an empty version and require fresh parses.
 * 2. Restore the version and require one parse followed by a cache hit.
 * 3. Change SDK defaults and omit the version again with the record present.
 * 4. Replace the launcher during an unproved parse and require rejection.
 *
 * @evidence contracts/testing.md#behavioral-verification Fresh stores and readers return the authored module and expose every requested Go command.
 * @evidence contracts/testing.md#independent-expectations A mod command establishes a fresh parse. The same SDK and manifest qualify for reuse only after dispatch is known.
 * @evidence contracts/testing.md#distinguishing-cases Missing version evidence blocks both publication and lookup. Moving inputs still invalidate the current parse.
 * @evidence contracts/testing.md#execution-ownership AuthoredGoTool answers commands in process. The SDK, manifest and cache belong to the temporary project.
 */
export function test_go_mod_reader_requires_proven_toolchain_for_recorded_syntax(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-mod-proof-"));
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const env = { GOENV: "off", GOROOT: go.sdk, GOTOOLCHAIN: "auto" };
  TestProject.writeFiles(root, {
    "plugin/go.mod": "module example.com/unit\n",
  });
  AuthoredGoTool.settle();
  let version: string | undefined;
  let replaceLauncher = false;
  go.reply = ({ args }) => {
    if (args[0] === "env" && args.includes("GOROOT"))
      return {
        stdout: JSON.stringify({
          GOROOT: go.sdk,
          GOENV: "off",
          GOVERSION: version,
        }),
      };
    if (replaceLauncher && args[0] === "mod")
      AuthoredGoTool.install(go.sdk, "changed launcher");
    return undefined;
  };
  const read = () => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env,
    });
    assert.ok(store);
    const { commands, value } = go.record(() =>
      SourcePluginWorkspace.createGoModReader(
        go.binary,
        "unit",
        env,
        undefined,
        store,
      ).read(path.join(root, "plugin")),
    );
    assert.equal(value.modulePath, "example.com/unit");
    return commands.includes("mod");
  };

  assert.equal(read(), true);
  assert.equal(read(), true, "unproved toolchain reused a manifest parse");
  version = "";
  assert.equal(read(), true);
  assert.equal(read(), true, "empty version qualified a manifest parse");
  version = go.defaults.GOVERSION;
  assert.equal(read(), true, "unproved toolchain published a manifest parse");
  assert.equal(read(), false, "proved toolchain lost a manifest parse");

  fs.writeFileSync(path.join(go.sdk, "go.env"), "GOTOOLCHAIN=auto\n");
  version = undefined;
  assert.equal(read(), true, "unproved toolchain consumed a qualified parse");
  replaceLauncher = true;
  assert.throws(read, /Go tool or environment changed while reading/);
}
