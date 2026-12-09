import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies witness checks with no reading between them share one native
 * observation of each input, and an input changed between loads still reads Go
 * again.
 *
 * A warm selection validates the recorded environment reading, the recorded
 * workspace environment and the recorded selection; a warm build validates its
 * key, its workspace key and its cache hit. Each check observed every witnessed
 * path again, GOROOT's thousands of files included, though nothing was read
 * between them.
 *
 * 1. Select a plugin module cold, corrupt its recorded package name, then select
 *    again and count the native observations its witness checks took.
 * 2. Build the plugin, build it again from the cache, and count the observations
 *    of the checks after its key.
 * 3. Write the Go environment file, then select again.
 *
 * @evidence contracts/testing.md#behavioral-verification A source actor runs the production NativeSourcePackages.ownPackages and buildSourcePlugin with the real Go toolchain and a real answer store under the product's private trace, which reports the native observations each held witness check took.
 * @evidence contracts/testing.md#independent-expectations The selection's bound is the number of distinct inputs the records on disk witness, and a check that follows another with no reading between them takes no observation of its own; the corrupted name can only come from the record, and the tagged file only from Go reading the edited environment file.
 * @evidence contracts/testing.md#distinguishing-cases A warm selection that observed each input once per check exceeds the distinct-input bound, and a cache hit that observed again reports the toolchain's inputs; an unchanged warm selection reuses the record while an edited environment file reads Go again.
 * @evidence contracts/testing.md#execution-ownership The named unit starts one Node source actor with a call-local trace directory below its own temporary root; one trivial plugin is compiled into a cache below the root, every Go process is joined by the synchronous selection or build and the root is removed afterward.
 */
export function test_witness_checks_share_observations_until_a_reading(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-selection-observations-"),
  );
  try {
    const trace = path.join(root, "trace");
    fs.mkdirSync(trace);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        new URL(
          "../../../../../config/register-unit-loader.mjs",
          import.meta.url,
        ).href,
        fileURLToPath(
          new URL(
            "../../internal/witness-observation-actor.ts",
            import.meta.url,
          ),
        ),
        root,
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, NODE_OPTIONS: undefined, TTSC_E2E_TRACE: trace },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1)!) as {
      cold: { name: string; files: string[] };
      warm: { name: string; observed: number; keys: number };
      rebuilt: Record<string, number>;
      edited: { name: string; files: string[] };
    };
    assert.deepEqual(report.cold, { name: "main", files: ["main.go"] });
    assert.equal(
      report.warm.name,
      "recorded",
      "the warm selection is recalled",
    );
    assert.ok(report.warm.keys > 0, "the records witness their inputs");
    assert.ok(
      report.warm.observed <= report.warm.keys,
      `${report.warm.observed} observations of ${report.warm.keys} witnessed inputs`,
    );
    assert.ok(
      report.rebuilt["key-created"]! > 0,
      "the key's check observes the toolchain after its reading",
    );
    for (const check of ["workspace-key-created", "cache-hit"])
      assert.equal(
        report.rebuilt[check] ?? 0,
        0,
        `${check} shares the observations taken since the key's reading`,
      );
    assert.deepEqual(report.edited, {
      name: "main",
      files: ["main.go", "tagged.go"],
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
}
