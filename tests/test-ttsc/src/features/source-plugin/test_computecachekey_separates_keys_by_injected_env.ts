import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { computeCacheKey } from "../../../../../packages/ttsc/src/plugin/internal/source/computeCacheKey";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the injected Go settings partition native plugin cache keys.
 *
 * 1. Compute one key for the authored source and an explicit build environment.
 * 2. Change one Go setting at a time and require a different key for each.
 * 3. Vary temporary paths, repeat the original request and require reuse.
 * 4. Change the entry, both versions and then the source bytes in separate
 *    requests.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual key owner receives identical source and explicit environment except for one setting per row. Changing Go flags, target OS, architecture, SDK version, compiler version or source bytes must reject the original key, while the same inputs across private scratch paths reproduce it.
 * @evidence contracts/testing.md#independent-expectations Go chooses different artifacts for differing target, tags or toolchain inputs. The launcher replaces each caller-supplied scratch path before running Go, so those paths cannot choose another artifact. Authored source bytes determine the content-change control.
 * @evidence contracts/testing.md#distinguishing-cases Each keyed value changes independently. Both wholly identical and scratch-only inputs reuse, before a source edit rejects the otherwise identical request. The installed tool and delegated SDK witnesses separately prove the real output and no extra build.
 * @evidence contracts/testing.md#execution-ownership TestExecutor runs this named source unit. The real key owner reads one temporary stdlib-free module without a selected Go executable or replacement directive, so no Go toolchain or consumer starts.
 */
export function test_computecachekey_separates_keys_by_injected_env() {
  const root = TestProject.tmpdir("ttsc-source-plugin-");
  const plugin = path.join(root, "plugin");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "computecachekey_separates_keys_by_injected_env",
      "inputs-1",
    ),
    root,
  );
  fs.renameSync(path.join(plugin, "main.go.txt"), path.join(plugin, "main.go"));
  assert.equal(
    fs.readFileSync(path.join(plugin, "go.mod"), "utf8"),
    "module example.com/plugin\n\ngo 1.26\n",
  );
  assert.equal(
    fs.readFileSync(path.join(plugin, "main.go"), "utf8"),
    "package main\n",
  );

  const env = {
    GOFLAGS: "-tags=alpha",
    GOOS: "linux",
    GOARCH: "amd64",
    GOVERSION: "go1.26.0",
    TEMP: path.join(root, "first-temp"),
  };
  const inputs = {
    dir: plugin,
    entry: ".",
    env,
    ttscVersion: "1.0.0",
    tsgoVersion: "7.0.0-dev",
  };
  const original = computeCacheKey(inputs);
  assert.match(original, /^[0-9a-f]{32}$/);
  for (const [name, value] of Object.entries({
    GOFLAGS: "-tags=beta",
    GOOS: "windows",
    GOARCH: "arm64",
    GOVERSION: "go1.26.1",
  }))
    assert.notEqual(
      computeCacheKey({ ...inputs, env: { ...env, [name]: value } }),
      original,
      `${name} must choose another artifact key`,
    );

  const scratch = path.join(root, "other-temp");
  assert.equal(
    computeCacheKey({
      ...inputs,
      env: {
        ...env,
        GOTMPDIR: scratch,
        TEMP: scratch,
        TMP: scratch,
        TMPDIR: scratch,
      },
    }),
    original,
  );
  assert.equal(computeCacheKey(inputs), original);
  for (const other of [
    { entry: "./cmd/plugin" },
    { ttscVersion: "1.0.1" },
    { tsgoVersion: "7.1.0-dev" },
  ])
    assert.notEqual(
      computeCacheKey({ ...inputs, ...other }),
      original,
      Object.keys(other).join(),
    );
  fs.appendFileSync(path.join(plugin, "main.go"), "// changed plugin source\n");
  assert.notEqual(computeCacheKey(inputs), original);
}
