import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceBuildFixture } from "../../internal/SourceBuildFixture";
import { prepareSourcePackage } from "../../internal/prepareSourcePackage";

/**
 * Verifies optional package commands cannot redirect the next write into a
 * plugin source, even when Go fails (#3335).
 *
 * 1. Supply a matching manifest and a single standard package.
 * 2. Redirect the artifact root during each command in turn.
 * 3. Check the command sequence, usage marker and receipt in the source.
 * 4. Repeat the last redirect with a compiler error and retain that diagnostic.
 *
 * @evidence contracts/testing.md#behavioral-verification A cold source build runs the production selector and cleanup against real directories and links.
 * @evidence contracts/testing.md#independent-expectations A redirect ends permission to start the next command, write a marker or remove a file in the source. A compiler failure keeps its own message.
 * @evidence contracts/testing.md#distinguishing-cases The tuple and preparation helpers bypass Go's counter. The listing changes that counter. A redirect during compilation reaches cleanup after either result.
 * @evidence contracts/testing.md#execution-ownership The unit supplies all Go and helper answers in process. Its fixture owns all files.
 */
export function test_plugin_cache_rejects_redirected_package_artifacts(): void {
  const steps = ["-tuple", "list", "-root", "build"];
  for (const redirect of [...steps, "failed"]) {
    const fixture = new SourceBuildFixture();
    const { source, root, cacheDir, go } = fixture;
    const env = prepareSourcePackage(fixture);
    const artifacts = path.join(cacheDir, "package-artifacts");
    fs.mkdirSync(artifacts, { recursive: true });
    const commands: string[] = [];
    const answer = go.reply;
    const failed = redirect === "failed";
    const last = failed ? "build" : redirect;
    go.reply = (query) => {
      const command = query.args[0]!;
      if (!steps.includes(command)) return answer(query);
      commands.push(command);
      if (command === last) {
        fs.renameSync(artifacts, path.join(root, "retired"));
        fs.symlinkSync(
          source,
          artifacts,
          process.platform === "win32" ? "junction" : "dir",
        );
      }
      if (command !== "build") return answer(query);
      const token = /-receipt-name ([0-9a-f]{32})$/.exec(
        query.env.GOCACHEPROG!,
      );
      assert.ok(token);
      const receipts = path.join(source, "receipts");
      fs.mkdirSync(receipts);
      fs.writeFileSync(path.join(receipts, token[1]!), "source file");
      if (failed) return { status: 1, stderr: "compiler refused input" };
      return answer(query);
    };
    let failure: unknown;
    try {
      fixture.build({ env });
    } catch (error) {
      failure = error;
    }
    assert.deepEqual(
      commands,
      steps.slice(0, steps.indexOf(last) + 1),
      "another command used the redirected artifact root",
    );
    assert.ok(failure instanceof Error);
    assert.match(
      failure.message,
      failed ? /compiler refused input/ : /lies inside the plugin source/,
    );
    assert.equal(fs.existsSync(path.join(source, ".last-used")), false);
    if (last === "build")
      assert.equal(fs.readdirSync(path.join(source, "receipts")).length, 1);
    fs.unlinkSync(artifacts);
  }
}
