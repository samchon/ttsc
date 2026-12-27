import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies package selection checks each shared SDK input once after Go lists
 * the package. Go can change the inputs before publication (#3264).
 *
 * 1. Select a package with automatic toolchain selection and reuse it.
 * 2. Grow the SDK and count the extra observations after the list command.
 * 3. Change the generated workspace during that command and select again.
 *
 * @evidence contracts/testing.md#behavioral-verification NativeSourcePackages.inspect reads the actual SDK and workspace and publishes to its record store. The counter measures native witness observations after the list command.
 * @evidence contracts/testing.md#independent-expectations Each extra file adds one observation to the common SDK. Editing the generated workspace requires a fresh list on the next call.
 * @evidence contracts/testing.md#distinguishing-cases Cold and warm selections, two SDK populations and an edit confined to the disposable workspace exercise sharing and its limit.
 * @evidence contracts/testing.md#execution-ownership The unit owns the temporary module, SDK and cache. AuthoredGoTool answers commands in process.
 */
export function test_package_selection_shares_its_final_sdk_observations(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-list-sdk-"));
  const source = path.join(root, "plugin");
  TestProject.writeFiles(root, {
    "plugin/go.mod": "module example.com/plugin\n\ngo 1.25\n",
    "plugin/main.go": "package main\n",
  });
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const env = {
    GOENV: "off",
    GOTOOLCHAIN: "auto",
    TTSC_GO_BINARY: go.binary,
  };
  const select = (edit = false): number => {
    AuthoredGoTool.settle();
    const identities = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env,
    });
    assert.ok(identities);
    let start: number | undefined;
    go.reply = ({ args, cwd }) => {
      if (args[0] === "list") {
        assert.equal(start, undefined);
        start = PluginBuildEnvironmentWitness.observations();
        if (edit) fs.appendFileSync(path.join(cwd, "go.work"), "// edit\n");
      }
      return undefined;
    };
    const [selected] = go.run(() =>
      NativeSourcePackages.inspect({
        env,
        identities,
        packages: [{ entry: "." }],
        pluginName: "example",
        projectRoot: root,
        readings: { overlays: [] },
        source,
      }),
    );
    assert.equal(selected?.Name, "main");
    return start === undefined
      ? 0
      : PluginBuildEnvironmentWitness.observations() - start;
  };

  const small = select();
  assert.ok(small > 0);
  assert.equal(select(), 0);
  const files = 64;
  for (let i = 0; i < files; ++i)
    fs.writeFileSync(path.join(go.sdk, "src/runtime", `x${i}.go`), "package x");
  const large = select();
  assert.equal(large - small, files, "repeated SDK observations after go list");
  assert.equal(select(), 0);

  fs.appendFileSync(path.join(source, "main.go"), "// force a new list\n");
  assert.ok(select(true) > 0);
  assert.ok(select() > 0, "published a moved workspace");
  assert.equal(select(), 0);
}
