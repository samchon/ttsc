import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LSPProjectInputDigest } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/LSPProjectInputDigest";
import { fingerprintInitialLSPProjectInputSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/fingerprintInitialLSPProjectInputSnapshot";
import { initialLSPProjectInputSnapshotIsCurrent } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/initialLSPProjectInputSnapshotIsCurrent";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an editor's plugin selection goes stale only for the entries its
 * contributor counts in a reload directory (samchon/ttsc#2146).
 *
 * The launcher compared the whole listing, so any file created beside a lint
 * config restarted the editor session's plugin host.
 *
 * 1. Fingerprint a directory with two counted names, one of them missing: the
 *    digest is the frame the native peer's test also writes out.
 * 2. Create an uncounted file: the selection stays current. Create the missing
 *    counted one: it does not.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher's own capture and validation run over real files.
 * @evidence contracts/testing.md#independent-expectations The digest is framed by hand from the physical directory, the entry's name and its kind, as the Go test `TestLSPReloadDirectoriesCountNamedEntries` frames it.
 * @evidence contracts/testing.md#distinguishing-cases One counted entry exists and one is missing; an uncounted and a counted creation differ only in name.
 * @evidence contracts/testing.md#execution-ownership In-process calls over a temporary directory; no server starts.
 */
export function test_ttscserver_selection_snapshot_counts_only_named_directory_entries(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-named-entries-"),
  );
  fs.writeFileSync(path.join(root, "present.ts"), "");
  fs.writeFileSync(path.join(root, "other.log"), "");
  const names = ["present.ts", "absent.ts"];
  const hash = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const physical =
    process.platform === "win32" ? root.replaceAll("\\", "/") : root;
  assert.equal(
    LSPProjectInputDigest.lspProjectInputReloadDirectoryDigest(root, names),
    hash(`directory\0${physical}\0${hash("present.ts\0file\0")}`),
  );

  const snapshot = fingerprintInitialLSPProjectInputSnapshot({
    files: [],
    globs: [],
    reloadDirectories: [root],
    reloadDirectoryEntries: { [root]: names },
    root,
  });
  fs.writeFileSync(path.join(root, "debug.log"), "");
  assert.equal(initialLSPProjectInputSnapshotIsCurrent(snapshot), true);
  fs.writeFileSync(path.join(root, "absent.ts"), "");
  assert.equal(initialLSPProjectInputSnapshotIsCurrent(snapshot), false);
}
