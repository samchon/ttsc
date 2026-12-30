import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { computeCacheKey } from "../../../../../packages/ttsc/src/plugin/internal/source/computeCacheKey";
import { ensureExecutableGoToolchain } from "../../../../../packages/ttsc/src/plugin/internal/source/ensureExecutableGoToolchain";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies the key follows an SDK's content, and its reads the file manifest.
 *
 * 1. Settle the device clock, read the SDK cold, then reuse unchanged inputs.
 * 2. Repeat actual tool permission repair without changing its established mode.
 * 3. Require the key of a copied SDK to equal the first, and two missing SDKs to
 *    have keys of their own.
 * 4. Edit, add, rename and delete selected files. Each change gives another key,
 *    which a new copy of the changed SDK shares. All but the deletion read.
 *
 * @evidence contracts/testing.md#behavioral-verification computeCacheKey executes the SDK identity owner with a real store and readFile counter. Settled unchanged SDK files read zero bytes again. Each manifest change changes the key, and an edited, added or renamed file is read. Repeated permission repair preserves reuse, and a copy of the SDK shares its key until the original changes.
 * @evidence contracts/testing.md#independent-expectations Literal alpha/bravo contents and authored added/renamed/removed paths distinguish unchanged and changed inputs. Equal bytes build equal binaries wherever the SDK lies, while a root nobody could read proves no content. The adapter counts actual filesystem reads, independently of key construction. The key of a changed SDK must equal the one of a new copy, for which no digest is recorded, so a kept digest proves nothing by itself.
 * @evidence contracts/testing.md#distinguishing-cases Cold and warm identity, repeated tool permission repair, an equal SDK in another place, one missing root asked twice, two different missing roots, content edit, file addition, path rename and deletion. The deletion leaves only files that were read before and may read nothing, unlike the other three. Every change also parts the SDK from its untouched copy. This unit does not claim a POSIX permission transition on Windows or certify compiler execution.
 * @evidence contracts/testing.md#execution-ownership The source operations use explicit env.GOROOT and no goBinary; the plugin has no replace directives, so no Go metadata, compiler, native observer or build starts. The read adapter performs actual fs.readFileSync and finally removes only this invocation's allocated tree. Canonical publication owns builder call order and actual compiler connection separately.
 */
