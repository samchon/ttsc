import assert from "node:assert/strict";
import path from "node:path";

import { mergeProjectInputSnapshots } from "../../../../../packages/ttsc/src/compiler/internal/build/mergeProjectInputSnapshots";
import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";

/**
 * Verifies one snapshot merge memoizes ancestor probes and preserves hard
 * filesystem failures instead of reclassifying them as missing declarations.
 *
 * Project rules may publish many absent paths below one directory. Probing
 * every ancestor for every declaration is avoidable, while swallowing access or
 * I/O failures would silently watch a different identity than requested.
 *
 * 1. Resolve one hundred missing siblings through one shared ancestor cache.
 * 2. Assert case-semantics discovery is also cached for the physical ancestor.
 * 3. Assert EACCES, EIO, and ELOOP escape immediately without parent ascent.
 * 4. Merge the declarations of two producers that name one project by a link and
 *    by its physical path, in both orders: each input appears once, and both
 *    spellings stay declared. Refuse a producer of another root.
 *
 * @evidence contracts/testing.md#behavioral-verification mergeProjectInputSnapshots retains the exact authored hundred-file population, resolves shared ancestors once and propagates hard errors without treating them as missing.
 * @evidence contracts/testing.md#independent-expectations one hundred unique leaves, two shared absent ancestors and one root require 103 probes; EACCES, EIO and ELOOP are actual errors rather than absence.
 * @evidence contracts/testing.md#distinguishing-cases one hundred missing siblings share one case query; each hard failure escapes as the original object with no further ancestor probe. Aliases of one root join, existing and missing declarations alike, while another root is refused.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; it calls mergeProjectInputSnapshots with an identity context whose realpath and case-sensitivity probes are injected counters and failures over virtual paths, so no real filesystem, watcher or process is involved. The 103 and 1 counts are tied to the merge's current probe sequence.
 */
export function test_project_input_snapshot_merge_memoizes_identity_and_surfaces_io_errors(): void {
  const root = path.resolve("virtual-project-input-root");
  const files = Array.from({ length: 100 }, (_, index) =>
    path.join(root, "shared", "nested", `input-${index}.md`),
  );
  let realpathCalls = 0;
  let caseSensitivityCalls = 0;
  const identities = createProjectInputPathIdentityContext({
    caseSensitive: () => {
      caseSensitivityCalls++;
      return true;
    },
    realpath: (location) => {
      realpathCalls++;
      if (location === root) return root;
      throw filesystemError("ENOENT");
    },
  });

  const merged = mergeProjectInputSnapshots(
    root,
    [{ root, files, globs: [] }],
    identities,
  );
  assert.equal(merged.files.length, files.length);
  assert.deepEqual(merged, {
    root,
    files: [...files].sort(),
    globs: [],
    reloadDirectories: [],
    reloadFiles: [],
  });
  assert.equal(
    realpathCalls,
    103,
    "the root, two shared missing ancestors, and each leaf need one probe",
  );
  assert.equal(
    caseSensitivityCalls,
    1,
    "one physical ancestor needs one case-semantics query per merge",
  );

  for (const code of ["EACCES", "EIO", "ELOOP"] as const) {
    const target = path.join(root, `blocked-${code}.md`);
    const calls: string[] = [];
    const failure = filesystemError(code);
    const failingIdentities = createProjectInputPathIdentityContext({
      caseSensitive: () => true,
      realpath: (location) => {
        calls.push(location);
        if (location === root) return root;
        if (location === target) throw failure;
        throw new Error(`unexpected parent probe after ${code}: ${location}`);
      },
    });

    assert.throws(
      () =>
        mergeProjectInputSnapshots(
          root,
          [{ root, files: [target], globs: [] }],
          failingIdentities,
        ),
      (error) => error === failure,
      `${code} must remain observable to the project-input producer`,
    );
    assert.deepEqual(
      calls,
      [root, target],
      `${code} must not trigger nearest-existing-ancestor fallback`,
    );
  }

  verifyAliases();
}

/** One project named through a link and through its physical path. */
function verifyAliases(): void {
  const physical = path.resolve("virtual-physical-project");
  const linked = path.resolve("virtual-linked-project");
  const standing = new Map(
    ["", "docs", path.join("docs", "spec.md"), "api"].flatMap((entry) =>
      [physical, linked].map((root) => [
        path.join(root, entry),
        path.join(physical, entry),
      ]),
    ),
  );
  const other = path.resolve("virtual-other-project");
  standing.set(other, other);
  const identities = () =>
    createProjectInputPathIdentityContext({
      caseSensitive: () => true,
      realpath: (location) => {
        const target = standing.get(location);
        if (target === undefined) throw filesystemError("ENOENT");
        return target;
      },
    });
  const snapshots = [physical, linked].map((root) => ({
    files: [
      path.join(root, "docs", "spec.md"),
      path.join(root, "future", "missing.md"),
    ],
    globs: [path.join(root, "api", "**", "*.json")],
    reloadDirectories: [path.join(root, "future", "packages")],
    reloadFiles: [path.join(root, "docs", "spec.md")],
    root,
  }));
  const glob = (root: string) =>
    path.join(root, "api", "**", "*.json").split(path.sep).join("/");
  const lists = (roots: readonly string[]) => ({
    files: roots
      .flatMap((root) => [
        path.join(root, "docs", "spec.md"),
        path.join(root, "future", "missing.md"),
      ])
      .sort(),
    globs: roots.map(glob).sort(),
    reloadDirectories: roots
      .map((root) => path.join(root, "future", "packages"))
      .sort(),
    reloadFiles: roots.map((root) => path.join(root, "docs", "spec.md")).sort(),
  });
  for (const order of [snapshots, [...snapshots].reverse()])
    assert.deepEqual(
      mergeProjectInputSnapshots(physical, order, identities()),
      {
        ...lists([physical]),
        declared: lists([physical, linked]),
        root: physical,
      },
    );
  assert.throws(
    () =>
      mergeProjectInputSnapshots(
        physical,
        [{ files: [], globs: [], root: other }],
        identities(),
      ),
    /differs from the selected project root/,
  );
}

function filesystemError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}
