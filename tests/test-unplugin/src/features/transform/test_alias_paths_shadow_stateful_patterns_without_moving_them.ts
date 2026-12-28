import assert from "node:assert/strict";
import path from "node:path";

import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";

/**
 * Verifies a global or sticky alias pattern shadows every later alias it
 * matches, and keeps the `lastIndex` of its owner.
 *
 * Such a pattern remembers where its last match ended. A test through the
 * pattern itself would miss every second alias, and the next match of its owner
 * would begin at the wrong place.
 *
 * 1. Translate aliases that follow a `g` and a `y` pattern.
 * 2. Assert each matched alias is absent and the unmatched one is translated.
 * 3. Assert both patterns still start at 0.
 *
 * @evidence contracts/testing.md#behavioral-verification createAliasPaths translates one authored alias list with both patterns.
 * @evidence contracts/testing.md#independent-expectations Vite takes the first alias that matches, so a name the pattern matches never reaches a later one.
 * @evidence contracts/testing.md#distinguishing-cases Two or more matches behind each pattern catch a moved index, and one unmatched name shows that later aliases still translate.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored values. No file is read.
 */
export function test_alias_paths_shadow_stateful_patterns_without_moving_them(): void {
  const target = path.resolve("src").replace(/\\/g, "/");
  const globalRegex = /^@legacy/g;
  const stickyRegex = /^@sticky/y;
  const translated = createAliasPaths([
    { find: globalRegex, replacement: target },
    { find: stickyRegex, replacement: target },
    { find: "@legacy/a", replacement: target },
    { find: "@legacy/b", replacement: target },
    { find: "@legacy/c", replacement: target },
    { find: "@sticky/x", replacement: target },
    { find: "@sticky/y", replacement: target },
    { find: "@ok", replacement: target },
  ]);
  assert.equal(translated["@legacy/a"], undefined);
  assert.equal(translated["@legacy/b"], undefined);
  assert.equal(translated["@legacy/c"], undefined);
  assert.equal(translated["@sticky/x"], undefined);
  assert.equal(translated["@sticky/y"], undefined);
  assert.deepEqual(translated["@ok"], [target]);
  assert.deepEqual(translated["@ok/*"], [`${target}/*`]);
  assert.equal(
    globalRegex.lastIndex,
    0,
    "caller global RegExp lastIndex must remain untouched",
  );
  assert.equal(
    stickyRegex.lastIndex,
    0,
    "caller sticky RegExp lastIndex must remain untouched",
  );
}
