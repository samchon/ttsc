import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { sameFile } from "../../../../../packages/metro/src/core/sameFile";

/**
 * Verifies `sameFile` compares two files by two stats.
 *
 * `withTtsc` asks it whether a config already names this package's transformer.
 * It resolved the identity of both paths directory by directory, which took 0.6
 * ms of each Metro start (samchon/ttsc#2899).
 *
 * 1. Compare a file with itself, with a hard link, through a linked directory,
 *    with a copy of its text and with an absent file.
 * 2. Count the stats of each comparison.
 * 3. Report no file number, as some file systems do, and compare again.
 *
 * @evidence contracts/testing.md#behavioral-verification sameFile accepts the same path, a hard link and a path through a linked directory, and refuses an equal copy, an absent file and an unreadable one, with at most one stat for each path.
 * @evidence contracts/testing.md#independent-expectations The case creates the links and copies itself, so which paths lead to one file is known from the layout. The counts are the number of paths that must be read.
 * @evidence contracts/testing.md#distinguishing-cases A copy with the same text separates identity from content, a hard link separates it from the physical path, and files without a number separate the fallback. The chaining case owns which transformers withTtsc adopts.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls sameFile from packages/metro source on files of a temporary directory; no process or Metro host starts.
 */
export const test_same_file_sees_through_links_without_walking_the_path =
  (): void => {
    const root = TestProject.tmpdir("ttsc-metro-same-file-");
    const place = (name: string): string => path.join(root, name);
    fs.mkdirSync(place("lib"));
    const file = place("lib/transformer.js");
    fs.writeFileSync(file, "module.exports = {};\n");
    fs.copyFileSync(file, place("lib/copy.js"));
    fs.linkSync(file, place("lib/hard.js"));
    fs.symlinkSync(place("lib"), place("linked"), "junction");

    const cases = [
      { other: file, same: true, stats: 0, numberless: true },
      // pnpm links one stored file into every project.
      { other: place("lib/hard.js"), same: true, stats: 2, numberless: false },
      {
        other: place("linked/transformer.js"),
        same: true,
        stats: 2,
        numberless: true,
      },
      { other: place("lib/copy.js"), same: false, stats: 2, numberless: false },
      { other: place("lib/gone.js"), same: false, stats: 1, numberless: false },
    ];
    for (const { other, same, stats, numberless } of cases) {
      const read: string[] = [];
      const answer = sameFile(other, file, (location) => {
        read.push(location);
        return fs.statSync(location, { bigint: true, throwIfNoEntry: false });
      });
      assert.equal(answer, same, other);
      assert.equal(read.length, stats, other);
      assert.equal(sameFile(other, file), same, other);
      // Without a number only the physical path tells.
      assert.equal(
        sameFile(other, file, (location) =>
          fs.existsSync(location) ? { dev: 1n, ino: 0n } : undefined,
        ),
        numberless,
        other,
      );
    }
    assert.equal(
      sameFile(place("lib/hard.js"), file, () => {
        throw new Error("EACCES");
      }),
      false,
      "an unreadable file is not taken for another one",
    );
  };
