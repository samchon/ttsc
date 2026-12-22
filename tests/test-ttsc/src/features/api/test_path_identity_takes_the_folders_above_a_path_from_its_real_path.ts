import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a path identity is the same whether its folders are asked for or
 * taken from the real path of an entry below them (samchon/ttsc#2824).
 *
 * A real path equal to its question answers every folder above it. Taken from
 * any other answer, a link would become its own target.
 *
 * 1. Lay out a folder, a link to it, a link to a folder inside it and a link that
 *    lies inside it.
 * 2. Ask for entries, folders, links and missing paths, starting with each of them
 *    in turn, and compare with a context that asks the disk every time.
 *
 * @evidence contracts/testing.md#behavioral-verification Production contexts resolve real entries, links and missing paths.
 * @evidence contracts/testing.md#independent-expectations The compared context is given Node's own realpath, whose every question reaches the disk, and the targets of the links are also written out.
 * @evidence contracts/testing.md#distinguishing-cases Every path is once the first question, so a folder is asked before and after an entry below it, by its own path and through each link.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary tree and starts no process.
 */
export function test_path_identity_takes_the_folders_above_a_path_from_its_real_path(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-path-identity-"),
  );
  TestProject.writeFiles(root, {
    "real/deep/file.ts": "",
    "real/file.ts": "",
    "beside/file.ts": "",
  });
  const at = (name: string): string => path.join(root, ...name.split("/"));
  for (const [link, target] of [
    ["link", "real"],
    ["beside/inner", "real/deep"],
    ["real/deep/out", "beside"],
  ] as const)
    fs.symlinkSync(at(target), at(link), "junction");

  /** Each question, and the entry it leads to. */
  const targets: Record<string, string> = {
    "real/deep/file.ts": "real/deep/file.ts",
    "real/deep": "real/deep",
    real: "real",
    "link/deep/file.ts": "real/deep/file.ts",
    "link/deep": "real/deep",
    link: "real",
    "beside/inner/file.ts": "real/deep/file.ts",
    "beside/inner": "real/deep",
    beside: "beside",
    "link/deep/out/inner/out/file.ts": "beside/file.ts",
    "real/deep/out": "beside",
    "link/file.ts": "real/file.ts",
  };
  const missing = ["real/absent/file.ts", "link/absent", "beside/inner/absent"];
  const questions = [...Object.keys(targets), ...missing];
  for (const first of questions.keys()) {
    const taken = createFilesystemPathIdentityContext();
    const asked = createFilesystemPathIdentityContext({
      realpath: (location) => fs.realpathSync.native(location),
    });
    for (const name of [
      ...questions.slice(first),
      ...questions.slice(0, first),
    ]) {
      const story = `${name}, after ${questions[first]}`;
      const identity = taken.resolve(at(name));
      assert.deepEqual(identity, asked.resolve(at(name)), story);
      assert.equal(
        taken.lexicalKey(at(name)),
        asked.lexicalKey(at(name)),
        story,
      );
      if (name in targets)
        assert.equal(identity.path, at(targets[name]!), story);
    }
  }
}
