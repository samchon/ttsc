import assert from "node:assert/strict";

import { createBunMemoryFileMatcher } from "../../../../../packages/unplugin/src/core/bun/createBunMemoryFileMatcher";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a delivered path belongs to an entry of Bun's memory exactly where
 * Bun itself equates the two, on Windows and elsewhere.
 *
 * A wider rule leaves a file of the disk without its transform. A narrower one
 * reads a file that only the memory holds.
 *
 * 1. Give one build a file under a drive, a relative one and a dotted one.
 * 2. Ask for each under another separator, drive case, name case and spelling.
 * 3. Ask a build without memory files.
 *
 * @evidence contracts/testing.md#behavioral-verification The matcher that the plugin's setup creates answers for literal paths.
 * @evidence contracts/testing.md#independent-expectations Bun documents what it equates on Windows: separators and the case of a drive letter. Elsewhere a backslash and every letter are part of a name.
 * @evidence contracts/testing.md#distinguishing-cases Each spelling is judged by the rule of both systems, and only two of them differ.
 * @evidence contracts/testing.md#execution-ownership One pure unit. The platform is an argument, so every system judges both rules.
 */
export function test_bun_memory_files_follow_the_rule_of_each_system(): void {
  const files = {
    "C:\\app\\src\\main.ts": "",
    "src/entry.ts": "",
    "/app/src/../dotted.ts": "",
  };
  const windows = createBunMemoryFileMatcher(files, "win32");
  const posix = createBunMemoryFileMatcher(files, "linux");
  const ledger = new TestFailureLedger();
  for (const [file, onWindows, onPosix] of [
    ["C:\\app\\src\\main.ts", true, true],
    ["c:/app/src/main.ts", true, false],
    ["src\\entry.ts", true, false],
    ["C:\\app\\SRC\\main.ts", false, false],
    ["D:\\app\\src\\main.ts", false, false],
    ["src/entry.ts", true, true],
    ["./src/entry.ts", false, false],
    ["/app/src/../dotted.ts", true, true],
    ["/app/dotted.ts", false, false],
  ] as const) {
    ledger.row(`Windows: ${file}`, () =>
      assert.equal(windows(file), onWindows, `Windows: ${file}`),
    );
    ledger.row(`POSIX: ${file}`, () =>
      assert.equal(posix(file), onPosix, `POSIX: ${file}`),
    );
  }
  ledger.row("absent memory files", () =>
    assert.equal(
      createBunMemoryFileMatcher(undefined, "win32")("src/entry.ts"),
      false,
      "a build without memory files owns none",
    ),
  );
  ledger.throwIfFailed("Bun memory file matcher checks failed");
}
