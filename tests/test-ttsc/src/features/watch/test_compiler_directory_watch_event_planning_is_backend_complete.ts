import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";

/**
 * Verifies compiler directory events map deterministically to watch actions.
 *
 * A named POSIX change is a candidate for the bytes to decide, since the file's
 * own watcher can miss it (samchon/ttsc#1583), named replacements rearm one
 * file, and filename-less events conservatively cover every surviving tracked
 * input on both POSIX and Windows. The supplied virtual path identity has no
 * aliases and unknown case policy; native case discovery is not exercised.
 *
 * 1. Plan a named POSIX change and rename for a tracked file and require its
 *    change, its rearm and no refresh.
 * 2. Plan filename-less events on POSIX and Windows and require every surviving
 *    tracked input to change, with a refresh.
 * 3. Plan a filename-less rename after an input disappeared (only the survivor
 *    changes) and a named change of an untracked file (no change, refresh
 *    only).
 * 4. Contrast Windows named rename, missing/empty members and an outside root.
 * 5. For named untracked paths, refresh only for compiler-readable names,
 *    member-holding paths, member-proven mapper extensions and directories a
 *    backend may not descend into (#1865).
 * 6. On Windows and Linux, for a content change of a surviving untracked path,
 *    refresh only for a `.json` and a Linux directory (#2015), and only for a
 *    `.json` whose times do not precede the listing's start (#2018). On macOS,
 *    whose FSEvents stream can report a copy as change, keep the name rules.
 *    Mark an event skipped by its kind that its name alone would have listed.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual directory-event planner for named content changes, replacements and unnamed notifications, checking exact change, rearm and refresh plans.
 * @evidence contracts/testing.md#independent-expectations Literal arrays and booleans specify event policy independently of the planner; supplied membership, existence and virtual identity describe the input authority only.
 * @evidence contracts/testing.md#distinguishing-cases Named untracked logs (present or removed), package.json, a declaration moved in versus its content change on Windows, Linux and macOS, a removed member-holding directory, a recursive-backend directory change versus rename, a per-directory backend, an unclassified existing path, an unadmitted versus member-proven mapper extension, a member-holding directory's change on Windows, macOS and Linux, a darwin package.json with old times, an unknown platform and an unconfirmed membership keeping the name rules, a source's skipped content event marked unlike a log's, and a package.json changed before, after or within the slack of the listing's start (or with no time known) separate a listing from none. POSIX named content change differs from rename; Windows named rename and unnamed change never rearm. Named missing, empty membership and unrelated named events refresh without a candidate; unnamed events exclude a surviving member outside the subscribed root. Physical/case-alias policy is separately owned by identity units, not simulated as native watch delivery here.
 * @evidence contracts/testing.md#execution-ownership Executes planner and identity policy in one source-unit process with supplied virtual filesystem operations; no native watch, filesystem case query, compiler or child process is needed.
 */
