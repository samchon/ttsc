import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a stamped content session hashes only inputs whose stamps end before
 * the clock reference minted ahead of a compile.
 *
 * The runtime hashes the files a compile read after that compile, from its own
 * resolution trace (samchon/ttsc#1859). A file saved during the compile would
 * pair its new hash with the old output, so the session refuses any input it
 * cannot order before the reference, and says whether the reason is a moved
 * stamp or a device without a reference, which sends later builds of the same
 * request to trace before compiling.
 *
 * 1. Write a source and observe its device and stamps.
 * 2. Witness it against a later reference, an earlier one, and none for its
 *    device.
 * 3. Order the listing of its directory against the same three.
 * 4. Reach old files through links older and newer than the reference: pointing
 *    a link elsewhere leaves its target's stamps old, so only the link's own
 *    show that the compile read another file (samchon/ttsc#2807).
 *
 * @evidence contracts/testing.md#behavioral-verification The production session stats and reads a real file; the returned hash and the thrown refusal and its reason are observed directly.
 * @evidence contracts/testing.md#independent-expectations The references are derived from the file's own device and modification stamp, so each expectation follows from ordering alone.
 * @evidence contracts/testing.md#distinguishing-cases A reference after the stamps, one before them, a map without the file's device, an unstamped session and an absent input separate admission from each refusal; each link place is admitted before it moves and refused after, beside an unlinked input that stays admitted.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; the test owns its temporary file and removes it in finally.
 */
export function test_runtimeinputcontents_refuses_inputs_the_clock_cannot_order(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-stamped-"));
  try {
    const source = path.join(root, "main.ts");
    fs.writeFileSync(source, "export const value = 1;\n");
    const stats = fs.statSync(source, { bigint: true });
    const newest =
      stats.mtimeNs > stats.ctimeNs ? stats.mtimeNs : stats.ctimeNs;
    const witness = (stamped: boolean | ReadonlyMap<bigint, bigint>) => {
      const session = RuntimeInputContents.open(
        path.join(root, "tsconfig.json"),
        undefined,
        undefined,
        stamped,
      );
      try {
        return session.observe([source, path.join(root, "absent.ts")]);
      } finally {
        session.close();
      }
    };
    const refusal = (
      stamped: ReadonlyMap<bigint, bigint>,
    ): RuntimeInputContents.UnsettledInput => {
      try {
        witness(stamped);
      } catch (error) {
        assert.ok(error instanceof RuntimeInputContents.UnsettledInput);
        return error;
      }
      throw new Error("the session admitted an unordered input");
    };

    const later = witness(new Map([[stats.dev, newest + 1n]]));
    assert.equal(later[0]![1] !== null && later[0]![2] !== null, true);
    assert.deepEqual(later[1], [path.join(root, "absent.ts"), null, null]);
    assert.deepEqual(witness(false)[0], later[0], "unstamped reads the same");

    assert.equal(
      refusal(new Map([[stats.dev, stats.mtimeNs]])).unreferenced,
      false,
      "an input changed at or after the reference moved",
    );
    assert.equal(
      refusal(new Map()).unreferenced,
      true,
      "a device without a reference can never be ordered",
    );

    // A listing is ordered by the stamps of its directory.
    const listed = fs.statSync(root, { bigint: true });
    const settle = (
      stamped: false | ReadonlyMap<bigint, bigint>,
      directory: string = root,
    ): unknown => {
      try {
        RuntimeInputContents.open(
          path.join(root, "tsconfig.json"),
          undefined,
          undefined,
          stamped,
        ).settleDirectory(directory);
      } catch (error) {
        assert.ok(error instanceof RuntimeInputContents.UnsettledInput);
        return error.unreferenced;
      }
      return "ordered";
    };
    const after =
      (listed.mtimeNs > listed.ctimeNs ? listed.mtimeNs : listed.ctimeNs) + 1n;
    assert.deepEqual(
      [
        settle(new Map([[listed.dev, after]])),
        settle(new Map([[listed.dev, listed.mtimeNs]])),
        settle(new Map()),
        settle(false),
        settle(new Map(), path.join(root, "absent")),
      ],
      ["ordered", false, true, "ordered", "ordered"],
    );
    ordersEveryLink(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Every place a link can stand on the way to an input: ordered while it is
 * older than the reference, refused once it moved, whether the session reads
 * the input before the move or after it.
 */
function ordersEveryLink(temporary: string): void {
  const root = fs.realpathSync.native(temporary);
  const at = (...names: string[]): string => path.join(root, ...names);
  for (const file of ["old/main.ts", "old/peer/main.ts", "new/main.ts"]) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), `export const file = "${file}";\n`);
  }
  fs.mkdirSync(at("old/sub"));
  fs.mkdirSync(at("holder"));
  const link = (name: string, target: string): void =>
    fs.symlinkSync(target, at(name), "junction");
  const unlink = (name: string): void =>
    process.platform === "win32"
      ? fs.rmdirSync(at(name))
      : fs.unlinkSync(at(name));
  link("folder", at("old"));
  link("inner", at("old"));
  link("outer", at("inner"));
  link("holder/deep", at("old"));
  link("above", at("holder"));
  link("listed", at("old"));

  const places: [
    place: string,
    moved: string | undefined,
    read: string,
    listed?: boolean,
  ][] = [
    ["a folder link above the input", "folder", at("folder/main.ts")],
    ["the second link of a chain", "inner", at("outer/main.ts")],
    ["the first link of a chain", "outer", at("outer/main.ts")],
    ["a link below another link", "holder/deep", at("above/deep/main.ts")],
    ["a listed folder", "listed", at("listed"), true],
    ["no link at all", undefined, at("old/main.ts")],
    // The temporary folder's own spelling, which macOS reaches through a link
    // on another device.
    ["the system's own link", undefined, path.join(temporary, "old/main.ts")],
  ];
  // Creating these links needs a privilege on Windows.
  if (process.platform !== "win32") {
    link("file.ts", at("old/main.ts"));
    link("near", at("old/sub"));
    link("old/sub/relative", "../peer");
    places.push(
      ["the input itself", "file.ts", at("file.ts")],
      ["a relative link", "old/sub/relative", at("near/relative/main.ts")],
    );
  }

  const device = fs.statSync(root, { bigint: true }).dev;
  for (const [place, moved, read, listed] of places) {
    const stamped = new Map([[device, nextFilesystemTick()]]);
    const settle = (between?: () => void): string => {
      const session = RuntimeInputContents.open(
        at("tsconfig.json"),
        undefined,
        undefined,
        stamped,
      );
      if (listed === true) session.settleDirectory(read);
      else assert.notEqual(session.observe([read])[0]![2], null, place);
      between?.();
      try {
        session.settleLinks();
      } catch (error) {
        assert.ok(error instanceof RuntimeInputContents.UnsettledInput, place);
        return error.unreferenced ? "unreferenced" : "moved";
      }
      return "ordered";
    };
    const move = (): void => {
      if (moved === undefined) return;
      unlink(moved);
      link(moved, moved === "file.ts" ? at("new/main.ts") : at("new"));
    };
    const expected = moved === undefined ? "ordered" : "moved";
    assert.deepEqual(
      [settle(), settle(move), settle()],
      ["ordered", expected, expected],
      place,
    );
  }
}
