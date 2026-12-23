import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a guard retired after enumeration is absent rather than malformed.
 *
 * A normal owner can remove its guard while another task reads the listing.
 * Remaining ownership and genuine read failures must still block reclamation.
 *
 * 1. Certify a never-started boundary exactly when its listed guard is read.
 *    Observe absence through admission, protection, generations and
 *    diagnostics.
 * 2. Preserve an independent pending guard and refuse a read error that stays.
 * 3. Answer the readings of one guard as they fall into its creation and its
 *    removal: empty, refused as Windows does, then complete or gone. One that
 *    stays is waited for once, and not at all when it is an hour old.
 * 4. Let a waiter look at the guard during its removal, and require that it adopts
 *    the published binary instead of refusing the key.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls maintained guard observers over real metadata; task-local read operations settle the original never-started boundary between actual enumeration and the original filesystem read, producing a real ENOENT. Independent pending ownership and an authored EACCES remain protected.
 * @evidence contracts/testing.md#independent-expectations Explicit absent, pending and unreadable states prescribe admission, generation sets and diagnostics without reproducing JSON validation or filename hashing.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts a removed final guard with a removed guard beside an independent live generation; permission refusal remains malformed protection rather than absence. Existing protocol units retain malformed-JSON controls and the worker unit owns actual native-close coverage. A refusal or an empty text that passes contrasts with one that stays for every reading, and with a failure or text no transition explains.
 * @evidence contracts/testing.md#execution-ownership One portable source unit owns real temporary guard directories and task-local IO ports without replacing filesystem methods. Original scope settlement removes each guard before cleanup. No native command starts; not-started certification claims no process join or actual OS permission refusal.
 */
