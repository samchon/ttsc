import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { hashPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/hashPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies inactive SDKs leave the process caches (samchon/ttsc#3091).
 *
 * 1. Fill the 64 entries with independent roots, then revisit the first.
 * 2. Add one more. Only the second root should need discovery and hashing.
 * 3. Replace the active launcher and require fresh bytes and version proof.
 *
 * @evidence contracts/testing.md#behavioral-verification The environment reader consumes authored replies and the build hasher reads real SDK files through a counting reader.
 * @evidence contracts/testing.md#independent-expectations Each root has one file. Cold settings need a discovery, a version and a confirmation. A warm reading needs just the settings.
 * @evidence contracts/testing.md#distinguishing-cases Active and inactive roots have equal bytes. A new store supplies settled clock references without the earlier disk records. A changed launcher loses the version proof but keeps its settings hint.
 * @evidence contracts/testing.md#execution-ownership The unit owns every temporary root. AuthoredGoTool supplies all replies in memory.
 */
export function test_go_tool_caches_retire_inactive_roots(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-memos-"));
  const tools = Array.from(
    { length: 65 },
    (_, index) => new AuthoredGoTool(path.join(root, String(index))),
  );
  const open = (name: string) => {
    AuthoredGoTool.settle();
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, name),
      env: {},
    });
    assert.ok(store);
    return store;
  };
  let identities = open("seed");
  const observe = (go: AuthoredGoTool) => {
    const { sdk } = go;
    const { commands, value } = go.record(() =>
      GoEnvironmentReading.read(
        go.binary,
        root,
        { APPDATA: sdk, HOME: sdk, XDG_CONFIG_HOME: sdk },
        ["GOFLAGS"],
        new Map(),
        undefined,
      ),
    );
    assert.equal(value?.local, true);
    let reads = 0;
    const hash = crypto.createHash("sha256");
    hashPluginBuildEnvironment(
      hash,
      undefined,
      root,
      { GOROOT: sdk },
      {
        readFile: (file) => {
          reads++;
          return fs.readFileSync(file);
        },
      },
      undefined,
      identities,
    );
    return { digest: hash.digest("hex"), reads, questions: commands.length };
  };

  const active = tools[0]!;
  const cold = observe(active);
  assert.equal(cold.reads, 1);
  assert.equal(cold.questions, 3);
  for (const tool of tools.slice(1, 64)) assert.deepEqual(observe(tool), cold);
  identities = open("revisit");
  const warm = { ...cold, reads: 0, questions: 1 };
  assert.deepEqual(observe(active), warm);
  assert.deepEqual(observe(tools[64]!), cold);
  assert.deepEqual(observe(active), warm);
  assert.deepEqual(observe(tools[1]!), cold, "oldest tool was retained");

  AuthoredGoTool.install(active.sdk, "changed launcher bytes");
  identities = open("changed");
  const changed = observe(active);
  assert.equal(changed.reads, 1);
  assert.equal(changed.questions, 2);
  assert.notEqual(changed.digest, cold.digest);
  assert.deepEqual(observe(active), { ...warm, digest: changed.digest });
}
