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
 * 1. Write a source and observe its device and stamps. Witness it against a later
 *    reference, an earlier one, and none for its device.
 * 2. Order the listing of its directory against the same three.
 * 3. Reach old files through links older and newer than the reference: pointing a
 *    link elsewhere leaves its target's stamps old, so only the link's own show
 *    that the compile read another file (samchon/ttsc#2807).
 * 4. Rename an old folder into place above an input (samchon/ttsc#2818), alone and
 *    with an entry added to it afterwards, which hides its own unmoved
 *    modification time. Add an entry to another folder, which stays recordable.
 *    Add one to a folder and to its parent, or put another folder there, during
 *    the compile, after it, and while the input is read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session stats and reads a real file; the returned hash and the thrown refusal and its reason are observed directly.
 * @evidence contracts/testing.md#independent-expectations The references are derived from the file's own device and modification stamp, so each expectation follows from ordering alone.
 * @evidence contracts/testing.md#distinguishing-cases A reference after the stamps, one before them, a map without the file's device, an unstamped session and an absent input separate admission from each refusal; each link place and a renamed folder, with and without a new entry, are admitted before the move and refused after, beside a folder that gains an entry and stays admitted. The same two entries are admitted after the compile and refused during it.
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
    ordersEveryPath(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Every place a link or a renamed folder can stand on the way to an input:
 * ordered while it is older than the reference, refused once it moved, whether
 * the session reads the input before the move or after it. A folder that only
 * gains an entry stays ordered.
 */
function ordersEveryPath(temporary: string): void {
  const root = fs.realpathSync.native(temporary);
  const at = (...names: string[]): string => path.join(root, ...names);
  for (const file of [
    "old/main.ts",
    "old/peer/main.ts",
    "new/main.ts",
    "holder/plain/main.ts",
    "package/lib/src/main.ts",
    "package/staged/src/main.ts",
  ]) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), `export const file = "${file}";\n`);
  }
  fs.mkdirSync(at("old/sub"));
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

  const point =
    (name: string, target = "new"): (() => void) =>
    () => {
      unlink(name);
      link(name, at(target));
    };
  const replace = (): void => {
    fs.renameSync(at("package/lib"), at("package/earlier"));
    fs.renameSync(at("package/staged"), at("package/lib"));
  };
  const restore = (): void => {
    fs.renameSync(at("package/lib"), at("package/staged"));
    fs.renameSync(at("package/earlier"), at("package/lib"));
    fs.writeFileSync(at("package/lib/run.log"), "");
  };
  let added = 0;
  const add = (): void =>
    fs.writeFileSync(at("holder/plain", `${added++}.log`), "");

  const places: [
    place: string,
    read: string,
    change: () => void,
    outcome: "moved" | "ordered",
    listed?: boolean,
  ][] = [
    [
      "a folder link above the input",
      at("folder/main.ts"),
      point("folder"),
      "moved",
    ],
    [
      "the second link of a chain",
      at("outer/main.ts"),
      point("inner"),
      "moved",
    ],
    ["the first link of a chain", at("outer/main.ts"), point("outer"), "moved"],
    [
      "a link below another link",
      at("above/deep/main.ts"),
      point("holder/deep"),
      "moved",
    ],
    ["a listed folder", at("listed"), point("listed"), "moved", true],
    [
      "a folder renamed into place",
      at("package/lib/src/main.ts"),
      replace,
      "moved",
    ],
    [
      "a renamed folder that gained an entry",
      at("package/lib/src/main.ts"),
      restore,
      "moved",
    ],
    [
      "a folder that gained an entry",
      at("holder/plain/main.ts"),
      add,
      "ordered",
    ],
    // The temporary folder's own spelling, which macOS reaches through a link
    // on another device.
    [
      "the system's own link",
      path.join(temporary, "holder/plain/main.ts"),
      add,
      "ordered",
    ],
  ];
  // Creating these links needs a privilege on Windows.
  if (process.platform !== "win32") {
    link("file.ts", at("old/main.ts"));
    link("near", at("old/sub"));
    link("old/sub/relative", "../peer");
    places.push(
      [
        "the input itself",
        at("file.ts"),
        point("file.ts", "new/main.ts"),
        "moved",
      ],
      [
        "a relative link",
        at("near/relative/main.ts"),
        point("old/sub/relative"),
        "moved",
      ],
    );
  }

  const device = fs.statSync(root, { bigint: true }).dev;
  for (const [place, read, change, outcome, listed] of places) {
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
        session.settlePaths();
      } catch (error) {
        assert.ok(error instanceof RuntimeInputContents.UnsettledInput, place);
        return error.unreferenced ? "unreferenced" : "moved";
      }
      return "ordered";
    };
    assert.deepEqual(
      [settle(), settle(change), settle()],
      ["ordered", outcome, outcome],
      place,
    );
  }

  // The program writes once the compile has ended, and only what the compile
  // left in place tells its entries from a rename.
  const entries = (): void => {
    add();
    fs.writeFileSync(at("holder", `${added++}.log`), "");
  };
  // The files of the other folder are as old as the input.
  fs.cpSync(at("holder/plain"), at("holder/twin"), { recursive: true });
  const swap = (): void => {
    fs.renameSync(at("holder/plain"), at("holder/away"));
    fs.renameSync(at("holder/twin"), at("holder/plain"));
  };
  const back = (): void => {
    fs.renameSync(at("holder/plain"), at("holder/twin"));
    fs.renameSync(at("holder/away"), at("holder/plain"));
  };
  const input = at("holder/plain/main.ts");
  const moments: Record<
    string,
    {
      compiling?: () => void;
      started?: () => void;
      reading?: () => void;
      /** Whether the end of the compile told nothing. */
      unknown?: boolean;
      /** Whether the caller's listings read the same again. */
      relisted?: boolean;
      outcome: "moved" | "ordered";
    }
  > = {
    "entries of the program": { started: entries, outcome: "ordered" },
    "entries while the input is read": { reading: entries, outcome: "ordered" },
    "entries nobody told apart": {
      started: entries,
      unknown: true,
      outcome: "moved",
    },
    "entries during the compile": { compiling: entries, outcome: "moved" },
    "entries and another listing": {
      started: entries,
      relisted: false,
      outcome: "moved",
    },
    "another folder for the reading": {
      started: swap,
      reading: back,
      outcome: "moved",
    },
    "another folder since": { started: swap, outcome: "moved" },
  };
  for (const [moment, row] of Object.entries(moments)) {
    const stamped = new Map([[device, nextFilesystemTick()]]);
    row.compiling?.();
    const inPlace = RuntimeInputContents.foldersInPlace(
      [input, at("gone/main.ts")],
      stamped,
    );
    row.started?.();
    const session = RuntimeInputContents.open(
      at("tsconfig.json"),
      undefined,
      undefined,
      stamped,
      undefined,
      row.unknown ? undefined : inPlace,
    );
    assert.notEqual(session.observe([input])[0]![2], null, moment);
    row.reading?.();
    const settled = (): void => session.settlePaths(() => row.relisted ?? true);
    if (row.outcome === "ordered") assert.doesNotThrow(settled, moment);
    else assert.throws(settled, RuntimeInputContents.UnsettledInput, moment);
  }
}