export function test_sourcenativeretirement_guard_scan_tolerates_certified_removal(): void {
  const root = TestProject.tmpdir("ttsc-retirement-guard-read-");
  const failures: unknown[] = [];
  const cases: {
    name: string;
    pending?: boolean;
    unreadable?: boolean;
    observe: (directory: string) => void;
  }[] = [
    {
      name: "admission",
      observe: (directory) => SourceNativeRetirement.assertAvailable(directory),
    },
    {
      name: "protection",
      observe: (directory) =>
        assert.equal(SourceNativeRetirement.isProtected(directory), false),
    },
    {
      name: "generations",
      observe: (directory) =>
        assert.deepEqual(
          SourceNativeRetirement.protectedGenerations(directory),
          new Set(),
        ),
    },
    {
      name: "diagnostic",
      observe: (directory) =>
        assert.equal(
          SourceNativeRetirement.describeProtection(directory),
          undefined,
        ),
    },
    {
      name: "release",
      observe: (directory) =>
        SourceNativeRetirement.assertReleasable(directory),
    },
    {
      name: "remaining-generation",
      pending: true,
      observe: (directory) => {
        assert.deepEqual(
          SourceNativeRetirement.protectedGenerations(directory),
          new Set(["live"]),
        );
        SourceNativeRetirement.assertAvailable(directory);
        assert.equal(SourceNativeRetirement.isProtected(directory), true);
        assert.throws(
          () => SourceNativeRetirement.assertReleasable(directory),
          /protected|retirement/,
        );
      },
    },
    {
      name: "unreadable",
      unreadable: true,
      observe: (directory) => {
        assert.throws(
          () => SourceNativeRetirement.assertAvailable(directory),
          /quarantined/,
        );
        assert.equal(SourceNativeRetirement.isProtected(directory), true);
        assert.equal(
          SourceNativeRetirement.protectedGenerations(directory),
          undefined,
        );
      },
    },
  ];
  try {
    for (const test of cases) {
      const directory = path.join(root, test.name);
      fs.mkdirSync(directory);
      const retiring = SourceNativeRetirement.createScope("retiring");
      const live = SourceNativeRetirement.createScope("live");
      const observer = SourceNativeRetirement.createScope("observer");
      const begin = (scope: SourceNativeRetirement.Scope, generation: string) =>
        SourceNativeRetirement.run(scope, () => {
          SourceNativeRetirement.register({
            fenceRoot: directory,
            retainedPaths: [directory],
            generation,
          });
          SourceNativeRetirement.begin("boundary");
        });
      const settle = (scope: SourceNativeRetirement.Scope) =>
        SourceNativeRetirement.run(scope, () =>
          SourceNativeRetirement.settle("boundary", "not-started"),
        );
      begin(retiring, "retired");
      const guards = path.join(directory, ".ttsc-native-retirements");
      const file = path.join(guards, fs.readdirSync(guards)[0]!);
      if (test.pending) begin(live, "live");
      let reached = false;
      observer.guardFileOperations = {
        ...fs,
        pause: () => undefined,
        readFileSync: (input, encoding) => {
          if (input === file) {
            reached = true;
            if (test.unreadable)
              throw Object.assign(new Error("authored metadata read refusal"), {
                code: "EACCES",
              });
            settle(retiring);
          }
          return fs.readFileSync(input, encoding);
        },
      };
      try {
        SourceNativeRetirement.run(observer, () => test.observe(directory));
        assert.equal(reached, true, "the original guard read must be reached");
      } catch (error) {
        failures.push(new Error(test.name, { cause: error }));
      } finally {
        settle(retiring);
        if (test.pending) settle(live);
      }
    }

    // What a reader meets while the owner creates or removes the guard.
    const refuse = (code: string) => (): string => {
      throw Object.assign(new Error(`authored ${code}`), { code });
    };
    const real = (file: fs.PathLike): string => fs.readFileSync(file, "utf8");
    for (const [name, answers, expected] of [
      ["removed under EPERM", [refuse("EPERM"), refuse("ENOENT")], "absent"],
      ["removed under EBUSY", [refuse("EBUSY"), refuse("ENOENT")], "absent"],
      ["removed under EACCES", [refuse("EACCES"), refuse("ENOENT")], "absent"],
      ["created empty", [() => "", () => "", real], "pending"],
      ["emptied and removed", [() => "", refuse("ENOENT")], "absent"],
      ["refused for a moment", [refuse("EPERM"), real], "pending"],
      ["left empty", [() => ""], "refused"],
      ["left refused", [refuse("EPERM")], "refused"],
      ["empty for an hour", [() => ""], "refused"],
      ["another failure", [refuse("EIO"), real], "refused"],
      ["malformed", [() => "{", real], "refused"],
    ] as const) {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      const owner = SourceNativeRetirement.createScope("owner");
      SourceNativeRetirement.run(owner, () => {
        SourceNativeRetirement.register({
          fenceRoot: directory,
          retainedPaths: [directory],
          generation: "live",
        });
        SourceNativeRetirement.begin("boundary");
      });
      if (name === "empty for an hour") {
        const guards = path.join(directory, ".ttsc-native-retirements");
        const old = new Date(Date.now() - 60 * 60 * 1000);
        for (const guard of fs.readdirSync(guards))
          fs.utimesSync(path.join(guards, guard), old, old);
      }
      let readings = 0;
      let pauses = 0;
      const observer = SourceNativeRetirement.createScope("observer");
      observer.guardFileOperations = {
        ...fs,
        pause: () => ++pauses,
        readFileSync: (file) =>
          answers[Math.min(readings++, answers.length - 1)]!(file),
      };
      try {
        SourceNativeRetirement.run(observer, () => {
          if (expected === "refused")
            assert.throws(
              () => SourceNativeRetirement.assertAvailable(directory),
              /quarantined/,
            );
          else {
            SourceNativeRetirement.assertAvailable(directory);
            assert.equal(readings, answers.length);
            readings = 0;
            assert.equal(
              SourceNativeRetirement.isProtected(directory),
              expected === "pending",
            );
          }
        });
        if (name.startsWith("left")) {
          assert.deepEqual([readings, pauses], [200, 199]);
          SourceNativeRetirement.run(observer, () => {
            for (let look = 0; look < 30; ++look)
              assert.equal(SourceNativeRetirement.isProtected(directory), true);
          });
          assert.deepEqual(
            [readings, pauses],
            [230, 199],
            "nobody waits twice for a guard that stays",
          );
          assert.deepEqual(
            SourceNativeRetirement.protectedGenerations(directory),
            new Set(["live"]),
            "a completed guard is read again",
          );
        } else if (expected === "refused") assert.equal(pauses, 0);
      } catch (error) {
        failures.push(new Error(name, { cause: error }));
      } finally {
        SourceNativeRetirement.run(owner, () =>
          SourceNativeRetirement.settle("boundary", "not-started"),
        );
      }
    }

    // The same order seen by a waiter: its first look at the guard falls into
    // the removal, and the holder releases before the second.
    const cache = path.join(root, "cache");
    const lockDir = `${cache}.lock`;
    const binaryPath = path.join(cache, "plugin");
    TestProject.writeFiles(root, { "cache/plugin": "published binary" });
    const holder = SourceNativeRetirement.createScope("holder");
    const lease = SourceNativeRetirement.run(holder, () => {
      const acquired = acquirePluginBuildLock(lockDir);
      SourceNativeRetirement.begin("build");
      return acquired;
    });
    assert.ok(lease);
    let released = false;
    const waiter = SourceNativeRetirement.createScope("waiter");
    waiter.guardFileOperations = {
      ...fs,
      readFileSync: (file) => (released ? real(file) : refuse("EPERM")()),
      pause: () => {
        SourceNativeRetirement.run(holder, () => {
          SourceNativeRetirement.settle("build", "joined");
          assert.equal(releasePluginBuildLock(lockDir, lease), true);
        });
        released = true;
      },
    };
    assert.deepEqual(
      SourceNativeRetirement.run(waiter, () =>
        waitForPluginBinary({
          binaryPath,
          lockDir,
          lockInfo: { label: "plugin", pluginName: "waited", quiet: true },
          timeoutMs: 1_000,
        }),
      ),
      { outcome: "published" },
    );
    assert.equal(released, true);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "Guard observation cases failed");
}
