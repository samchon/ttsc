import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { E2eProcessTrace } from "../../../../utils/src/E2eProcessTrace";

/**
 * Verifies the installed TypeScript 7.1 build refuses publisher sealing.
 *
 * 1. Reuse the installed project's verified compiler target and package helper.
 * 2. Request publisher recording with a cold plugin cache and no caller Go flags.
 * 3. Require the exact effective-Go-flags diagnostic and no published binary.
 *
 * @evidence contracts/testing.md#behavioral-verification The packed CLI chooses the verified project target and reaches the installed helper. Its real rejection must precede publication of the plugin executable or a sealed pack.
 * @evidence contracts/testing.md#independent-expectations The existing target probe establishes the installed 7.1 compiler and the publisher contract forbids nonempty effective GOFLAGS. The caller supplies empty flags, so a diagnostic from the real helper distinguishes the compiler target's injected tag.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary 7.1 build and warm reuse succeed in the target probe. The cold publisher control uses the same project but rejects its publication. The separate 7.0 publisher case owns actual successful sealing and pack transport.
 * @evidence contracts/testing.md#execution-ownership The installed compatibility runner calls this case with the already-verified 7.1 project and the packed platform helper. The case observes the selected CLI's joined status and its owned cache and publisher output directories.
 * @evidence contracts/e2e.md#necessary-boundary Only the installed CLI, target-selected Go build and actual cache helper can establish that the injected compiler tags survive into the publisher request and prevent publication.
 * @evidence contracts/e2e.md#shared-execution The precise 7.1 leaf and installed SDK are borrowed from the existing target verification. This adds a cold plugin build only because a binary cache hit bypasses publisher recording. Go objects remain eligible for normal reuse.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity A fresh plugin cache and publisher directory separate this attempt from the ordinary target owners. The case changes no configuration or installed executable and joins the CLI before checking recorded directories.
 * @evidence contracts/e2e.md#preserved-coverage Preserves the 7.1 publisher refusal under packaging.publisher-refusal-7.1 and confirms the deliberately unsupported request does not publish an unsealed executable. The ordinary 7.1 target checks run under packaging.typescript-targets.
 */
export function verifyInstalledPublisherRefusal(input: {
  project: string;
  launcher: string;
  helper: string;
}): void {
  assert.ok(fs.statSync(input.helper).isFile());
  const root = TestProject.tmpdir("ttsc-target-publisher-refusal-");
  const cache = path.join(root, "cache");
  const records = path.join(root, "publisher-records");
  const result = E2eProcessTrace.spawnSync(process.execPath, [input.launcher], {
    cwd: input.project,
    encoding: "utf8",
    env: {
      ...process.env,
      CGO_ENABLED: "0",
      GOCACHEPROG: "",
      GOENV: "off",
      GOFLAGS: "",
      GOROOT: undefined,
      TTSC_BINARY: undefined,
      TTSC_CACHE_DIR: cache,
      TTSC_GO_BINARY: undefined,
      TTSC_PACKAGE_ARTIFACT_HELPER: input.helper,
      TTSC_PACKAGE_ARTIFACT_PACK_NAME: "compiler-target-refusal",
      TTSC_PACKAGE_ARTIFACT_PACK_URL_BASE: "http://127.0.0.1:1",
      TTSC_PACKAGE_ARTIFACT_RECORD_DIR: records,
      TTSC_PACKAGE_ARTIFACT_SOURCE_COMMIT: "a".repeat(40),
      TTSC_TSGO_BINARY: undefined,
      TTSC_TSGO_SOURCE: undefined,
    },
    windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(typeof result.status, "number");
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /publisher artifacts require effective CGO_ENABLED=0 and no GOFLAGS/,
  );

  const entries = fs.readdirSync(path.join(cache, "plugins"));
  const binary = process.platform === "win32" ? "plugin.exe" : "plugin";
  assert.ok(
    entries.every(
      (name) => !fs.existsSync(path.join(cache, "plugins", name, binary)),
    ),
  );
  const publications = fs.readdirSync(records);
  assert.equal(publications.length, 1, "the publisher attempt owns one record");
  assert.equal(
    fs.existsSync(
      path.join(records, publications[0]!, "sealed", "manifest.json"),
    ),
    false,
  );
}
