import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";

/**
 * Verifies that the pretrace marker reaches a runtime build store no build has
 * created yet, under the guard publication uses.
 *
 * A build whose input lies on a device without a clock reference leaves a
 * marker so the next build of the same identity traces before compiling. The
 * marker went to the store's `runtime-builds` directory, which exists only
 * after a first publication, and its failed write was swallowed: every later
 * build missed, rebuilt and recorded nothing.
 *
 * 1. Mark an absent store: the store and an empty marker are created, and a second
 *    mark keeps the existing marker.
 * 2. Prepare a store under a guard that admits it, one that refuses it and one
 *    that is a link, and observe the guard's argument and each answer.
 * 3. In a child with cache explanation on, mark a refused and a linked store:
 *    neither is written, and each refusal is reported with its reason.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production markPretrace and prepareDirectory on owned stores and asserts the created entries, the answers and, through a child's stderr, the reported explanation.
 * @evidence contracts/testing.md#independent-expectations The documented store layout, the fixture's own guard and link, and the explanation's documented `not-recorded` outcome and reason codes define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases An absent store, an existing marker, an admitted, a refused and a linked store. Whether a later build records and reuses through the marker is owned by the real cross-device run this change was verified with.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process and in one child through the unit loader on its own temporary tree, removing its link before cleanup.
 */
export function test_runtimebuildcache_marks_pretrace_in_a_store_no_build_created(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-pretrace-marker-")),
  );
  const links: string[] = [];
  try {
    const project = path.join(root, "tsconfig.json");
    const store = path.join(root, "cache", "runtime-builds");
    const marker = path.join(store, "pretrace-identity");
    RuntimeBuildCache.markPretrace(marker, undefined, project);
    assert.equal(fs.lstatSync(store).isDirectory(), true);
    assert.equal(fs.readFileSync(marker, "utf8"), "");
    RuntimeBuildCache.markPretrace(marker, undefined, project);
    assert.deepEqual(fs.readdirSync(store), ["pretrace-identity"]);

    const asked: string[] = [];
    const admitted = path.join(root, "admitted", "runtime-builds");
    assert.equal(
      RuntimeBuildCache.prepareDirectory(admitted, (directory) => {
        asked.push(directory);
        return true;
      }),
      "ready",
    );
    assert.deepEqual(asked, [admitted]);
    assert.equal(fs.lstatSync(admitted).isDirectory(), true);
    const refused = path.join(root, "refused", "runtime-builds");
    assert.equal(
      RuntimeBuildCache.prepareDirectory(refused, () => false),
      "refused",
    );
    assert.equal(fs.existsSync(path.dirname(refused)), false);
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    const linked = path.join(root, "linked");
    fs.symlinkSync(target, linked, "junction");
    links.push(linked);
    assert.equal(RuntimeBuildCache.prepareDirectory(linked), "aliased");

    const source = fileURLToPath(
      new URL(
        "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache.ts",
        import.meta.url,
      ),
    );
    const loader = new URL(
      "../../../../../config/register-unit-loader.mjs",
      import.meta.url,
    ).href;
    const run = childProcess.spawnSync(
      process.execPath,
      [
        "--import",
        loader,
        "-e",
        [
          `const { RuntimeBuildCache } = require(${JSON.stringify(source)});`,
          `RuntimeBuildCache.markPretrace(${JSON.stringify(path.join(refused, "pretrace-identity"))}, () => false, ${JSON.stringify(project)});`,
          `RuntimeBuildCache.markPretrace(${JSON.stringify(path.join(linked, "pretrace-identity"))}, undefined, ${JSON.stringify(project)});`,
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TTSC_EXPLAIN_CACHE: "1" },
        timeout: 120_000,
        windowsHide: true,
      },
    );
    assert.equal(run.status, 0, run.stderr);
    const reasons = run.stderr
      .split("\n")
      .filter((line) => line.startsWith("ttsx cache: "))
      .map(
        (line) =>
          JSON.parse(line.slice("ttsx cache: ".length)) as {
            outcome: string;
            reason: string;
            project: string;
          },
      );
    assert.deepEqual(reasons, [
      {
        outcome: "not-recorded",
        reason: "pretrace-marker-refused",
        project,
      },
      {
        outcome: "not-recorded",
        reason: "aliased-cache-directory",
        project,
      },
    ]);
    assert.equal(fs.existsSync(path.dirname(refused)), false);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    for (const link of links) {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
