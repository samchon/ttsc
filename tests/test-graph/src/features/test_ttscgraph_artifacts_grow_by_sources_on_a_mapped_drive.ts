import assert from "node:assert/strict";
import path from "node:path";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";

/**
 * Verifies a changed source on a mapped network drive still completes the
 * published documents (samchon/ttsc#3723).
 *
 * Windows names the share for a file on such a drive, and the sidecar names the
 * drive. Compared as answered, no pattern matched, so a session never asked the
 * publishers again.
 *
 * 1. Answer every path below the root of the drive with a name on a share, as
 *    Windows does, and let one folder lead to another.
 * 2. Change a source, spelled directly and through that folder, and compare it
 *    with the pattern of its real folder.
 * 3. Compare the same source with the pattern of another folder.
 *
 * @evidence contracts/testing.md#behavioral-verification The real ArtifactFreshness.mayGrow must match a pattern on the drive although the lookup answers with a share, and must refuse the pattern of another folder.
 * @evidence contracts/testing.md#independent-expectations The share names are authored after the documented answer of Windows, and the glob's meaning decides each verdict.
 * @evidence contracts/testing.md#distinguishing-cases A direct source needs the drive kept, a source behind a link needs the link resolved as well, and another folder stays unmatched.
 * @evidence contracts/testing.md#execution-ownership Runs the predicate in the test process with an authored lookup; no file, drive, sidecar or session is opened.
 */
export function test_ttscgraph_artifacts_grow_by_sources_on_a_mapped_drive(): void {
  const project = path.resolve(path.sep, "project");
  const pattern = (folder: string): string =>
    `${project.replaceAll("\\", "/")}/src/${folder}/**/*.ts`;
  // Windows paths begin with their drive, and others with the separator alone.
  const share = (location: string): string => {
    const named = path.win32.resolve(location);
    const below = named.slice(path.win32.parse(named).root.length);
    return `\\\\server\\share\\${below.replace("linked", "src\\events")}`;
  };
  const grows = (folder: string, source: string): boolean =>
    ArtifactFreshness.mayGrow(
      { pending: { sources: [pattern(folder)], since: 0 } },
      [{ project, sources: [source], complete: false }],
      share,
      "win32",
    );

  assert.equal(
    grows("events", "src/events/SaleEvent.ts"),
    true,
    "a source on the drive was not matched",
  );
  assert.equal(
    grows("events", "linked/SaleEvent.ts"),
    true,
    "a source behind a link was not matched",
  );
  assert.equal(
    grows("orders", "src/events/SaleEvent.ts"),
    false,
    "a source of another folder was matched",
  );
}
