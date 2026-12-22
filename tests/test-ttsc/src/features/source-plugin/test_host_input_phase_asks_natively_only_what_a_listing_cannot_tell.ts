import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";

type Kind = "directory" | "file" | "link" | "pipe";

const DIRECTORY = path.resolve("/authored");

/**
 * Verifies a phase takes a physical name from a directory listing only when the
 * listing decides it, and asks the filesystem for every other one.
 *
 * A listing saves one native lookup per file, but a name in another case can
 * match two entries, a letter can fold onto another letter, and an entry can
 * change its kind after it was listed. No system offers all of these at once,
 * so a real folder decided only some of them.
 *
 * 1. Resolve files and folders against one listing, among them names in another
 *    case that match one entry, two entries and a letter that folds.
 * 2. Observe a pipe and a path below it.
 * 3. Offer a batch to a phase that has observed something already.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls HostInputObservationPhase.hash, realpath and hashKnownFiles.
 * @evidence contracts/testing.md#independent-expectations The listing and the native answers are authored under different names, so each result shows where it came from; the calls are literals.
 * @evidence contracts/testing.md#distinguishing-cases One, two and folded matches, an exact entry, an unlisted one, an entry of another kind, a pipe and its descendant, and a batch before each kind of earlier observation.
 * @evidence contracts/testing.md#execution-ownership A unit that touches no file: every filesystem answer is a parameter of the phase.
 */
export function test_host_input_phase_asks_natively_only_what_a_listing_cannot_tell(): void {
  // 1. The kind a lookup finds, and the names the folder lists.
  const files = ["a.js", "b.js", "c.js"];
  const { calls, operations } = authored(
    {
      "a.js": "file",
      "b.js": "file",
      "c.js": "file",
      "gone.js": "file",
      "k.js": "file",
      lib: "directory",
      "mixed.js": "file",
      "readme.js": "file",
      sub: "directory",
      swapped: "directory",
    },
    {
      "\u212a.js": "file",
      "K.js": "file",
      Lib: "directory",
      "Mixed.js": "file",
      "README.JS": "file",
      "Readme.js": "file",
      "a.js": "file",
      "b.js": "file",
      "c.js": "file",
      sub: "directory",
      swapped: "link",
    },
  );
  const phase = HostInputObservationPhase.create(operations);
  const leaves = [...files, "gone.js", "k.js", "mixed.js", "readme.js"];
  for (const name of leaves)
    assert.notEqual(HostInputObservationPhase.hash(at(name), phase), null);
  calls.length = 0;
  const resolve = (name: string) => {
    const target = HostInputObservationPhase.realpath(at(name), phase);
    return target === null ? null : path.relative(DIRECTORY, target);
  };
  assert.deepEqual(leaves.map(resolve), [
    ...files,
    "native gone.js",
    "native k.js",
    "Mixed.js",
    "native readme.js",
  ]);
  assert.deepEqual(calls, [
    "realpath .",
    "list .",
    "realpath gone.js",
    "realpath k.js",
    "realpath readme.js",
  ]);
  calls.length = 0;
  assert.deepEqual(["sub", "lib", "swapped"].map(resolve), [
    "sub",
    "Lib",
    "native swapped",
  ]);
  assert.deepEqual(calls, [
    "lstat sub",
    "lstat lib",
    "lstat swapped",
    "realpath swapped",
  ]);

  // 2. A pipe has a place and no content, and nothing lies below it.
  const pipe = authored({ pipe: "pipe" }, {});
  const piped = HostInputObservationPhase.create(pipe.operations);
  const below = path.join(at("pipe"), "index.js");
  assert.equal(HostInputObservationPhase.hash(at("pipe"), piped), null);
  assert.equal(
    HostInputObservationPhase.realpath(at("pipe"), piped),
    at("native pipe"),
  );
  assert.equal(HostInputObservationPhase.hash(below, piped), null);
  assert.equal(HostInputObservationPhase.realpath(below, piped), null);
  assert.deepEqual(pipe.calls, ["lstat pipe", "realpath pipe"]);

  // 3. A batch answers only for a phase that has answered nothing.
  const names = Array.from({ length: 6 }, (_, index) => `m${index}.js`);
  const kinds: Record<string, Kind> = {};
  for (const name of names) kinds[name] = "file";
  const batch = (earlier: (phase: HostInputObservationPhase.Phase) => void) => {
    const { calls, operations } = authored(kinds, kinds);
    const phase = HostInputObservationPhase.create({
      ...operations,
      refusesLinks: true,
    });
    earlier(phase);
    HostInputObservationPhase.hashKnownFiles(names.map(at), phase);
    return calls;
  };
  assert.deepEqual(
    batch(() => {}),
    [
      "realpath .",
      "list .",
      ...names.map((name) => `read ${name}`),
      "realpath .",
    ],
  );
  for (const earlier of [
    (phase) => phase.lstats.set(at("m0.js"), "missing"),
    (phase) => phase.hashes.set(at("m0.js"), null),
    (phase) => phase.realpaths.set(at("m0.js"), null),
  ] satisfies ((phase: HostInputObservationPhase.Phase) => void)[])
    assert.deepEqual(batch(earlier), []);
}

function at(name: string): string {
  return path.join(DIRECTORY, name);
}

/** One folder whose lookups and listing are written separately. */
function authored(
  found: Readonly<Record<string, Kind>>,
  listed: Readonly<Record<string, Kind>>,
): {
  calls: string[];
  operations: Partial<HostInputObservationPhase.FilesystemOperations>;
} {
  const calls: string[] = [];
  const called = (operation: string, file: unknown): string => {
    const name = path.relative(DIRECTORY, String(file)) || ".";
    calls.push(`${operation} ${name}`);
    return name;
  };
  const state = (name: string, kind: Kind | undefined) => ({
    isDirectory: () => kind === "directory",
    isFile: () => kind === "file",
    isSymbolicLink: () => kind === "link",
    name,
  });
  return {
    calls,
    operations: {
      lstatSync: ((file: fs.PathLike) => {
        const name = called("lstat", file);
        assert.ok(name in found, name);
        return state(name, found[name]);
      }) as unknown as typeof fs.lstatSync,
      // Counted before it fails: the phase takes a failure for no content.
      statSync: ((file: fs.PathLike) =>
        assert.fail(`followed ${called("stat", file)}`)) as typeof fs.statSync,
      opendirSync: ((file: fs.PathLike) => {
        called("list", file);
        const entries = Object.entries(listed);
        return {
          closeSync: () => {},
          readSync: () => {
            const next = entries.shift();
            return next === undefined ? null : state(...next);
          },
        };
      }) as unknown as typeof fs.opendirSync,
      readFile: (file) => Buffer.from(called("read", file)),
      realpath: (file) => {
        const name = called("realpath", file);
        return name === "." ? DIRECTORY : at(`native ${name}`);
      },
      refusesLinks: false,
    },
  };
}
