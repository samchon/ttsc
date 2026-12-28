import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { discoverNearestProjectTsconfig } from "../../../../../packages/unplugin/src/core/discovery/discoverNearestProjectTsconfig";
import { findNearestProjectTsconfig } from "../../../../../packages/unplugin/src/core/discovery/findNearestProjectTsconfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the config of a module is the nearest `tsconfig.json` that is a
 * regular file, judged by one look at each candidate.
 *
 * A folder or a broken link of that name must not hide the config above it. A
 * second look can find another state than the first, and then the project and
 * the recorded proof of its choice contradict each other.
 *
 * 1. Search authored trees of both path grammars.
 * 2. Let a candidate change after the first look, and assert the choice, the
 *    recorded candidates and the number of looks.
 * 3. Replace a real config by a folder, by links and by a file.
 *
 * @evidence contracts/testing.md#behavioral-verification Both entries of the search run over an authored view and over real files, folders and links.
 * @evidence contracts/testing.md#independent-expectations Each row names the chosen path. TypeScript takes a regular file, and follows a link to one.
 * @evidence contracts/testing.md#distinguishing-cases A file against a folder, a refused look, an unknown kind and no config at all; a link to a file against one to a folder and a broken one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The rows with links to files need the privilege that Windows does not give, so they run on the other systems.
 */
export function test_the_nearest_regular_config_is_chosen_by_one_look(): void {
  const ledger = new TestFailureLedger();
  assertAuthoredTrees(ledger);
  assertOneLook(ledger);
  assertRealKinds(ledger);
  ledger.throwIfFailed("the nearest config");
}

function assertAuthoredTrees(ledger: TestFailureLedger): void {
  for (const [name, platform, start, entries, expected] of [
    [
      "the nearest regular file",
      "linux",
      "/repo/app/src",
      { "/repo/app/tsconfig.json": "file" },
      "/repo/app/tsconfig.json",
    ],
    [
      "a folder of that name",
      "linux",
      "/repo/app",
      { "/repo/app/tsconfig.json": "directory", "/repo/tsconfig.json": "file" },
      "/repo/tsconfig.json",
    ],
    [
      "a refused look",
      "linux",
      "/repo/app",
      { "/repo/tsconfig.json": "file" },
      "/repo/tsconfig.json",
    ],
    [
      "an unknown kind",
      "linux",
      "/repo/app",
      { "/repo/app/tsconfig.json": "unknown", "/repo/tsconfig.json": "file" },
      "/repo/tsconfig.json",
    ],
    ["no config up to the root", "linux", "/", {}, undefined],
    [
      "a Windows drive",
      "win32",
      "C:\\repo\\app",
      { "C:\\repo\\tsconfig.json": "file" },
      "C:\\repo\\tsconfig.json",
    ],
  ] as [
    string,
    NodeJS.Platform,
    string,
    Record<string, "directory" | "file" | "unknown">,
    string | undefined,
  ][])
    ledger.row(name, () =>
      assert.equal(
        findNearestProjectTsconfig(start, {
          platform,
          stat: (location) => {
            const kind = entries[location];
            if (kind === undefined) throw new Error("unavailable candidate");
            return {
              isFile: () => {
                if (kind === "unknown") throw new Error("unknown kind");
                return kind === "file";
              },
            };
          },
        }),
        expected,
      ),
    );
}

function assertOneLook(ledger: TestFailureLedger): void {
  ledger.row("a file that is none at a second look", () => {
    let looks = 0;
    assert.equal(
      findNearestProjectTsconfig("/repo/app", {
        platform: "linux",
        stat: (location) => {
          if (location !== "/repo/app/tsconfig.json")
            throw new Error("unexpected ancestor observation");
          looks += 1;
          return { isFile: () => looks === 1 };
        },
      }),
      "/repo/app/tsconfig.json",
    );
    assert.equal(looks, 1);
  });
  ledger.row("a nearer file that appears after the look", () => {
    let looks = 0;
    assert.deepEqual(
      discoverNearestProjectTsconfig("/repo/app/src", {
        platform: "linux",
        stat: (location) => {
          if (location === "/repo/app/src/tsconfig.json") {
            looks += 1;
            if (looks === 1) throw new Error("temporarily missing");
          } else if (location !== "/repo/app/tsconfig.json")
            throw new Error(`unexpected candidate ${location}`);
          return { isFile: () => true };
        },
      }),
      {
        candidates: [
          { file: "/repo/app/src/tsconfig.json", fileExists: false },
          { file: "/repo/app/tsconfig.json", fileExists: true },
        ],
        file: "/repo/app/tsconfig.json",
      },
      "the choice and its proof come from one search",
    );
    assert.equal(looks, 1);
  });
}

function assertRealKinds(ledger: TestFailureLedger): void {
  const root = TestProject.tmpdir("ttsc-nearest-config-");
  const app = path.join(root, "project", "packages", "app");
  const above = path.join(root, "project", "tsconfig.json");
  const nearest = path.join(app, "tsconfig.json");
  const folder = path.join(root, "folder");
  const file = path.join(root, "file.json");
  TestProject.writeFiles(root, {
    "file.json": "{}\n",
    "folder/kept": "",
    "project/tsconfig.json": "{}\n",
    "project/packages/app/kept": "",
  });
  const link = (target: string, type: "dir" | "file") => () =>
    fs.symlinkSync(
      target,
      nearest,
      type === "dir" && process.platform === "win32" ? "junction" : type,
    );
  for (const [name, place, expected] of [
    ["a real folder", () => fs.mkdirSync(nearest), above],
    ["a link to a folder", link(folder, "dir"), above],
    ["a real file", () => fs.writeFileSync(nearest, "{}\n"), nearest],
    ...(process.platform === "win32"
      ? []
      : ([
          ["a link to a file", link(file, "file"), nearest],
          ["a broken link", link(path.join(root, "gone"), "file"), above],
        ] as const)),
  ] as const)
    ledger.row(name, () => {
      place();
      try {
        assert.equal(findNearestProjectTsconfig(app), expected);
      } finally {
        fs.rmSync(nearest, { recursive: true });
      }
    });
}
