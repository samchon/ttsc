import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { CompilerTrackedFilesIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerTrackedFilesIndex";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";

/**
 * Verifies compiler directory events map deterministically to watch actions.
 *
 * A named change or rename of a tracked file is a candidate for the bytes to
 * decide on every platform, since the directory's watcher is the one source
 * that hears it (samchon/ttsc#1583, samchon/ttsc#2268), and filename-less
 * events conservatively cover every surviving tracked input. The supplied
 * virtual path identity has no aliases and unknown case policy; native case
 * discovery is not exercised.
 *
 * 1. Plan a named change and rename of a tracked file on Linux, macOS and Windows
 *    and require its change and no refresh; plan filename-less events there,
 *    also after an input disappeared, and require every surviving tracked input
 *    to change, with a refresh; plan a named change of an untracked file and
 *    require a refresh only.
 * 2. Contrast missing/empty members and an outside root. For named untracked
 *    paths, refresh only for compiler-readable names, member-holding paths,
 *    member-proven mapper extensions and directories a backend may not descend
 *    into (#1865).
 * 3. On Windows and Linux, refresh for a content change of a surviving untracked
 *    file only when its times do not precede the listing's start (#2015,
 *    #2018), and for a Linux directory. On macOS, whose FSEvents stream can
 *    report a copy as change, and on other platforms, keep the name rules.
 * 4. Create a directory: what it holds decides between a refresh and watching it,
 *    except below `@types` and where members lie, which nobody looks into.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual directory-event planner for named content changes, replacements and unnamed notifications, checking exact change and refresh plans.
 * @evidence contracts/testing.md#independent-expectations Literal arrays and booleans specify event policy independently of the planner; supplied membership, existence and virtual identity describe the input authority only.
 * @evidence contracts/testing.md#distinguishing-cases Named untracked logs (present or removed), package.json, a declaration moved in versus its content change on Windows, Linux and macOS, a removed member-holding directory, a recursive-backend directory change versus rename, a per-directory backend, an unclassified existing path, an unadmitted versus member-proven mapper extension, a member-holding directory's change on Windows, macOS and Linux, a darwin package.json with old times, an unknown platform keeping the name rules, a read versus a write of every source kind on each platform, and a package.json changed before, after or within the slack of the listing's start, whole-second times keeping FAT's slack and sub-second times a clock lag's (or with no time known), separate a listing from none. A tracked file's named event differs from an unnamed one on each platform. Named missing, empty membership and unrelated named events refresh without a candidate; unnamed events exclude a surviving member outside the subscribed root. Physical/case-alias policy is separately owned by identity units, not simulated as native watch delivery here.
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

    // A new name has one existence, kind and containment decision per event.
    // Reuse the spelling across different observations (#3125).
    const entry = path.join(root, "incoming.ts");
    for (const platform of ["linux", "darwin", "win32"] as const)
      for (const kind of ["file", "absent", "directory"]) {
        let probes = 0;
        let kinds = 0;
        let comparisons = 0;
        let inspections = 0;
        const decision = planCompilerDirectoryWatchEvent({
          changed: entry,
          event: kind === "directory" ? "rename" : "change",
          exists: () => {
            ++probes;
            return kind !== "absent";
          },
          identities: {
            ...identities,
            lexicalIsWithin: (parent, file) => {
              ++comparisons;
              return identities.lexicalIsWithin(parent, file);
            },
          },
          inspectDirectory: () => {
            ++inspections;
            return { directories: [entry], holds: false };
          },
          isDirectory: () => {
            ++kinds;
            return kind === "directory";
          },
          location: root,
          platform,
          trackedFiles,
        });
        assert.deepEqual(
          decision,
          kind === "directory"
            ? { changes: [], observe: [entry], refresh: false }
            : { changes: [], refresh: true },
        );
        assert.deepEqual(
          [probes, kinds, inspections],
          [1, Number(kind !== "absent"), Number(kind === "directory")],
          `repeated directory probes for ${platform} ${kind}`,
        );
        assert.ok(comparisons <= trackedFiles.size, "repeated containment");
      }

    // A different key can still lead to the very same spelling (#3127).
    const windows = createProjectInputPathIdentityContext({
      caseSensitive: () => undefined,
      platform: "win32",
      realpath: (file) => file,
    });
    const member = "D:\\Work\\Main.ts";
    for (const previous of [member, member.toLowerCase()]) {
      const held = new Map([[previous, member]]);
      for (const trackedIndex of [
        undefined,
        CompilerTrackedFilesIndex.create(held, "win32"),
      ])
        assert.deepEqual(
          planCompilerDirectoryWatchEvent({
            changed: member,
            event: "rename",
            exists: (file) => file === member,
            identities: windows,
            location: "D:\\Work",
            platform: "win32",
            trackedFiles: held,
            trackedIndex,
          }),
          { changes: [member], refresh: false },
          "literal survivor mistaken for a possible alias",
        );
    }

    for (const platform of ["linux", "darwin", "win32"] as const)
      for (const event of ["change", "rename"]) {
        assert.deepEqual(
          planCompilerDirectoryWatchEvent({
            changed: source,
            event,
            exists,
            identities,
            location: root,
            platform,
            trackedFiles,
          }),
          { changes: [source], refresh: false },
          `${platform}: a named ${event} of a tracked file`,
        );
        assert.deepEqual(
          planCompilerDirectoryWatchEvent({
            event,
            exists,
            identities,
            location: root,
            platform,
            trackedFiles,
          }),
          { changes: [source, config], refresh: true },
          `${platform}: an unnamed ${event}`,
        );
      }
    assert.deepEqual(
      planCompilerDirectoryWatchEvent({
        event: "rename",
        exists: (location) => location === config,
        identities,
        location: root,
        platform: "linux",
        trackedFiles,
      }),
      { changes: [config], refresh: true },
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
      { changes: [], refresh: true },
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
      { changes: [], refresh: true },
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
      { changes: [], refresh: true },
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
    // A content event of a surviving untracked file lists only when the file
    // changed since the listing behind the membership started (#2015, #2018):
    // a read, such as the last-access update Windows reports for a compiler
    // reading a file, moves neither the modification nor the change time.
    // Without times to read it lists, and macOS FSEvents can report a file
    // copied in as change, so there the name rules decide.
    const listedAt = 1_000_000;
    const timed = (props: {
      changed: string;
      changedAt?: number;
      readSince?: number;
      event?: string;
      platform?: NodeJS.Platform;
    }) =>
      planCompilerDirectoryWatchEvent({
        changed: props.changed,
        ...("changedAt" in props
          ? { contentChangedAt: () => props.changedAt }
          : {}),
        event: props.event ?? "change",
        exists: () => true,
        isDirectory: () => false,
        identities,
        location: root,
        platform: props.platform ?? "win32",
        ...("readSince" in props ? { readSince: props.readSince } : {}),
        trackedFiles,
      }).refresh;
    for (const platform of ["win32", "darwin", "linux"] as const)
      for (const name of [
        "types.d.ts",
        "sibling.ts",
        "vendor.js",
        path.join("pkg", "package.json"),
      ]) {
        const changed = path.join(root, name);
        assert.equal(
          timed({
            changed,
            changedAt: listedAt - 60_000,
            readSince: listedAt,
            platform,
          }),
          platform === "darwin",
          platform === "darwin"
            ? `darwin: ${name} may have been copied in`
            : `${platform}: a read of ${name} lists nothing`,
        );
        assert.equal(
          timed({
            changed,
            changedAt: listedAt + 1,
            readSince: listedAt,
            platform,
          }),
          true,
          `${platform}: a write to ${name} after the listing lists`,
        );
        assert.equal(
          timed({ changed, platform }),
          true,
          `${platform}: ${name} without times lists`,
        );
      }
    const manifest = path.join(root, "pkg", "package.json");
    const json = (props: {
      changedAt?: number;
      readSince?: number;
      event?: string;
    }) => timed({ changed: manifest, ...props });
    // A whole-second time may come from FAT's two-second granularity, so two
    // seconds of slack cover it; a sub-second time proves a finer one.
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
      json({ changedAt: listedAt - 1_000, readSince: listedAt }),
      true,
      "a whole-second write within FAT's slack of the listing lists",
    );
    assert.equal(
      json({ changedAt: listedAt - 1_500, readSince: listedAt }),
      false,
      "a sub-second write well before the listing lists nothing",
    );
    assert.equal(
      json({ changedAt: listedAt - 50.5, readSince: listedAt }),
      true,
      "a sub-second write within a coarse clock's lag of the listing lists",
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
    // A platform whose backend is not known to report structure as rename
    // keeps the name rules whatever the times.
    assert.equal(
      timed({
        changed: path.join(root, "sibling.ts"),
        changedAt: listedAt - 60_000,
        readSince: listedAt,
        platform: "freebsd",
      }),
      true,
      "freebsd: an unknown backend keeps the name rules",
    );
    assert.equal(
      timed({ changed: log, changedAt: listedAt + 1, readSince: listedAt }),
      false,
      "a written log was never compiler input",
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
    for (const platform of ["win32", "darwin"] as const)
      assert.equal(
        plan({ changed: empty, isDirectory: isEmpty, platform }),
        false,
        `${platform}: a recursive backend reports a directory's entries itself`,
      );
    // What a created directory holds decides, unless a name or a member does.
    const typed = path.join(root, "node_modules", "@types", "dep");
    for (const [created, holds, expected] of [
      [empty, false, { changes: [], observe: [empty], refresh: false }],
      [empty, true, { changes: [], refresh: true }],
      [typed, undefined, { changes: [], refresh: true }],
      [directory, undefined, { changes: [], refresh: true }],
    ] as const)
      assert.deepEqual(
        planCompilerDirectoryWatchEvent({
          changed: created,
          event: "rename",
          exists: () => true,
          identities,
          inspectDirectory: (inspected, extensions) => {
            assert.ok(holds !== undefined, `${created} is not looked into`);
            assert.equal(inspected, created);
            assert.deepEqual([...extensions].sort(), [".json", ".ts"]);
            return { directories: [created], holds };
          },
          isDirectory: (location) => location === created,
          location: root,
          platform: "linux",
          trackedFiles,
        }),
        expected,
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
    for (const platform of ["win32", "darwin"] as const)
      assert.equal(
        planCompilerDirectoryWatchEvent({
          changed: mapped,
          contentChangedAt: () => listedAt - 60_000,
          event: "change",
          exists: () => true,
          isDirectory: () => false,
          identities,
          location: root,
          platform,
          readSince: listedAt,
          trackedFiles: admitted,
        }).refresh,
        platform === "darwin",
        platform === "darwin"
          ? "unless FSEvents may have reported a copy as change"
          : "but a read of it moves nothing",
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
      { changes: [source], refresh: true },
    );
  };
