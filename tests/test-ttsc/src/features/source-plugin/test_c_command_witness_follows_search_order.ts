import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the C tool witness includes every earlier candidate that could
 * change the selected program (samchon/ttsc#3086, samchon/ttsc#3090).
 *
 * 1. Read an environment with no matching file in either search directory.
 * 2. Add a later tool, then shadow it without touching it or changing PATH.
 * 3. Replace only the hidden tool. Repeat for an operand of a fixed launcher.
 * 4. On POSIX, withdraw and restore execution access on the earlier tool.
 *
 * @evidence contracts/testing.md#behavioral-verification The build environment reader supplies the digest and the actual witness validator decides reuse after each change.
 * @evidence contracts/testing.md#independent-expectations The first runnable name in the authored path wins. Each selectable file has different bytes.
 * @evidence contracts/testing.md#distinguishing-cases Both positions distinguish missing, selected and shadowed tools without changing the environment.
 * @evidence contracts/testing.md#execution-ownership A unit-owned directory contains only text. No compiler or child process runs.
 */
export function test_c_command_witness_follows_search_order(): void {
  const root = TestProject.tmpdir("ttsc-tool-order-");
  const first = path.join(root, "first");
  const last = path.join(root, "last");
  const launcher = path.join(root, "launcher");
  fs.mkdirSync(first);
  fs.mkdirSync(last);
  fs.writeFileSync(launcher, "launcher", { mode: 0o755 });
  for (const position of ["command", "operand"]) {
    const name = `ttsc-unit-${position}-cc`;
    const env = {
      PATH: [first, last].join(path.delimiter),
      PATHEXT: ".EXE",
      CC: position === "command" ? name : `"${launcher}" ${name}`,
    };
    const file = process.platform === "win32" ? name + ".exe" : name;
    const read = () => {
      const witness = new Map<string, string>();
      const digest = readPluginBuildEnvironment(
        undefined,
        root,
        env,
        witness,
        undefined,
      );
      assert.ok(PluginBuildEnvironmentWitness.holds(witness));
      return {
        digest,
        holds: () => PluginBuildEnvironmentWitness.holds(witness),
      };
    };
    const missing = read();
    const earlier = path.join(first, file);
    const fallback = path.join(last, file);
    fs.writeFileSync(fallback, "later", { mode: 0o755 });
    const later = read();
    assert.notEqual(later.digest, missing.digest);
    fs.writeFileSync(earlier, "preferred", { mode: 0o755 });
    assert.equal(later.holds(), false, `earlier candidate for ${position}`);
    assert.equal(missing.holds(), false, `new candidate for ${position}`);
    const preferred = read();
    assert.notEqual(preferred.digest, later.digest);
    fs.writeFileSync(fallback, "hidden replacement");
    assert.ok(preferred.holds());
    assert.equal(read().digest, preferred.digest);
    if (process.platform !== "win32") {
      fs.chmodSync(earlier, 0o644);
      assert.equal(preferred.holds(), false);
      const selected = read();
      assert.notEqual(
        selected.digest,
        preferred.digest,
        `non-executable shadow for ${position}`,
      );
      fs.writeFileSync(fallback, "later");
      assert.equal(selected.holds(), false);
      const replaced = read();
      assert.equal(replaced.digest, later.digest);
      fs.chmodSync(fallback, 0o644);
      assert.equal(replaced.holds(), false);
      const blocked = read();
      assert.equal(blocked.digest, missing.digest);
      fs.chmodSync(earlier, 0o755);
      assert.equal(blocked.holds(), false);
      assert.equal(read().digest, preferred.digest);
    }
  }
}