export function test_computecachekey_reuses_goroot_reads_across_owned_manifest_changes(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-goroot-read-reuse-")),
  );
  try {
    const fixture = path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "computecachekey_reuses_goroot_reads_across_owned_manifest_changes",
    );
    TestProject.copyDirectory(path.join(fixture, "inputs-1"), root);
    for (const relative of [
      "plugin/main.go",
      "go-root/src/fmt/print.go",
      "go-root/src/runtime/runtime.go",
    ])
      fs.renameSync(
        path.join(root, `${relative}.txt`),
        path.join(root, relative),
      );
    const plugin = path.join(root, "plugin");
    const sdk = path.join(root, "go-root");
    const sourceFile = path.join(sdk, "src", "fmt", "print.go");
    const go = path.join(
      sdk,
      "bin",
      process.platform === "win32" ? "go.exe" : "go",
    );
    const authored = new Map([
      [path.join(plugin, "go.mod"), "module example.com/plugin\n\ngo 1.26\n"],
      [path.join(plugin, "main.go"), "package main\n"],
      [path.join(sdk, "VERSION"), "go1.26.0\n"],
      [path.join(sdk, "go.env"), "GOTOOLCHAIN=auto\n"],
      [sourceFile, 'package fmt\nconst marker = "alpha"\n'],
      [path.join(sdk, "src", "runtime", "runtime.go"), "package runtime\n"],
      [path.join(sdk, "pkg", "tool", "linux_amd64", "compile"), "compile\n"],
      [go, "authored tool bytes; never executed\n"],
    ]);
    for (const [file, bytes] of authored) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!file.endsWith(".go") && file !== path.join(plugin, "go.mod"))
        fs.writeFileSync(file, bytes);
      assert.equal(fs.readFileSync(file, "utf8"), bytes);
    }
    // Establish permission repair's final state before the cold reading. A
    // repeated repair must not dirty the SDK manifest it has already repaired.
    ensureExecutableGoToolchain(go, true);
    nextFilesystemTick(root);
    const identities = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: {},
    });
    assert.ok(identities);
    let reads = 0;
    const key = (goroot = sdk): string =>
      computeCacheKey({
        dir: plugin,
        entry: ".",
        env: { GOROOT: goroot },
        identities,
        filesystem: {
          readFile: (file) => {
            const relative = path.relative(sdk, path.resolve(file));
            if (
              relative !== "" &&
              relative !== ".." &&
              !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative)
            )
              reads++;
            return fs.readFileSync(file);
          },
        },
        ttscVersion: "1.0.0",
        tsgoVersion: "7.0.0-dev",
      });
    const failures: unknown[] = [];
    const verify = (name: string, run: () => void): void => {
      try {
        run();
      } catch (cause) {
        failures.push(new Error(name, { cause }));
      }
    };
    let previous: string | undefined;
    verify("cold SDK reading", () => {
      previous = key();
      assert.ok(reads > 0, "cold SDK identity must read selected bytes");
    });
    verify("unchanged warm SDK", () => {
      reads = 0;
      assert.ok(previous, "cold key prerequisite");
      assert.equal(key(), previous);
      assert.equal(reads, 0);
    });
    verify("repeated real permission repair", () => {
      ensureExecutableGoToolchain(go, true);
      reads = 0;
      assert.ok(previous, "cold key prerequisite");
      assert.equal(key(), previous);
      assert.equal(
        reads,
        0,
        "unchanged repaired tool modes must preserve SDK reuse",
      );
    });
    const copy = path.join(root, "copy", "go-root");
    verify("equal SDK in another place", () => {
      fs.cpSync(sdk, copy, { recursive: true });
      assert.ok(previous, "cold key prerequisite");
      assert.equal(key(copy), previous);
      // A second SDK must not take the first one's place.
      reads = 0;
      assert.equal(key(), previous);
      assert.equal(reads, 0);
    });
    verify("SDKs that do not exist", () => {
      const missing = path.join(root, "missing-a");
      assert.equal(key(missing), key(missing));
      assert.equal(
        new Set([previous, key(missing), key(path.join(root, "missing-b"))])
          .size,
        3,
        "an unread root must not claim the content of another",
      );
    });
    const added = path.join(sdk, "src", "fmt", "added.go");
    const renamed = path.join(sdk, "src", "fmt", "renamed.go");
    for (const [name, mutate] of [
      [
        "content edit",
        () => {
          fs.copyFileSync(
            path.join(
              fixture,
              "inputs-2",
              "go-root",
              "src",
              "fmt",
              "print.go.txt",
            ),
            sourceFile,
          );
          assert.equal(
            fs.readFileSync(sourceFile, "utf8"),
            'package fmt\nconst marker = "bravo"\n',
          );
        },
      ],
      [
        "file addition",
        () => {
          fs.copyFileSync(
            path.join(
              fixture,
              "inputs-3",
              "go-root",
              "src",
              "fmt",
              "added.go.txt",
            ),
            added,
          );
          assert.equal(fs.readFileSync(added, "utf8"), "package fmt\n");
        },
      ],
      ["file rename", () => fs.renameSync(added, renamed)],
      ["file deletion", () => fs.unlinkSync(renamed)],
    ] as const) {
      verify(name, () => {
        mutate();
        reads = 0;
        const current = key();
        assert.ok(previous, "previous successful key prerequisite");
        assert.notEqual(current, previous, `${name} must change the key`);
        // Every file that a deletion leaves was read before, and its digest can
        // be recorded (samchon/ttsc#4053).
        if (name !== "file deletion")
          assert.ok(reads > 0, `${name} must read selected SDK bytes`);
        const fresh = path.join(root, "fresh", name, "go-root");
        fs.cpSync(sdk, fresh, { recursive: true });
        assert.equal(
          current,
          key(fresh),
          `${name} must give the key of an SDK without recorded digests`,
        );
        assert.notEqual(
          current,
          key(copy),
          `${name} must part the SDK from its unchanged copy`,
        );
        previous = current;
      });
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        "SDK manifest read-reuse matrix failed",
      );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
