import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ExperimentCommands } from "../../../../../experimental/shared/src/ExperimentCommands.ts";
import { ExperimentTarballs } from "../../../../../experimental/shared/src/ExperimentTarballs.ts";

/**
 * Verifies how the packed-package experiments pack and install (#4017).
 *
 * Each experiment had its own copy of these steps. Only one of them repeated a
 * failed download five times, so the other failed on a short outage of the
 * registry.
 *
 * 1. Pack two packages of an authored checkout that holds their old tarballs.
 * 2. Pack one whose command leaves no tarball, and one without a summary.
 * 3. Install both tarballs beside a range of the registry.
 * 4. Install a tarball that nobody packed.
 *
 * @evidence contracts/testing.md#behavioral-verification Both experiments pack and install through these methods. The authored start does to the disk what `pnpm pack` does.
 * @evidence contracts/testing.md#independent-expectations The issue states the five downloads, and the authored command lines are literal.
 * @evidence contracts/testing.md#distinguishing-cases An old tarball must be gone before the first command, or a failed pack passes with it. The caret of a range needs its quotes under cmd.exe, and so does a checkout whose path holds a space.
 * @evidence contracts/testing.md#execution-ownership The checkout lies in the folder of the case, and no process starts.
 */
export function test_experiments_pack_and_install_by_one_rule(): void {
  const failures = new TestFailureLedger();
  const experiment = (
    pack: (file: string) => string = (file) => {
      fs.writeFileSync(file, "new");
      return JSON.stringify({ files: [{}, {}] });
    },
  ) => {
    const root = path.join(TestProject.tmpdir("experiment-"), "a checkout");
    const directory = path.join(root, "experimental", "tarballs");
    const file = (name: string) => path.join(directory, `${name}.tgz`);
    fs.mkdirSync(directory, { recursive: true });
    for (const name of ["ttsc", "lint"]) {
      fs.mkdirSync(path.join(root, "packages", name), { recursive: true });
      fs.writeFileSync(file(name), "old");
    }
    const lines: { line: string; cwd: unknown; tarballs: string[] }[] = [];
    const log: string[] = [];
    const tarballs = new ExperimentTarballs(
      root,
      new ExperimentCommands(
        {},
        {
          environment: {},
          print: (_stream, text) => {
            log.push(text);
          },
          start: (line, _args, { cwd }) => {
            lines.push({ line, cwd, tarballs: fs.readdirSync(directory) });
            const output = /--out "(.+)"$/.exec(line)?.[1];
            return {
              pid: 1,
              output: [],
              stdout: output === undefined ? "" : pack(output),
              stderr: "",
              status: 0,
              signal: null,
            };
          },
        },
      ),
    );
    return { file, lines, log, root, tarballs };
  };

  for (const build of [true, false])
    failures.row(`pack ${build ? "after" : "without"} a build`, () => {
      const { file, lines, log, root, tarballs } = experiment();
      tarballs.pack(["ttsc", "lint"], build);
      const packed = (name: string, before: string[]) => ({
        line: `pnpm pack --json --out "${file(name)}"`,
        cwd: path.join(root, "packages", name),
        tarballs: before,
      });
      assert.deepEqual(lines, [
        ...(build
          ? [
              {
                line: "pnpm run build",
                cwd: root,
                tarballs: ["lint.tgz", "ttsc.tgz"],
              },
            ]
          : []),
        packed("ttsc", []),
        packed("lint", ["ttsc.tgz"]),
      ]);
      const place = path.join("experimental", "tarballs", "ttsc.tgz");
      assert.ok(log.includes(`packed ttsc -> ${place} (2 files)\n`));
    });

  failures.row("a pack that leaves no tarball", () =>
    assert.throws(
      () => experiment(() => "{}").tarballs.pack(["ttsc"], false),
      /ttsc\.tgz must exist/,
    ),
  );
  failures.row("a pack without a summary", () =>
    assert.throws(
      () => experiment(() => "packed").tarballs.pack(["ttsc"], false),
      /ttsc package pack summary must be JSON/,
    ),
  );
  failures.row("a package that does not exist", () => {
    const { lines, tarballs } = experiment();
    assert.throws(
      () => tarballs.pack(["none"], false),
      /none package must exist/,
    );
    assert.deepEqual(lines, []);
  });

  failures.row("install", () => {
    const { file, lines, tarballs } = experiment();
    tarballs.install("/consumer", ["typescript@^7.0.2"], ["ttsc", "lint"]);
    assert.deepEqual(
      lines.map(({ line, cwd }) => ({ line, cwd })),
      [
        {
          line: [
            "npm install --ignore-scripts --no-audit --no-fund",
            "--fetch-retries=5",
            "--fetch-retry-mintimeout=10000",
            "--fetch-retry-maxtimeout=60000",
            '"typescript@^7.0.2"',
            `"${file("ttsc")}"`,
            `"${file("lint")}"`,
          ].join(" "),
          cwd: "/consumer",
        },
      ],
    );
  });
  failures.row("install a tarball that nobody packed", () => {
    const { lines, tarballs } = experiment();
    assert.throws(
      () => tarballs.install("/consumer", [], ["none"]),
      /none\.tgz must exist/,
    );
    assert.deepEqual(lines, []);
  });
  failures.throwIfFailed("an experiment packs or installs in another way");
}
