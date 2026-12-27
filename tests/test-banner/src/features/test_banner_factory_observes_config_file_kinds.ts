import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type createBanner from "../../../../packages/banner/src/index";

/**
 * Verifies that banner discovery keeps a special file visible without reading
 * it, because opening a pipe for a digest can wait for a writer.
 *
 * 1. Observe a directory and an empty regular file at one config path.
 * 2. On POSIX, follow a link to the regular file and require its digest.
 * 3. Observe the null device directly and through a config link. Check explicit
 *    selection and discovery with a regular config in the parent.
 *
 * @evidence contracts/testing.md#behavioral-verification The source factory reports the selected path and physical target without publishing a digest for the device or continuing to a parent config.
 * @evidence contracts/testing.md#independent-expectations Node hashes the authored empty bytes and directory marker. The fixture supplies the target paths and nearest candidate.
 * @evidence contracts/testing.md#distinguishing-cases An empty file and the null device would read identically. Only the regular file and its link supply an empty content digest. The directory has its own marker.
 * @evidence contracts/testing.md#execution-ownership This unit runs the factory in process over a temporary tree and the POSIX null device. It evaluates no config and removes its tree in finally.
 */
export function test_banner_factory_observes_config_file_kinds(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-banner-kinds-")),
  );
  try {
    const filename = fileURLToPath(
      new URL("../../../../packages/banner/src/index.ts", import.meta.url),
    );
    const factory = (
      createRequire(import.meta.url)(filename) as {
        default: typeof createBanner;
      }
    ).default;
    const cwd = path.join(root, "project");
    const entry = { transform: "@ttsc/banner" };
    const observe = (configFile?: string) =>
      factory({
        binary: "",
        cwd,
        dirname: path.dirname(filename),
        filename,
        plugin: configFile === undefined ? entry : { ...entry, configFile },
        projectRoot: cwd,
        tsconfig: path.join(cwd, "tsconfig.json"),
      });
    const config = path.join(cwd, "banner.config.json");
    const parent = path.join(root, "banner.config.json");
    fs.writeFileSync(parent, "parent");
    fs.mkdirSync(config, { recursive: true });
    const directory = observe();
    assert.ok(directory.hostInputs!.includes(parent));
    assert.equal(
      directory.hostInputHashes?.[config],
      crypto
        .createHash("sha256")
        .update("ttsc:host-input:directory\0")
        .digest("hex"),
    );
    fs.rmdirSync(config);
    fs.writeFileSync(config, "");
    const empty = crypto.createHash("sha256").update("").digest("hex");
    assert.equal(observe().hostInputHashes?.[config], empty);
    if (process.platform === "win32") return;

    const target = path.join(root, "regular.json");
    fs.renameSync(config, target);
    fs.symlinkSync(target, config);
    const linked = observe();
    assert.equal(linked.hostInputHashes?.[config], empty);
    assert.equal(linked.hostInputRealpaths?.[config], target);
    fs.unlinkSync(config);
    fs.symlinkSync(os.devNull, config);
    const device = fs.realpathSync.native(os.devNull);
    for (const file of [undefined, config, os.devNull]) {
      const selected = file ?? config;
      const observed = observe(file);
      assert.ok(observed.hostInputs!.includes(selected));
      assert.ok(!observed.hostInputs!.includes(parent));
      assert.equal(observed.hostInputRealpaths?.[selected], device);
      assert.equal(
        Object.hasOwn(observed.hostInputHashes!, selected),
        false,
        "banner hashed a device as a regular file",
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
