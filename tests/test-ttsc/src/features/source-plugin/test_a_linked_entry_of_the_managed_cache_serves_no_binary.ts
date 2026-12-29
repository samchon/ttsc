import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies a build refuses a link that already stands where the managed cache
 * keeps a key, because the binary behind it is not one the cache wrote.
 *
 * 1. Build into the cache of the project, and build again from it.
 * 2. Move the entry out of the cache and leave a link to it.
 *
 * @evidence contracts/testing.md#behavioral-verification buildSourcePlugin selects its own cache root and admits a real folder and a real link there.
 * @evidence contracts/testing.md#independent-expectations An entry is a folder of the cache. A link leads out of it, whatever it leads to.
 * @evidence contracts/testing.md#distinguishing-cases The same binary is reached through the folder and through the link, so only the kind of the entry differs.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers through the launch owner of the product. An entry replaced during a wait or a build belongs to test_plugin_cache_rejects_redirected_payloads.
 */
export function test_a_linked_entry_of_the_managed_cache_serves_no_binary(): void {
  const fixture = new SourceBuildFixture();
  const installed = path.join(fixture.root, "node_modules");
  fs.mkdirSync(installed);
  const build = (): string => fixture.build({ cacheDir: undefined });

  // 1.
  const binary = build();
  assert.equal(build(), binary);
  assert.equal(fixture.builds, 1);
  const entry = path.dirname(binary);
  assert.ok(entry.startsWith(installed + path.sep), entry);

  // 2.
  const outside = path.join(fixture.root, "outside");
  fs.renameSync(entry, outside);
  fs.symlinkSync(
    outside,
    entry,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(build, /unsafe plugin cache entry/);
  assert.equal(fixture.builds, 1);
}
