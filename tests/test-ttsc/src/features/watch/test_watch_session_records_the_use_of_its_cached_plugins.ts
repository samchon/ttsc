import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies every cycle of a watch counts as a use of its cached plugins, and
 * that a binary the cache removed is loaded again.
 *
 * A watch runs a plugin for days without building or finding it anew. An entry
 * that looks unused is the first the cache removes.
 *
 * 1. Place the record of a long unused cache entry beside the binary and edit a
 *    source: the cycle writes the time of its use, and loads nothing.
 * 2. Remove the binary: the next cycle loads the plugins and starts the host
 *    again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles over real files of a cache entry; the plugin load and the host are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations The record's written form and the reload follow from the cache's contract, not from the session.
 * @evidence contracts/testing.md#distinguishing-cases A binary that stands and one that was removed.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_records_the_use_of_its_cached_plugins(): Promise<void> {
  const { audit, log, open, sources } = authorWatchHosts();
  const [a] = sources;
  const lastUsed = path.join(path.dirname(audit.binary), ".last-used");
  const watch = open([audit]);
  try {
    await watch.cycle({});

    // 1.
    fs.writeFileSync(lastUsed, "0\n");
    await watch.cycle({ changed: [a] });
    assert.match(fs.readFileSync(lastUsed, "utf8"), /^[1-9]\d*\n$/);
    assert.ok(!log.includes("load"));

    // 2.
    fs.rmSync(audit.binary);
    await watch.cycle({ changed: [a] });
    assert.ok(log.includes("load"), log.join("\n"));
    assert.ok(log.includes("audit starts check-serve"), log.join("\n"));
  } finally {
    await watch.session.close();
  }
}
