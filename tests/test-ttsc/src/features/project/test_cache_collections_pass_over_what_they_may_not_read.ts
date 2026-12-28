import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pruneCacheFileRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneCacheFileRoot";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each cache collection finishes over folders it may not read or
 * change, and still removes what it may.
 *
 * A cache can be shared, and a tool of another account can close a folder in
 * it. A pass that gave up there would never collect the rest again.
 *
 * 1. Close the listing of each cache: the pass records its time and removes
 *    nothing.
 * 2. Close single folders inside: they stay, and an old neighbour goes.
 * 3. Publish a binary with a closed folder: the size of the cache is unknown, so
 *    the entries are read again.
 * 4. Close the history of a released lock: the binary it belongs to stays.
 *
 * @evidence contracts/testing.md#behavioral-verification The three shipped collectors run over real folders whose modes the system enforces. The remaining files and recorded pass times are compared.
 * @evidence contracts/testing.md#independent-expectations Ages, modes and byte counts are authored. A closed folder proves nothing about what it holds, so its content must stay.
 * @evidence contracts/testing.md#distinguishing-cases Each closed folder stands beside a readable one of the same age that goes. A closed cache differs from a closed folder in an open one.
 * @evidence contracts/testing.md#execution-ownership The case owns its folders, opens each again and starts nothing. Windows ignores the modes, so the case skips there, and root passes them.
 */
export function test_cache_collections_pass_over_what_they_may_not_read():
  | false
  | void {
  if (process.platform === "win32") return false;
  if (process.getuid?.() === 0) return;
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-closed-"));
  const now = Math.floor(Date.now() / 1_000) * 1_000;
  const day = 24 * 60 * 60 * 1_000;
  const write = (name: string, contents: string = "data"): string => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    fs.utimesSync(file, new Date(now - 31 * day), new Date(now - 31 * day));
    return file;
  };
  /** Run with the named folders closed, and open them again. */
  const closed = (modes: Record<string, number>, run: () => void): void => {
    for (const [name, mode] of Object.entries(modes))
      fs.chmodSync(path.join(root, name), mode);
    try {
      run();
    } finally {
      for (const name of Object.keys(modes))
        fs.chmodSync(path.join(root, name), 0o700);
    }
  };
  const files = (name: string): void =>
    pruneCacheFileRoot(path.join(root, name), {
      force: true,
      maxBytes: 0,
      now,
      protectedAgeMs: 0,
      targetBytes: 0,
    });
  const objects = (name: string): void =>
    pruneGoBuildCacheRoot(path.join(root, name), {
      force: true,
      maxBytes: 0,
      now,
      protectedAgeMs: 0,
      startHeartbeat: () => ({ stop: () => undefined }),
      targetBytes: 0,
    });
  const binaries = (
    name: string,
    options: Parameters<typeof prunePluginCacheRoot>[1] = {},
  ): void =>
    prunePluginCacheRoot(path.join(root, name), {
      force: true,
      now,
      ...options,
    });
  const existing = (names: Record<string, string>): string[] =>
    Object.keys(names).filter((name) => fs.existsSync(names[name]!));

  // 1. A cache that cannot be listed, but written.
  for (const [cache, held, marker, prune] of [
    ["files", "entry.js", ".gc-last-run", files],
    ["objects", "00/object", ".ttsc-gc", objects],
    ["binaries", "entry/.last-used", ".gc-last-run", binaries],
  ] as const) {
    const file = write(`${cache}/${held}`, `${now - 31 * day}\n`);
    closed({ [cache]: 0o300 }, () => prune(cache));
    assert.equal(fs.existsSync(file), true, cache);
    assert.equal(
      fs.readFileSync(path.join(root, cache, marker), "utf8"),
      `${now}\n`,
      cache,
    );
    prune(cache);
    assert.equal(fs.existsSync(file), false, `${cache} again`);
  }

  // 2. Closed folders in an open cache.
  const parts = {
    old: write("parts/old.js"),
    sets: write("parts/a.environment/set"),
    kept: write("parts/b.environment/set"),
    parked: write("parts/c.pending/build/out.js"),
    nested: write("parts/d.pending/build/nested/out.js"),
  };
  closed(
    {
      "parts/a.environment": 0,
      "parts/b.environment": 0o500,
      "parts/c.pending": 0,
      "parts/d.pending/build/nested": 0,
    },
    () =>
      pruneCacheFileRoot(path.join(root, "parts"), {
        force: true,
        now,
      }),
  );
  assert.deepEqual(existing(parts), ["sets", "kept", "parked", "nested"]);

  const buckets = {
    closed: write("buckets/10/object"),
    open: write("buckets/11/object"),
  };
  closed({ "buckets/10": 0 }, () => objects("buckets"));
  assert.deepEqual(existing(buckets), ["closed"]);

  const used = `${now - 31 * day}\n`;
  write("entries/closed/.last-used", used);
  write("entries/open/.last-used", used);
  const entries = {
    closed: write("entries/closed/nested/data"),
    open: write("entries/open/nested/data"),
  };
  closed({ "entries/closed/nested": 0 }, () => binaries("entries"));
  assert.deepEqual(existing(entries), ["closed"]);

  // 3. A published binary whose size cannot be read.
  const count = (name: string): string[] => {
    write(`sizes/${name}/nested/data`);
    write(`sizes/${name}/.last-used`, `${now}\n`);
    const work: string[] = [];
    binaries("sizes", {
      added: path.join(root, "sizes", name),
      force: false,
      onWork: (kind) => void work.push(kind),
    });
    return work;
  };
  assert.deepEqual(count("first"), ["resolve", "snapshot", "locks"]);
  assert.deepEqual(count("second"), ["resolve"]);
  write("sizes/third/nested/data");
  closed({ "sizes/third/nested": 0 }, () => {
    const work: string[] = [];
    binaries("sizes", {
      added: path.join(root, "sizes", "third"),
      force: false,
      onWork: (kind) => void work.push(kind),
    });
    assert.deepEqual(work, ["resolve", "snapshot", "locks"]);
  });

  // 4. A history that cannot be listed.
  for (const name of ["silent", "ended"])
    write(`history/${name}/.last-used`, used);
  for (const name of ["silent", "ended"])
    fs.mkdirSync(path.join(root, "history", `${name}.lock.v3`, "retired"), {
      recursive: true,
    });
  for (const name of ["silent", "ended"])
    write(`history/${name}.lock.v3/protocol-v3`, "ttsc-plugin-build-lock-v3\n");
  closed({ "history/silent.lock.v3/retired": 0o300 }, () =>
    binaries("history"),
  );
  assert.deepEqual(
    existing({
      ended: path.join(root, "history", "ended"),
      silent: path.join(root, "history", "silent"),
    }),
    ["silent"],
  );
}
