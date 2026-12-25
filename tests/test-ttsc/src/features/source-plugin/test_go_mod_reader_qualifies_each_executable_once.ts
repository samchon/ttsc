import assert from "node:assert/strict";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a warm manifest reader qualifies each distinct executable once.
 *
 * 1. Record a parse with one executable and another with a separate SDK.
 * 2. Count device reference lookups on warm reads through new stores.
 * 3. Replace only the second executable and check which parse runs again.
 *
 * @evidence contracts/testing.md#behavioral-verification Counts requests to the store's device references and observes manifest commands through new readers.
 * @evidence contracts/testing.md#independent-expectations Each distinct executable requires one metadata eligibility check and one digest record check on a hit.
 * @evidence contracts/testing.md#distinguishing-cases The same path fills both roles in the first SDK. A separate executable changes independently in the second.
 * @evidence contracts/testing.md#execution-ownership AuthoredGoTool answers inside the unit. Only the temporary SDKs and cache are touched.
 */
export function test_go_mod_reader_qualifies_each_executable_once(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-proof-"));
  const go = new AuthoredGoTool(path.join(root, "launcher"));
  const other = path.join(root, "other");
  AuthoredGoTool.install(other);
  TestProject.writeFiles(root, {
    "plugin/go.mod": "module example.com/unit\n",
  });
  AuthoredGoTool.settle();
  const read = (sdk: string) => {
    const env = { GOENV: "off", GOROOT: sdk, GOTOOLCHAIN: "local" };
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env,
    });
    assert.ok(store);
    let checks = 0;
    const references = new (class extends Map<bigint, bigint> {
      public override get(device: bigint): bigint | undefined {
        ++checks;
        return super.get(device);
      }
    })(store.references);
    const { commands, value } = go.record(() =>
      SourcePluginWorkspace.createGoModReader(
        go.binary,
        "unit",
        env,
        undefined,
        { ...store, references },
      ).read(path.join(root, "plugin")),
    );
    assert.equal(value.modulePath, "example.com/unit");
    return { parsed: commands.includes("mod"), checks };
  };

  assert.equal(read(go.sdk).parsed, true);
  assert.equal(read(other).parsed, true);
  const shared = read(go.sdk);
  const distinct = read(other);
  assert.deepEqual(distinct, { parsed: false, checks: 4 });
  AuthoredGoTool.install(other, "changed executable");
  AuthoredGoTool.settle();
  assert.equal(read(other).parsed, true);
  assert.equal(read(go.sdk).parsed, false);
  assert.deepEqual(shared, { parsed: false, checks: 2 }, "repeated Go proof");
}