export const test_compiler_directory_watch_event_planning_is_backend_complete =
  (): void => {
    const root = path.resolve("watch-event-root");
    const source = path.join(root, "src", "main.ts");
    const config = path.join(root, "tsconfig.json");
    const identities = createProjectInputPathIdentityContext({
      platform: process.platform,
      realpath: (location) => location,
      caseSensitive: () => undefined,
    });
    const trackedFiles = new Map([
      [source, source],
      [config, config],
    ]);
    const exists = (location: string): boolean =>
      location === source || location === config;

    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        changed: source,
        event: "change",
        exists,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [source], rearm: [], refresh: false },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        changed: source,
        event: "rename",
        exists,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [source], rearm: [source], refresh: false },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "rename",
        exists,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      {
        changes: [source, config],
        rearm: [source, config],
        refresh: true,
      },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "change",
        exists,
        identities,
        location: root,
        platform: "win32",
        trackedFiles,
      }),
      {
        changes: [source, config],
        rearm: [],
        refresh: true,
      },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "rename",
        exists: (location) => location === config,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [config], rearm: [config], refresh: true },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        changed: path.join(root, "untracked.ts"),
        event: "change",
        exists,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [], rearm: [], refresh: true },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        changed: source,
        event: "rename",
        exists,
        identities,
        location: root,
        platform: "win32",
        trackedFiles,
      }),
      { changes: [source], rearm: [], refresh: false },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        changed: source,
        event: "change",
        exists: () => false,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [], rearm: [], refresh: true },
    );
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "rename",
        exists,
        identities,
        location: root,
        platform: "linux",
        trackedFiles: new Map(),
      }),
      { changes: [], rearm: [], refresh: true },
    );
    // A named untracked path pays for a listing only when it can move
    // membership (#1865).
    const log = path.join(root, "build.log");
    const directory = path.join(root, "src");
    const empty = path.join(root, "assets");
    const mapped = path.join(root, "src", "query.sql");
    const plan = (props: {
      changed: string;
      event?: string;
      exists?: (location: string) => boolean;
      isDirectory?: (location: string) => boolean;
      platform?: NodeJS.Platform;
      trackedFiles?: ReadonlyMap<string, string>;
    }) =>
      planCompilerDirectoryWatchEvent({
        changed: props.changed,
        event: props.event ?? "change",
        exists: props.exists ?? (() => true),
        isDirectory: "isDirectory" in props ? props.isDirectory : () => false,
        identities,
        location: root,
        platform: props.platform ?? "win32",
        trackedFiles: props.trackedFiles ?? trackedFiles,
      }).refresh;
    assert.equal(
      plan({ changed: log }),
      false,
      "a log is never compiler input",
    );
    assert.equal(
      plan({ changed: log, exists: () => false }),
      false,
      "a removed log cannot drop a member",
    );
    assert.equal(
      plan({ changed: path.join(root, "pkg", "package.json") }),
      true,
      "package.json moves resolution",
    );
    assert.equal(
      plan({ changed: path.join(root, "types.d.ts"), event: "rename" }),
      true,
      "a declaration moved in can become a member",
    );
    // On Windows and Linux, content events of a surviving path outside the
    // Program, such as the last-access updates Windows reports when a
    // compiler reads a file (#2015), cannot move membership: their backends
    // report structure as rename. macOS FSEvents reports a file copied in
    // with an older birth time as change, so there the name decides.
    for (const platform of ["win32", "darwin", "linux"] as const) {
      for (const name of ["types.d.ts", "sibling.ts", "vendor.js"])
        assert.equal(
          plan({ changed: path.join(root, name), platform }),
          platform === "darwin",
          platform === "darwin"
            ? `darwin: ${name} may have been copied in`
            : `${platform}: ${name}'s content cannot make it a member`,
        );
      assert.equal(
        plan({ changed: path.join(root, "pkg", "package.json"), platform }),
        true,
        `${platform}: package.json content moves resolution`,
      );
    }
    // A .json the listing behind the membership read as it is moves nothing:
    // a read leaves the modification and change times where they were
    // (#2018). Two seconds of slack cover FAT's file-time granularity.
    const manifest = path.join(root, "pkg", "package.json");
    const listedAt = 1_000_000;
    const json = (props: {
      changedAt?: number;
      readSince?: number;
      event?: string;
    }) =>
      planCompilerDirectoryWatchEvent({
        changed: manifest,
        ...("changedAt" in props
          ? { contentChangedAt: () => props.changedAt }
          : {}),
        event: props.event ?? "change",
        exists: () => true,
        isDirectory: () => false,
        identities,
        location: root,
        platform: "win32",
        ...("readSince" in props ? { readSince: props.readSince } : {}),
        trackedFiles,
      }).refresh;
    assert.equal(
      json({ changedAt: listedAt - 60_000, readSince: listedAt }),
      false,
      "a package.json read by the listing as it is lists nothing",
    );
    assert.equal(
      json({ changedAt: listedAt + 1, readSince: listedAt }),
      true,
      "a package.json written after the listing started lists",
    );
    assert.equal(
      json({ changedAt: listedAt - 1_500, readSince: listedAt }),
      true,
      "a write within the file-time slack of the listing lists",
    );
    assert.equal(
      json({ changedAt: listedAt - 60_000 }),
      true,
      "without a listing time every package.json event lists",
    );
    assert.equal(
      json({ changedAt: undefined, readSince: listedAt }),
      true,
      "an unreadable time lists",
    );
    assert.equal(
      json({ readSince: listedAt }),
      true,
      "a caller that cannot read times lists",
    );
    assert.equal(
      json({
        changedAt: listedAt - 60_000,
        readSince: listedAt,
        event: "rename",
      }),
      true,
      "a package.json moved in lists whatever its times",
    );
    assert.equal(
      planCompilerDirectoryWatchEvent({
        changed: manifest,
        contentChangedAt: () => listedAt - 60_000,
        event: "change",
        exists: () => true,
        isDirectory: () => false,
        identities,
        location: root,
        platform: "darwin",
        readSince: listedAt,
        trackedFiles,
      }).refresh,
      true,
      "darwin: a package.json copied in keeps its times and still lists",
    );
    // A platform whose backend is not known to report structure as rename,
    // and a caller that cannot vouch for its membership, keep the name rules.
    assert.equal(
      plan({ changed: path.join(root, "sibling.ts"), platform: "freebsd" }),
      true,
      "freebsd: an unknown backend keeps the name rules",
    );
    assert.equal(
      planCompilerDirectoryWatchEvent({
        changed: path.join(root, "sibling.ts"),
        event: "change",
        exists: () => true,
        isDirectory: () => false,
        identities,
        location: root,
        nameRulesOnly: true,
        platform: "win32",
        trackedFiles,
      }).refresh,
      true,
      "an unconfirmed membership keeps the name rules",
    );
    // A content event skipped by its kind, where the name alone would have
    // listed, is marked so a thrown build can list once (#2016).
    const skipped = (props: {
      changed: string;
      platform?: NodeJS.Platform;
      nameRulesOnly?: boolean;
    }) =>
      planCompilerDirectoryWatchEvent({
        changed: props.changed,
        event: "change",
        exists: () => true,
        isDirectory: () => false,
        identities,
        location: root,
        ...(props.nameRulesOnly === true ? { nameRulesOnly: true } : {}),
        platform: props.platform ?? "win32",
        trackedFiles,
      }).skippedByKind;
    assert.equal(
      skipped({ changed: path.join(root, "sibling.ts") }),
      true,
      "a source's content event is skipped by its kind",
    );
    assert.equal(
      skipped({ changed: log }),
      undefined,
      "a log was never listed by its name either",
    );
    assert.equal(
      skipped({ changed: path.join(root, "sibling.ts"), platform: "darwin" }),
      undefined,
      "macOS lists by the name rules, skipping nothing",
    );
    assert.equal(
      skipped({ changed: path.join(root, "sibling.ts"), nameRulesOnly: true }),
      undefined,
      "an unconfirmed membership lists, skipping nothing",
    );
    const holding = (location: string) => location === directory;
    assert.equal(
      plan({ changed: directory, isDirectory: holding }),
      false,
      "the recursive Windows backend reports a member-holding directory's entries itself",
    );
    assert.equal(
      plan({ changed: directory, isDirectory: holding, platform: "darwin" }),
      true,
      "FSEvents may report a copied-in directory as change",
    );
    assert.equal(
      plan({ changed: directory, isDirectory: holding, platform: "linux" }),
      true,
      "a per-directory backend lists for a member-holding directory",
    );
    assert.equal(
      plan({ changed: directory, isDirectory: holding, event: "rename" }),
      true,
      "a member-holding directory moved lists on every backend",
    );
    assert.equal(
      plan({ changed: directory, exists: () => false }),
      true,
      "a removed directory holding members drops them",
    );
    const isEmpty = (location: string) => location === empty;
    assert.equal(
      plan({ changed: empty, isDirectory: isEmpty }),
      false,
      "a recursive backend reports a directory's entries itself",
    );
    assert.equal(
      plan({ changed: empty, isDirectory: isEmpty, event: "rename" }),
      true,
      "a directory moved in can bring readable files",
    );
    assert.equal(
      plan({ changed: empty, isDirectory: isEmpty, platform: "linux" }),
      true,
      "a per-directory backend cannot see inside a new directory",
    );
    assert.equal(
      plan({ changed: empty, isDirectory: undefined }),
      true,
      "an existing path is a directory when the caller cannot say",
    );
    assert.equal(
      plan({ changed: mapped }),
      false,
      "an extension nothing admits stays out",
    );
    const admitted = new Map([
      ...trackedFiles,
      [path.join(root, "src", "a.sql"), path.join(root, "src", "a.sql")],
    ]);
    assert.equal(
      plan({ changed: mapped, event: "rename", trackedFiles: admitted }),
      true,
      "an extension a content mapper admitted, shown by a member, can join",
    );
    assert.equal(
      plan({ changed: mapped, trackedFiles: admitted }),
      false,
      "but its content alone cannot make it a member",
    );
    assert.equal(
      plan({ changed: mapped, trackedFiles: admitted, platform: "darwin" }),
      true,
      "unless FSEvents may have reported a copy as change",
    );

    const outside = path.join(path.dirname(root), "outside.ts");
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "rename",
        exists: () => true,
        identities,
        location: root,
        platform: "linux",
        trackedFiles: new Map([
          [source, source],
          [outside, outside],
        ]),
      }),
      { changes: [source], rearm: [source], refresh: true },
    );
  };
