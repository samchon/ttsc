import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";
import { prepareSourcePackage } from "../../internal/prepareSourcePackage";

/**
 * Verifies usage reporting consumes only the original helper file (#3366).
 *
 * 1. Prepare one package and redirect its receipt directory into a source.
 * 2. Substitute an ordinary directory, then a linked file in the original.
 * 3. Write a new file in the reporting callback and keep that file intact.
 *
 * @evidence contracts/testing.md#behavioral-verification Preparation selects an actual path. The reader encounters real directory changes and a replacement from its diagnostic callback.
 * @evidence contracts/testing.md#independent-expectations Only the helper's private file may supply counts or be removed. A valid report in a foreign file exposes a read even if removal is skipped.
 * @evidence contracts/testing.md#distinguishing-cases A junction and a hard link test the two levels separately. An ordinary directory at the same path changes only the directory identity. A fresh file at callback time tests cleanup order.
 * @evidence contracts/testing.md#execution-ownership The unit owns all files. The Go tool and helper use in-process replies.
 */
export function test_package_usage_receipt_ownership(): void {
  const fixture = new SourceBuildFixture();
  const { go, cacheDir, root, source } = fixture;
  const env = prepareSourcePackage(fixture);
  const receipts = path.join(cacheDir, "receipts");
  const retired = path.join(root, "retired");
  fs.mkdirSync(receipts, { recursive: true });
  const selected = go.run(() =>
    SourcePackageArtifacts.prepare({
      artifactRoot: cacheDir,
      cwd: root,
      entry: ".",
      env,
      goBinary: go.binary,
      pluginName: "owned",
      projectRoot: source,
      quiet: true,
      ttscVersion: "unit",
    }),
  );
  const location = selected.usageReceiptPath;
  assert.ok(location);
  const foreign = path.join(source, path.basename(location));
  const data = JSON.stringify({
    gets: 0,
    baseHits: 0,
    overlayHits: 0,
    misses: 0,
    puts: 0,
    putBytes: 0,
    baseActionIDs: [],
    overlayActionIDs: [],
    missActionIDs: [],
    putActionIDs: [],
    truncated: false,
  });
  fs.writeFileSync(foreign, data);
  const refused = (message: string): void => {
    const lines: string[] = [];
    SourcePackageArtifacts.reportUsage(selected, "owned", false, (line) =>
      lines.push(line),
    );
    assert.ok(fs.existsSync(location), message);
    assert.equal(fs.readFileSync(location, "utf8"), data);
    assert.deepEqual(lines, [
      "ttsc: package artifact usage receipt unavailable.\n",
    ]);
  };
  fs.renameSync(receipts, retired);
  fs.symlinkSync(source, receipts, "junction");
  try {
    refused("removed a receipt through a directory link");
  } finally {
    fs.unlinkSync(receipts);
  }
  fs.mkdirSync(receipts);
  fs.writeFileSync(location, data);
  refused("removed a receipt in a replacement directory");
  fs.renameSync(receipts, path.join(root, "other"));
  fs.renameSync(retired, receipts);
  fs.linkSync(foreign, location);
  refused("removed a linked file");
  fs.unlinkSync(location);
  if (process.platform !== "win32") {
    fs.symlinkSync(foreign, location);
    refused("removed a file link");
    fs.unlinkSync(location);
  }
  fs.writeFileSync(location, data);
  const lines: string[] = [];
  SourcePackageArtifacts.reportUsage(selected, "owned", false, (line) => {
    lines.push(line);
    fs.writeFileSync(location, "replacement");
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /0 publisher hits/);
  assert.equal(fs.readFileSync(location, "utf8"), "replacement");
  assert.equal(fs.readFileSync(foreign, "utf8"), data);
}
