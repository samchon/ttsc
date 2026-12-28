import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorKeptConfigs } from "../../internal/authorKeptConfigs";

/**
 * Verifies the config kept for a script stays the same file while its text is
 * right, and costs no build where it cannot be kept.
 *
 * A stored build is proven by the stamps of this config. A config written again
 * with the same text would compile the script in every run.
 *
 * 1. Build a script twice, and after an edit of its config.
 * 2. Build a second script beside it.
 * 3. Put a folder at the config's name, a file in the place of the part, and
 *    dependencies above it, which would join the config's type search. Take the
 *    first two away, and require the config kept again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build keeps its config on disk, whose identity, stamps, text and neighbors are read.
 * @evidence contracts/testing.md#independent-expectations The text of the first build is the expected one after an edit. An occupied place must hold what the case put there.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged, an edited and a second script's config are separate, and so are three places that cannot keep one. Every build reaches the compiler, which is missing.
 * @evidence contracts/testing.md#execution-ownership Every row owns a temporary workspace. No compiler starts.
 */
export function test_a_kept_config_stays_the_same_file_until_its_text_changes(): void {
  const ledger = new TestFailureLedger();
  /** A workspace whose script has its config already. */
  const start = () => {
    const workspace = authorKeptConfigs();
    const [own, ...others] = workspace.keep(workspace.script);
    assert.ok(own);
    assert.deepEqual(others, []);
    return { ...workspace, own, file: path.join(workspace.kept, own) };
  };
  ledger.row("an unchanged config", () => {
    const { script, keep, own, file } = start();
    const stamps = () => {
      const { ino, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
      return { ino, mtimeNs, ctimeNs };
    };
    const written = stamps();
    assert.deepEqual(keep(script), [own]);
    assert.deepEqual(stamps(), written);
  });
  ledger.row("an edited config", () => {
    const { script, keep, own, file } = start();
    const text = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, "{}\n");
    assert.deepEqual(keep(script), [own]);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  });
  ledger.row("a second script", () => {
    const { pkg, keep, file } = start();
    const text = fs.readFileSync(file, "utf8");
    const second = path.join(pkg, "scripts", "second.ts");
    fs.writeFileSync(second, "export {};\n");
    assert.equal(keep(second).length, 2);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  });
  ledger.row("a folder at its name", () => {
    const { script, build, keep, own, file } = start();
    fs.rmSync(file);
    fs.mkdirSync(file);
    build(script);
    assert.deepEqual(fs.readdirSync(file), []);
    fs.rmdirSync(file);
    assert.deepEqual(keep(script), [own], "it is kept again");
  });
  ledger.row("a file in the place of the part", () => {
    const { kept, script, build, keep, own } = start();
    fs.rmSync(kept, { recursive: true });
    fs.writeFileSync(kept, "occupied\n");
    build(script);
    assert.equal(fs.readFileSync(kept, "utf8"), "occupied\n");
    fs.rmSync(kept);
    assert.deepEqual(keep(script), [own], "it is kept again");
  });
  ledger.row("dependencies above the part", () => {
    const { kept, script, keep, own, file } = start();
    fs.mkdirSync(path.join(path.dirname(kept), "node_modules"));
    fs.rmSync(file);
    assert.equal(keep(script).includes(own), false);
  });
  ledger.throwIfFailed("kept configs");
}
