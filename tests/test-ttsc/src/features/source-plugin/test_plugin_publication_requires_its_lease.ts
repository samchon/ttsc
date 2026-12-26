import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies a cold builder cannot publish under another lease (#3365).
 *
 * 1. Replace the key or redirect its parent during the compiler command.
 * 2. Keep the key but replace the generation or damage its record.
 * 3. Inspect the untouched entry and lock, then retry a recoverable build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production builder acquires a real lease. The supplied Go answer changes the filesystem before publication.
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
      } else if (mode === "successor") {
        const generation = fs.readFileSync(marker, "utf8").trim();
        assert.ok(reclaimPluginBuildLock(lock, { protocol: "v3", generation }));
        const next = acquirePluginBuildLock(lock);
        assert.ok(next);
        release = () => releasePluginBuildLock(lock, next);
      } else {
        fs.writeFileSync(marker, "unconfirmed");
        if (mode === "failure") return { status: 1, stderr: "compiler error" };
      }
      return result;
    };
    try {
      assert.throws(
        () => fixture.build(),
        mode === "failure" ? /compiler error/ : /plugin build lost its lease/,
        "published into a replacement key",
      );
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
