import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the observation of a declared host input names one state of the
 * file, or throws.
 *
 * The hash and the place of the input decide whether ttsx runs a stored build.
 * Bytes of one file under the place of another would admit a build of inputs
 * that never existed together.
 *
 * 1. Observe a file and a folder that rest, through reads that the case wraps.
 * 2. Edit, replace, move and remove the file while its bytes are read.
 * 3. Remove and create the target of a link while it is found absent.
 * 4. Observe entries that cannot be a host input at all.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observation runs over real files; each change happens inside a read that it makes.
 * @evidence contracts/testing.md#independent-expectations Node hashes the authored bytes, and each row changes one fact of the file.
 * @evidence contracts/testing.md#distinguishing-cases A replacement of equal bytes and another place of the same file are refused, while the wrapped reads alone are accepted.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over files in its own temporary folder.
 */
export function test_runtimeinputproof_refuses_a_host_input_that_moves_while_it_is_read(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-host-input-race-"),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const { observeHostInput } = RuntimeInputProof;
  const hash = (bytes: string): string =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  /** Where a file lies, or `null` for none. */
  const place = (file: string): string | null =>
    fs.existsSync(file) ? fs.realpathSync.native(file) : null;
  const link = (name: string, target: string): void =>
    fs.symlinkSync(at(target), at(name), "junction");
  const text = "export default 1;\n";
  /** A host input reached through the folder `linked`. */
  const reset = (): string => {
    for (const name of ["linked", "first", "second"])
      fs.rmSync(at(name), { force: true, recursive: true });
    fs.mkdirSync(at("first"));
    fs.mkdirSync(at("second"));
    fs.writeFileSync(at("first/config.js"), text);
    fs.linkSync(at("first/config.js"), at("second/config.js"));
    link("linked", "first");
    return at("linked/config.js");
  };

  // 1. The wrapped reads change nothing.
  const resting = { content: (file: string) => fs.readFileSync(file), place };
  assert.deepEqual(observeHostInput(reset(), resting), [
    at("first/config.js"),
    hash(text),
  ]);
  assert.deepEqual(observeHostInput(at("linked"), resting), [
    at("first"),
    hash("ttsc:host-input:directory\0"),
  ]);

  // 2. A change while the bytes are read.
  const ledger = new TestFailureLedger();
  const moved = /Host input changed during observation\.$/;
  for (const [name, change, refusal] of [
    ["an edit", () => fs.appendFileSync(at("first/config.js"), "//"), moved],
    [
      "another file of equal bytes",
      () => {
        fs.writeFileSync(at("first/next.js"), text);
        fs.renameSync(at("first/next.js"), at("first/config.js"));
      },
      moved,
    ],
    [
      "the same file at another place",
      () => {
        fs.unlinkSync(at("linked"));
        link("linked", "second");
      },
      moved,
    ],
    ["a removal", () => fs.rmSync(at("first/config.js")), /ENOENT/],
  ] as [string, () => void, RegExp][])
    ledger.row(name, () => {
      const file = reset();
      const content = (input: string): Buffer => {
        const bytes = fs.readFileSync(input);
        change();
        return bytes;
      };
      assert.throws(() => observeHostInput(file, { content }), refusal);
      if (fs.existsSync(file))
        assert.equal(typeof observeHostInput(file)[1], "string");
    });
  ledger.row("no regular file any more", () =>
    assert.throws(
      () => observeHostInput(reset(), { content: () => undefined }),
      /Host input changed kind during observation\.$/,
    ),
  );

  // 3. A link whose target comes or goes while it is found absent.
  const absent = /Host input changed during absence observation\.$/;
  link("dangling", "target");
  assert.deepEqual(observeHostInput(at("dangling"), { place }), [null, null]);
  ledger.row("a target that goes", () => {
    fs.mkdirSync(at("target"));
    const leaving = (file: string): string | null => {
      const found = place(file);
      fs.rmSync(at("target"), { force: true, recursive: true });
      return found;
    };
    assert.throws(
      () => observeHostInput(at("dangling"), { place: leaving }),
      absent,
    );
  });
  ledger.row("a target that comes", () => {
    let asked = 0;
    const coming = (file: string): string | null => {
      if (++asked === 2) fs.mkdirSync(at("target"));
      return place(file);
    };
    assert.throws(
      () => observeHostInput(at("dangling"), { place: coming }),
      absent,
    );
    assert.equal(asked, 2);
  });

  // 4. Bytes that would read as a folder, and a device.
  ledger.row("the digest of a folder", () => {
    fs.writeFileSync(at("reserved"), "ttsc:host-input:directory\0");
    assert.throws(
      () => observeHostInput(at("reserved")),
      /reserved directory digest\.$/,
    );
  });
  if (process.platform !== "win32")
    ledger.row("a device", () =>
      assert.throws(
        () => observeHostInput("/dev/null"),
        /Unsupported runtime host input kind\.$/,
      ),
    );
  ledger.throwIfFailed("a host input was observed between two states");
}
