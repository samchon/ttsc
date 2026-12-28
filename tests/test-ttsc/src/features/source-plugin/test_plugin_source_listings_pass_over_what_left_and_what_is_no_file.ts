import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { collectPluginSourceDirectories } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceDirectories";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the listings of a plugin source over a tree that changes or refuses.
 *
 * A folder can leave between its listing and its reading, which is no failure.
 * A folder that is there and cannot be read is one, because the listing would
 * hide sources.
 *
 * 1. List the directories of a file, of an absent path and of a refused one.
 * 2. Remove a folder just before it is read, by both listings.
 * 3. Refuse the reading of a folder, by both listings.
 * 4. Put a socket beside a source on a system whose sockets are entries.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls both listings and compares their paths and their errors.
 * @evidence contracts/testing.md#independent-expectations The laid tree gives the paths, and the thrown error is the one the reader threw.
 * @evidence contracts/testing.md#distinguishing-cases A folder that left stands against one that refuses, and a socket against the source beside it.
 * @evidence contracts/testing.md#execution-ownership The tree is temporary. The socket has no peer and closes with the case.
 */
export async function test_plugin_source_listings_pass_over_what_left_and_what_is_no_file(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-listing-"));
  const main = path.join(root, "main.go");
  const kept = path.join(root, "kept");
  const leaving = path.join(root, "leaving");
  const lay = (): void => {
    for (const directory of [kept, leaving]) {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "part.go"), "package part\n");
    }
  };
  const leave = (directory: string): void => {
    if (directory === leaving) fs.rmSync(leaving, { recursive: true });
  };
  const refusal = Object.assign(new Error("refused"), { code: "EACCES" });
  const refuse = (directory: string): void => {
    if (directory === kept) throw refusal;
  };
  const reading = (
    before: (directory: string) => void,
  ): typeof fs.readdirSync =>
    ((directory: string, options: { withFileTypes: true }) => {
      before(directory);
      return fs.readdirSync(directory, options);
    }) as typeof fs.readdirSync;
  fs.writeFileSync(main, "package main\n");
  lay();

  assert.deepEqual(collectPluginSourceDirectories(main), []);
  assert.deepEqual(collectPluginSourceDirectories(path.join(root, "no")), []);
  assert.throws(() => collectPluginSourceDirectories(`${root}\0`), {
    code: "ERR_INVALID_ARG_VALUE",
  });

  assert.deepEqual(
    collectPluginSourceDirectories(root, reading(leave)).sort(),
    [root, kept, leaving].sort(),
  );
  assert.equal(fs.existsSync(leaving), false);
  lay();
  assert.deepEqual(collectPluginSourceFiles(root, leave), [
    path.join(kept, "part.go"),
    main,
  ]);
  assert.equal(fs.existsSync(leaving), false);

  for (const list of [
    () => collectPluginSourceDirectories(root, reading(refuse)),
    () => collectPluginSourceFiles(root, refuse),
  ])
    assert.throws(list, (error) => error === refusal);

  // A socket of Windows is no entry of a folder.
  if (process.platform === "win32") return;
  // A socket path below a temporary directory can be too long for macOS. The
  // unit guard opens names of this beginning in `/tmp`.
  const folder = fs.mkdtempSync("/tmp/ttsc-pool-");
  const server = net.createServer();
  try {
    server.listen(path.join(folder, "s"));
    await once(server, "listening");
    fs.writeFileSync(path.join(folder, "main.go"), "package main\n");
    assert.deepEqual(collectPluginSourceFiles(folder), [
      path.join(folder, "main.go"),
    ]);
  } finally {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
