import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceBuildCachePreparation } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCachePreparation";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies a cold builder cannot publish under another lease (#3365).
 *
 * 1. Replace the key or redirect its parent during the compiler command.
 * 2. Damage the generation record or transfer the lease after capture closes.
 * 3. Inspect the untouched entry and lock, then retry a recoverable build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production builder acquires a real lease. The supplied Go answer changes the filesystem or schedules a successor at the next cache placement check before publication.
 * @evidence contracts/testing.md#independent-expectations An empty replacement must receive no binary, timestamp or reader token. The next holder must still be able to release its own generation.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary key replacement keeps the original generation. Reclamation keeps the original key. An unreadable generation cannot authorize retirement. A stable retry publishes once.
 * @evidence contracts/testing.md#execution-ownership The source-plugin unit owns the cache directories, junctions and command replies. No native compiler runs.
 */
export function test_plugin_publication_requires_its_lease(): void {
  for (const mode of ["key", "parent", "successor", "unknown", "failure"]) {
    const fixture = new SourceBuildFixture();
    const { cacheDir, root, go } = fixture;
    const plugins = path.join(cacheDir, "plugins");
    const target = path.join(root, "original");
    const cache =
      mode === "successor"
        ? new HandoffCache({ cacheDir, env: fixture.env, projectRoot: root })
        : undefined;
    if (mode === "parent") {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.mkdirSync(target);
      fs.symlinkSync(target, plugins, "junction");
    }
    const answer = go.reply;
    let entry = "";
    let release: (() => boolean) | undefined;
    go.reply = (query) => {
      const result = answer(query);
      if (query.args[0] !== "build") return result;
      const key = fs.readdirSync(plugins).find((name) => !name.includes("."));
      assert.ok(key);
      entry = path.join(plugins, key);
      const lock = `${entry}.lock`;
      const marker = path.join(`${lock}.v3`, "current", "generation");
      if (mode === "key") {
        fs.renameSync(entry, target);
        fs.mkdirSync(entry);
      } else if (mode === "parent") {
        fs.unlinkSync(plugins);
        const other = path.join(root, "other");
        fs.mkdirSync(path.join(other, key), { recursive: true });
        fs.symlinkSync(other, plugins, "junction");
      } else if (cache) {
        const generation = fs.readFileSync(marker, "utf8").trim();
        const capture = query.env.GOTMPDIR;
        assert.ok(capture && fs.existsSync(capture));
        cache.handoff = () => {
          assert.equal(fs.existsSync(capture), false);
          const fence = { protocol: "v3", generation } as const;
          assert.ok(reclaimPluginBuildLock(lock, fence));
          const next = acquirePluginBuildLock(lock);
          assert.ok(next);
          release = () => releasePluginBuildLock(lock, next);
          assert.notEqual(next.generation, generation);
        };
      } else {
        fs.writeFileSync(marker, "unconfirmed");
        if (mode === "failure") return { status: 1, stderr: "compiler error" };
      }
      return result;
    };
    try {
      assert.throws(
        () => fixture.build({ cache }),
        mode === "failure" ? /compiler error/ : /plugin build lost its lease/,
        "published into a replacement key",
      );
      if (mode === "successor") assert.ok(release);
      assert.deepEqual(fs.readdirSync(entry), [], mode);
      if (mode === "unknown" || mode === "failure")
        assert.equal(
          fs.readFileSync(`${entry}.lock.v3/current/generation`, "utf8"),
          "unconfirmed",
        );
    } finally {
      if (release) assert.equal(release(), true);
      if (mode === "parent") fs.unlinkSync(plugins);
    }
    if (mode === "key") {
      go.reply = answer;
      const binary = fixture.build();
      assert.equal(fs.readFileSync(binary, "utf8"), "built");
      assert.equal(fixture.build(), binary);
      assert.equal(fixture.builds, 2);
    }
  }
}

// Windows can refuse to rename a generation while the command has its output
// files open. Reclaiming inside the reply would wait for that reply to return.
// The builder checks placement after capture closes and before publication.
class HandoffCache extends SourceBuildCachePreparation {
  public handoff: (() => void) | undefined;

  public override select() {
    const paths = super.select();
    const handoff = this.handoff;
    this.handoff = undefined;
    handoff?.();
    return paths;
  }
}
