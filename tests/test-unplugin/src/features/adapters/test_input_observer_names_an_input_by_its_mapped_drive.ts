import assert from "node:assert/strict";

import { realpath } from "../../../../../packages/unplugin/src/core/observer/realpath";

/**
 * Verifies the observer names the physical path of an input on a mapped network
 * drive by that drive.
 *
 * Windows answers the network share for such a file. Events and the project
 * root carry the drive, so every input looked like a link that leaves the
 * project.
 *
 * 1. Answer lookups below `Z:` with the share behind it, as Windows does.
 * 2. Require an input and the project root to keep their drive.
 * 3. Require a link on the drive to resolve to its target on the drive.
 * 4. Require a refused lookup to stay without an answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer's own lookup returns the drive path of an input, of the root and of a link target, and undefined for a refused path.
 * @evidence contracts/testing.md#independent-expectations The drive paths are authored literals and the share answers are authored too, so no result is copied from the lookup.
 * @evidence contracts/testing.md#distinguishing-cases A lookup that hands on the share fails the first three assertions, and one that keeps the asked spelling fails for the link.
 * @evidence contracts/testing.md#execution-ownership Unit test: authored answers replace the native lookup through its parameters, so it holds on every system and asks no drive or network.
 */
export async function test_input_observer_names_an_input_by_its_mapped_drive(): Promise<void> {
  const native = (location: string): string => {
    if (location.includes("missing")) throw new Error(`ENOENT: ${location}`);
    return location
      .replace("Z:\\", "\\\\server\\share\\")
      .replace("\\project\\link", "\\store\\package");
  };
  const physical = (location: string): string | undefined =>
    realpath(location, native, "win32");
  assert.equal(
    physical("Z:\\project\\src\\main.ts"),
    "Z:\\project\\src\\main.ts",
    "an input keeps its drive",
  );
  assert.equal(physical("Z:\\project"), "Z:\\project");
  assert.equal(
    physical("Z:\\project\\link\\index.ts"),
    "Z:\\store\\package\\index.ts",
  );
  assert.equal(physical("Z:\\project\\missing.ts"), undefined);
}
