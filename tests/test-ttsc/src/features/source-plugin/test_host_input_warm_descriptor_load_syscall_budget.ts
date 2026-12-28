import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeFilesystem } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeFilesystem";
import { HostInputObservationPhase } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputObservationPhase";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";

const PROBE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".node",
] as const;

const DIRECTORY_HASH = crypto
  .createHash("sha256")
  .update("ttsc:host-input:directory\0")
  .digest("hex");

/**
 * Whether the host's guarded read refuses links, which is POSIX, or cannot,
 * which is Windows. Both hold on every platform once the answer is supplied.
 */
const LANES = [
  { name: "refusing links", refusesLinks: true },
  { name: "following links", refusesLinks: false },
] as const;

type Operations = HostInputObservationPhase.FilesystemOperations;

interface SyscallCounts {
  closedDirectories: number;
  entries: number;
  lstatPaths: string[];
  openedDirectories: number;
  realpathPaths: string[];
  statPaths: string[];
}

/** An error the filesystem gives for `code`. */
function failure(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/** This host's calls in one lane, where the guarded read refuses links. */
function laneOperations(refusesLinks: boolean): Operations {
  return {
    lstatSync: fs.lstatSync,
    statSync: fs.statSync,
    opendirSync: fs.opendirSync,
    // Windows has no open that refuses a link, so its refusal is made here.
    readFile: (file, noFollow) => {
      if (noFollow === true && fs.lstatSync(file).isSymbolicLink())
        throw failure("ELOOP");
      return RuntimeFilesystem.readObservedRegularFile(file, noFollow);
    },
    realpath: RuntimeFilesystem.realpathWitness,
    refusesLinks,
  };
}

/** The same calls, with the work each one is asked for. */
function counted(operations: Operations): {
  counts: SyscallCounts;
  operations: Operations;
} {
  const counts: SyscallCounts = {
    closedDirectories: 0,
    entries: 0,
    lstatPaths: [],
    openedDirectories: 0,
    realpathPaths: [],
    statPaths: [],
  };
  return {
    counts,
    operations: {
      ...operations,
      lstatSync: ((file: fs.PathLike, options?: fs.StatSyncOptions) => {
        counts.lstatPaths.push(String(file));
        return operations.lstatSync(file, options);
      }) as typeof fs.lstatSync,
      statSync: ((file: fs.PathLike, options?: fs.StatSyncOptions) => {
        counts.statPaths.push(String(file));
        return operations.statSync(file, options);
      }) as typeof fs.statSync,
      opendirSync: (file, options) => {
        const directory = operations.opendirSync(file, options);
        counts.openedDirectories++;
        return scanned(directory, {
          read: (entry) => {
            counts.entries++;
            return entry;
          },
          closed: () => {
            counts.closedDirectories++;
          },
        });
      },
      realpath: (file) => {
        counts.realpathPaths.push(String(file));
        return operations.realpath(file);
      },
    },
  };
}

/** A directory scan whose entries and close pass through `observer`. */
function scanned(
  directory: fs.Dir,
  observer: {
    closed?: () => void;
    read?: (entry: fs.Dirent | null) => fs.Dirent | null;
  },
): fs.Dir {
  return {
    readSync: () => {
      const entry = directory.readSync();
      return observer.read === undefined ? entry : observer.read(entry);
    },
    closeSync: () => {
      directory.closeSync();
      observer.closed?.();
    },
  } as fs.Dir;
}

/**
 * The calls of a lane during which `replace` changes the tree once: after the
 * directory was listed when links are refused, before the first file is read
 * when they are not.
 */
function replacedAtReadBoundary(
  refusesLinks: boolean,
  listed: string,
  firstFile: string,
  replace: () => void,
): { operations: Operations; replaced: () => boolean } {
  const operations = laneOperations(refusesLinks);
  let replaced = false;
  const once = (): void => {
    if (replaced) return;
    replaced = true;
    replace();
  };
  return {
    replaced: () => replaced,
    operations: refusesLinks
      ? {
          ...operations,
          opendirSync: (file, options) => {
            const directory = operations.opendirSync(file, options);
            return String(file) === listed
              ? scanned(directory, { closed: once })
              : directory;
          },
        }
      : {
          ...operations,
          readFile: (file, noFollow) => {
            if (file === firstFile) once();
            return operations.readFile(file, noFollow);
          },
        },
  };
}

/**
 * Verifies a warm descriptor cache load proves absent candidates with one
 * lstat, skips descendants of missing or non-directory parents, and resolves
 * each ancestor directory once per phase with exact on-disk casing.
 *
 * A warm descriptor load checks hundreds of absent module-resolution candidates
 * plus present files in shared directories. Probing every candidate with both
 * statSync and lstatSync, re-statting children under regular files or missing
 * directories, and walking ancestor paths on every file multiplied launch
 * syscalls. Hosts differ only in whether a read can refuse a link, which is
 * supplied here, so every platform holds both lanes.
 *
 * 1. Persist a descriptor evaluation containing present files, directories,
 *    symlinks, absent extension siblings, absent children under regular files,
 *    and absent children under missing directories, then read it in each lane
 *    through counted filesystem calls.
 * 2. Verify absent candidates pay one lstatSync and zero statSync, descendants of
 *    missing or non-directory parents pay zero syscalls, symlink parents never
 *    short-circuit, and a dense batch shares the directory's native realpath.
 * 3. Replace a parent and a leaf between the listing and the reads and verify the
 *    recorded answer is refused.
 * 4. Compare native spellings for case and Unicode variants. Verify sparse inputs
 *    skip listing, wide directories stop at their budget and refused listings
 *    fall back. Withdraw search permission from listed files and create an
 *    absent parent, and verify both refuse the record.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the descriptor cache and host input helpers with native files, directories, links, absent candidates and Unicode names. Observes the calls asked of the filesystem and whether phases keep a complete listing, skip the listing or discard it as too wide or refused.
 * @evidence contracts/testing.md#independent-expectations Computes SHA-256 from authored bytes and physical paths with direct native realpath; call counters and phase observations distinguish absent, dense, sparse and wide work.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts both link lanes over cold and warm dense batches, equal-byte parent and leaf replacements at the read boundary, file, directory, symlink and absent ancestry cases, case variants, normalized names, sparse versus wide batches, granted versus refused permissions, and post-phase creation.
 * @evidence contracts/testing.md#execution-ownership Calls maintained cache and host-input helpers directly over an owned temporary directory removed in finally. Every authored filesystem answer is a parameter of one phase, and no compiler, Go tool or subprocess starts.
 */
export function test_host_input_warm_descriptor_load_syscall_budget(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-warm-descriptor-syscalls-")),
  );
  const failures: Error[] = [];
  const links: string[] = [];
  const check = (
    name: string,
    operation: (refusesLinks: boolean, home: string) => void,
  ): void => {
    for (const [index, lane] of LANES.entries())
      try {
        const home = path.join(root, `lane${index}`);
        fs.mkdirSync(home, { recursive: true });
        operation(lane.refusesLinks, home);
      } catch (cause) {
        failures.push(new Error(`${name} (${lane.name})`, { cause }));
      }
  };
  const digest = (bytes: string): string =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  /** A phase observing through one lane of this host's calls. */
  const lanePhase = (refusesLinks: boolean) =>
    HostInputObservationPhase.create(laneOperations(refusesLinks));

  try {
    const dist = path.join(root, "dist");
    const sub = path.join(dist, "sub");
    fs.mkdirSync(sub, { recursive: true });

    const presentFiles: string[] = [];
    const expectedHashes: Record<string, string | null> = {};
    const expectedRealpaths: Record<string, string | null> = {};

    for (let i = 0; i < 6; i++) {
      const file = path.join(dist, `mod${i}.js`);
      const content = `module.exports = ${i};\n`;
      fs.writeFileSync(file, content, "utf8");
      presentFiles.push(file);
      expectedHashes[file] = digest(content);
      expectedRealpaths[file] = fs.realpathSync.native(file);
    }

    const mixedCase = path.join(dist, "MixedCase.js");
    const mixedContent = "module.exports = 'mixed';\n";
    fs.writeFileSync(mixedCase, mixedContent, "utf8");
    expectedHashes[mixedCase] = digest(mixedContent);
    expectedRealpaths[mixedCase] = fs.realpathSync.native(mixedCase);

    const nested = path.join(sub, "nested.js");
    const nestedContent = "module.exports = 'nested';\n";
    fs.writeFileSync(nested, nestedContent, "utf8");
    expectedHashes[sub] = DIRECTORY_HASH;
    expectedRealpaths[sub] = fs.realpathSync.native(sub);
    expectedHashes[nested] = digest(nestedContent);
    expectedRealpaths[nested] = fs.realpathSync.native(nested);

    let fileLink: string | undefined;
    const dirLink = path.join(dist, "dir-link");
    const brokenLink = path.join(dist, "broken-link.js");
    const windows = process.platform === "win32";
    const fileLinkPath = path.join(dist, "file-link.js");
    try {
      fs.symlinkSync(presentFiles[0]!, fileLinkPath, "file");
      links.push(fileLinkPath);
      fileLink = fileLinkPath;
    } catch (cause) {
      if (!windows || (cause as NodeJS.ErrnoException).code !== "EPERM")
        throw cause;
    }
    fs.symlinkSync(sub, dirLink, windows ? "junction" : "dir");
    links.push(dirLink);
    fs.symlinkSync(
      path.join(dist, "no-such-target"),
      brokenLink,
      windows ? "junction" : "file",
    );
    links.push(brokenLink);

    expectedHashes[dirLink] = DIRECTORY_HASH;
    expectedRealpaths[dirLink] = expectedRealpaths[sub]!;
    expectedHashes[brokenLink] = null;
    expectedRealpaths[brokenLink] = null;

    // Children under symlink parents must NOT be short-circuited by the parent.
    const underDirLinkPresent = path.join(dirLink, "nested.js");
    const underDirLinkAbsent = path.join(dirLink, "missing.js");
    expectedHashes[underDirLinkPresent] = digest(nestedContent);
    expectedRealpaths[underDirLinkPresent] =
      fs.realpathSync.native(underDirLinkPresent);
    expectedHashes[underDirLinkAbsent] = null;
    expectedRealpaths[underDirLinkAbsent] = null;
    const underFileLinkAbsent =
      fileLink === undefined ? undefined : path.join(fileLink, "index.js");
    if (fileLink !== undefined && underFileLinkAbsent !== undefined) {
      expectedHashes[fileLink] = expectedHashes[presentFiles[0]!]!;
      expectedRealpaths[fileLink] = expectedRealpaths[presentFiles[0]!]!;
      expectedHashes[underFileLinkAbsent] = null;
      expectedRealpaths[underFileLinkAbsent] = null;
    }

    const independentAbsent: string[] = [];
    const underRegularFileAbsent: string[] = [];
    const underMissingDirAbsent: string[] = [];

    for (const file of presentFiles) {
      for (const ext of PROBE_EXTENSIONS) {
        const sibling = file + ext;
        independentAbsent.push(sibling);
        expectedHashes[sibling] = null;
        expectedRealpaths[sibling] = null;
      }
      for (const child of [
        path.join(file, "package.json"),
        ...PROBE_EXTENSIONS.map((ext) => path.join(file, `index${ext}`)),
      ]) {
        underRegularFileAbsent.push(child);
        expectedHashes[child] = null;
        expectedRealpaths[child] = null;
      }
    }

    for (let i = 0; i < 3; i++) {
      const missingBase = path.join(dist, `absent${i}`);
      independentAbsent.push(missingBase);
      expectedHashes[missingBase] = null;
      expectedRealpaths[missingBase] = null;
      for (const child of [
        path.join(missingBase, "package.json"),
        ...PROBE_EXTENSIONS.map((ext) => path.join(missingBase, `index${ext}`)),
      ]) {
        underMissingDirAbsent.push(child);
        expectedHashes[child] = null;
        expectedRealpaths[child] = null;
      }
    }

    const inputs = Object.keys(expectedHashes).sort();
    const evaluation: PluginDescriptorEvaluationCache.IEvaluation = {
      descriptor: { name: "warm-syscalls", hostInputHashes: {} },
      hostInputHashes: expectedHashes,
      hostInputRealpaths: expectedRealpaths,
      inputs,
      observationsComplete: true,
    };
    const entry = path.join(root, "descriptor-cache.json");
    PluginDescriptorEvaluationCache.write(entry, evaluation);

    check(
      "a fresh dense batch uses the host's qualified observation lane",
      (refusesLinks) => {
        const missing = independentAbsent[0]!;
        const fallback = [
          missing,
          dirLink,
          ...(fileLink === undefined ? [] : [fileLink]),
        ];
        const files = [...presentFiles, ...fallback];
        const { counts, operations } = counted(laneOperations(refusesLinks));
        const cold = HostInputObservationPhase.create(operations);
        assert.deepEqual(
          hashHostInputPaths(files, cold),
          Object.fromEntries(files.map((file) => [file, expectedHashes[file]])),
        );
        assert.deepEqual(
          realpathHostInputPaths(files, cold),
          Object.fromEntries(
            files.map((file) => [file, expectedRealpaths[file]]),
          ),
        );
        assert.deepEqual(counts.lstatPaths, refusesLinks ? fallback : files);
        assert.deepEqual(
          counts.realpathPaths.filter((file) => presentFiles.includes(file)),
          [],
        );
        const phase = lanePhase(refusesLinks);
        const first = presentFiles[0]!;
        const priorHash = digest("a prior observation");
        phase.hashes.set(first, priorHash);
        assert.equal(hashHostInputPaths(files, phase)[first], priorHash);
      },
    );

    check("warm descriptor cache read meets syscall budget", (refusesLinks) => {
      const { counts, operations } = counted(laneOperations(refusesLinks));
      assert.deepEqual(
        PluginDescriptorEvaluationCache.read(
          entry,
          HostInputObservationPhase.create(operations),
        ),
        evaluation,
      );

      // (a) Among host inputs only the link targets require statSync.
      assert.deepEqual(
        counts.statPaths.filter((file) => !links.includes(file)),
        [],
        "absent and non-symlink paths need no statSync",
      );

      // (a) Every independent absent candidate is observed with exactly one lstatSync.
      const lstatByPath = new Map<string, number>();
      for (const file of counts.lstatPaths)
        lstatByPath.set(file, (lstatByPath.get(file) ?? 0) + 1);
      assert.deepEqual(
        independentAbsent.filter((file) => lstatByPath.get(file) !== 1),
        [],
        "one lstatSync proves an independent absent candidate",
      );

      // (b) Descendants of non-directory regular files and missing bases pay 0 syscalls.
      assert.deepEqual(
        [...underRegularFileAbsent, ...underMissingDirAbsent].filter((file) =>
          lstatByPath.has(file),
        ),
        [],
        "descendants of missing or non-directory parents need no lstatSync",
      );

      // (b) Symlink parents must never short-circuit their descendants.
      assert.equal(
        lstatByPath.get(underDirLinkPresent),
        1,
        "child under directory symlink must be observed",
      );
      assert.equal(
        lstatByPath.get(underDirLinkAbsent),
        1,
        "absent child under directory symlink must be observed",
      );
      if (underFileLinkAbsent !== undefined)
        assert.equal(
          lstatByPath.get(underFileLinkAbsent),
          1,
          "child under file symlink must not be short-circuited by symlink parent",
        );

      // (c) Non-symlink files in dist/ share the physical parent and listing.
      assert.deepEqual(
        presentFiles.filter((file) => lstatByPath.has(file)),
        refusesLinks ? [] : presentFiles,
        "a host that follows links observes every leaf before grouping realpaths",
      );
      assert.equal(
        counts.realpathPaths.filter((file) => file === dist).length,
        refusesLinks ? 2 : 1,
        "a host that refuses links rechecks its shared parent after the reads",
      );
      assert.deepEqual(
        counts.realpathPaths.filter(
          (file) => presentFiles.includes(file) || file === mixedCase,
        ),
        [],
        "ordinary leaves of a listed directory need no realpath",
      );
      assert.equal(counts.openedDirectories, 1, "dist/ is listed once");
      assert.equal(counts.closedDirectories, 1, "the listing is closed");
    });

    check(
      "a retargeted parent cannot supply a stale physical spelling",
      (refusesLinks, home) => {
        const oldParent = path.join(home, "old-dense-parent");
        const newParent = path.join(home, "new-dense-parent");
        const alias = path.join(home, "dense-parent-alias");
        const kind = windows ? "junction" : "dir";
        fs.mkdirSync(oldParent);
        fs.mkdirSync(newParent);
        fs.symlinkSync(oldParent, alias, kind);
        links.push(alias);
        const names = Array.from({ length: 6 }, (_, index) => `m${index}.js`);
        for (const name of names) {
          fs.writeFileSync(path.join(oldParent, name), "same");
          fs.writeFileSync(path.join(newParent, name), "same");
        }
        const files = names.map((name) => path.join(alias, name));
        const recordedHashes = Object.fromEntries(
          files.map((file) => [file, digest("same")]),
        );
        const recordedPaths = Object.fromEntries(
          files.map((file) => [file, fs.realpathSync.native(file)]),
        );
        const record = path.join(home, "dense-parent-entry.json");
        PluginDescriptorEvaluationCache.write(record, {
          descriptor: { name: "dense-parent", hostInputHashes: {} },
          hostInputHashes: recordedHashes,
          hostInputRealpaths: recordedPaths,
          inputs: files,
          observationsComplete: true,
        });
        assert.notEqual(
          PluginDescriptorEvaluationCache.read(record, lanePhase(refusesLinks)),
          null,
        );
        const boundary = replacedAtReadBoundary(
          refusesLinks,
          oldParent,
          files[0]!,
          () => {
            fs.unlinkSync(alias);
            fs.symlinkSync(newParent, alias, kind);
          },
        );
        assert.equal(
          PluginDescriptorEvaluationCache.read(
            record,
            HostInputObservationPhase.create(boundary.operations),
          ),
          null,
        );
        assert.equal(boundary.replaced(), true, "the replacement took place");
        assert.deepEqual(
          hashHostInputPaths(files, lanePhase(refusesLinks)),
          recordedHashes,
        );
        assert.notDeepEqual(
          realpathHostInputPaths(files, lanePhase(refusesLinks)),
          recordedPaths,
        );
      },
    );

    if (fileLink !== undefined)
      check(
        "a replaced leaf cannot reuse the warm descriptor's identity",
        (refusesLinks, home) => {
          const directory = path.join(home, "dense-leaves");
          const target = path.join(home, "dense-leaf-target.js");
          fs.mkdirSync(directory);
          const files = Array.from({ length: 6 }, (_, index) =>
            path.join(directory, `m${index}.js`),
          );
          for (const file of [...files, target]) fs.writeFileSync(file, "same");
          const leaf = files[0]!;
          const record = path.join(home, "dense-leaf-entry.json");
          PluginDescriptorEvaluationCache.write(record, {
            descriptor: { name: "dense-leaf", hostInputHashes: {} },
            hostInputHashes: hashHostInputPaths(files),
            hostInputRealpaths: realpathHostInputPaths(files),
            inputs: files,
            observationsComplete: true,
          });
          assert.notEqual(
            PluginDescriptorEvaluationCache.read(
              record,
              lanePhase(refusesLinks),
            ),
            null,
          );
          const ordinaryPhase = lanePhase(refusesLinks);
          for (const file of files)
            HostInputObservationPhase.hash(file, ordinaryPhase);
          const boundary = replacedAtReadBoundary(
            refusesLinks,
            directory,
            leaf,
            () => {
              fs.unlinkSync(leaf);
              fs.symlinkSync(target, leaf, "file");
              links.push(leaf);
            },
          );
          assert.equal(
            PluginDescriptorEvaluationCache.read(
              record,
              HostInputObservationPhase.create(boundary.operations),
            ),
            null,
          );
          assert.equal(boundary.replaced(), true, "the replacement took place");
          assert.equal(
            HostInputObservationPhase.realpath(leaf, ordinaryPhase),
            fs.realpathSync.native(leaf),
            "a listed symlink cannot reuse an earlier regular-file classification",
          );
        },
      );

    check(
      "small batches preserve native casing and Unicode normalization",
      (refusesLinks, home) => {
        const names = path.join(home, "names");
        fs.mkdirSync(names);
        const ordinary = Array.from({ length: 6 }, (_, index) =>
          path.join(names, `mod${index}.js`),
        );
        const mixed = path.join(names, "MixedCase.js");
        const unicode = path.join(names, "\u00c9.js");
        const kelvin = path.join(names, "\u212a.js");
        const unicodeDir = path.join(names, "\u00c9-dir");
        for (const file of [...ordinary, mixed, unicode, kelvin])
          fs.writeFileSync(file, "");
        fs.mkdirSync(unicodeDir);
        const paths = [
          ...ordinary,
          mixed,
          path.join(names, "mixedcase.js"),
          path.join(names, "MIXEDCASE.JS"),
          unicode,
          path.join(names, "e\u0301.js"),
          path.join(names, "\u00e9.js"),
          kelvin,
          path.join(names, "k.js"),
          unicodeDir,
          path.join(names, "e\u0301-dir"),
        ];
        const expected = Object.fromEntries(
          paths.map((file) => {
            try {
              return [file, fs.realpathSync.native(file)];
            } catch (error) {
              assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
              return [file, null];
            }
          }),
        );
        const phase = lanePhase(refusesLinks);
        hashHostInputPaths(paths, phase);
        assert.deepEqual(realpathHostInputPaths(paths, phase), expected);
        assert.ok(phase.directoryEntries.get(names), "qualified small listing");
      },
    );

    check(
      "sparse selections and wide directories use native leaf paths",
      (refusesLinks, home) => {
        const wide = path.join(home, "wide");
        fs.mkdirSync(wide);
        for (let i = 0; i < 256; i++)
          fs.writeFileSync(path.join(wide, `other-${i}`), "");
        const nativeOrder: string[] = [];
        const directory = fs.opendirSync(wide);
        try {
          for (
            let item = directory.readSync();
            item !== null;
            item = directory.readSync()
          )
            nativeOrder.push(path.join(wide, item.name));
        } finally {
          directory.closeSync();
        }
        const files = nativeOrder.slice(-3);
        const single = lanePhase(refusesLinks);
        hashHostInputPaths(files.slice(0, 1), single);
        assert.deepEqual(realpathHostInputPaths(files.slice(0, 1), single), {
          [files[0]!]: fs.realpathSync.native(files[0]!),
        });
        assert.equal(single.directoryEntries.size, 0);
        assert.equal(single.directoryRealpaths.size, 0);

        const { counts, operations } = counted(laneOperations(refusesLinks));
        const batch = HostInputObservationPhase.create(operations);
        hashHostInputPaths(files, batch);
        assert.deepEqual(
          realpathHostInputPaths(files, batch),
          Object.fromEntries(
            files.map((file) => [file, fs.realpathSync.native(file)]),
          ),
        );
        assert.deepEqual([...batch.directoryEntries], [[wide, null]]);
        assert.deepEqual(
          {
            closed: counts.closedDirectories,
            entries: counts.entries,
            opened: counts.openedDirectories,
          },
          // Four entries for each of three leaves, and one that proves more.
          { closed: 1, entries: 13, opened: 1 },
        );
      },
    );

    check(
      "native fallback can traverse a directory without listing it",
      (refusesLinks, home) => {
        const searchOnly = path.join(home, "search-only");
        fs.mkdirSync(searchOnly);
        const files = Array.from({ length: 6 }, (_, index) =>
          path.join(searchOnly, `file${index}`),
        );
        for (const file of files) fs.writeFileSync(file, "");
        const phase = HostInputObservationPhase.create({
          ...laneOperations(refusesLinks),
          opendirSync: () => {
            throw failure("EACCES");
          },
        });
        assert.deepEqual(
          hashHostInputPaths(files, phase),
          Object.fromEntries(files.map((file) => [file, digest("")])),
        );
        assert.deepEqual(
          realpathHostInputPaths(files, phase),
          Object.fromEntries(
            files.map((file) => [file, fs.realpathSync.native(file)]),
          ),
        );
        assert.deepEqual([...phase.directoryEntries], [[searchOnly, null]]);
      },
    );

    check(
      "files are observed one by one when their batch proves nothing",
      (refusesLinks, home) => {
        const batch = path.join(home, "batch");
        fs.mkdirSync(batch);
        const files = Array.from({ length: 6 }, (_, index) =>
          path.join(batch, `file${index}`),
        );
        const absent = Object.fromEntries(files.map((file) => [file, null]));
        const phase = lanePhase(refusesLinks);
        assert.deepEqual(hashHostInputPaths(files, phase), absent);
        assert.deepEqual(realpathHostInputPaths(files, phase), absent);

        // The name is valid text, and what an invalid name decodes to.
        files.push(path.join(batch, "\ufffd"));
        for (const file of files) fs.writeFileSync(file, "");
        const operations = laneOperations(refusesLinks);
        for (const observed of [
          operations,
          {
            ...operations,
            realpath: ((file) => {
              if (String(file) === batch) throw failure("EACCES");
              return operations.realpath(file);
            }) as Operations["realpath"],
          },
        ]) {
          const present = HostInputObservationPhase.create(observed);
          assert.deepEqual(
            hashHostInputPaths(files, present),
            Object.fromEntries(files.map((file) => [file, digest("")])),
          );
          assert.deepEqual(
            realpathHostInputPaths(files, present),
            Object.fromEntries(
              files.map((file) => [file, fs.realpathSync.native(file)]),
            ),
          );
        }
      },
    );

    check(
      "decoded dirent names cannot stand in for native replacement characters",
      (refusesLinks, home) => {
        // A POSIX name of one invalid byte decodes to the text of a link that
        // really is named with the replacement character.
        const directory = path.join(home, "byte-names");
        fs.mkdirSync(directory);
        const ordinary = ["first.cjs", "second.cjs", "third.cjs"].map((name) =>
          path.join(directory, name),
        );
        for (const file of ordinary) fs.writeFileSync(file, "");
        const target = path.join(directory, "\ufffd");
        fs.symlinkSync(sub, target, windows ? "junction" : "dir");
        links.push(target);
        const inputs = [...ordinary, target];
        const operations = laneOperations(refusesLinks);
        const phase = HostInputObservationPhase.create({
          ...operations,
          opendirSync: (file, options) =>
            scanned(operations.opendirSync(file, options), {
              read: (item) =>
                item?.name === "\ufffd"
                  ? ({
                      name: item.name,
                      isDirectory: () => false,
                      isFile: () => true,
                    } as fs.Dirent)
                  : item,
            }),
        });
        HostInputObservationPhase.observeRecordedFiles(
          Object.fromEntries(inputs.map((input) => [input, input])),
          Object.fromEntries(inputs.map((input) => [input, digest("")])),
          phase,
        );
        assert.deepEqual(realpathHostInputPaths(inputs, phase), {
          ...Object.fromEntries(ordinary.map((file) => [file, file])),
          [target]: fs.realpathSync.native(sub),
        });
        assert.ok(phase.directoryEntries.get(directory));
      },
    );

    check(
      "enumeration does not prove search permission",
      (refusesLinks, home) => {
        const parent = path.join(home, "list-only");
        fs.mkdirSync(parent);
        const files = ["first", "second", "third"].map((name) =>
          path.join(parent, name),
        );
        for (const file of files) fs.writeFileSync(file, "unreadable");
        const record = path.join(home, "permission-record.json");
        PluginDescriptorEvaluationCache.write(record, {
          descriptor: { hostInputHashes: {} },
          hostInputHashes: Object.fromEntries(
            files.map((file) => [file, null]),
          ),
          hostInputRealpaths: Object.fromEntries(
            files.map((file) => [file, fs.realpathSync.native(file)]),
          ),
          inputs: files,
          observationsComplete: true,
        });
        const operations = laneOperations(refusesLinks);
        const denied = (file: unknown): boolean => files.includes(String(file));
        const unreadable: Operations = {
          ...operations,
          readFile: (file, noFollow) => {
            if (denied(file)) throw failure("EACCES");
            return operations.readFile(file, noFollow);
          },
        };
        assert.notEqual(
          PluginDescriptorEvaluationCache.read(
            record,
            HostInputObservationPhase.create(unreadable),
          ),
          null,
        );
        const unsearchable: Operations = {
          ...unreadable,
          lstatSync: ((file: fs.PathLike, options?: fs.StatSyncOptions) => {
            if (denied(file)) throw failure("EACCES");
            return operations.lstatSync(file, options);
          }) as typeof fs.lstatSync,
          statSync: ((file: fs.PathLike, options?: fs.StatSyncOptions) => {
            if (denied(file)) throw failure("EACCES");
            return operations.statSync(file, options);
          }) as typeof fs.statSync,
          realpath: (file) => {
            if (denied(file)) throw failure("EACCES");
            return operations.realpath(file);
          },
        };
        assert.equal(
          PluginDescriptorEvaluationCache.read(
            record,
            HostInputObservationPhase.create(unsearchable),
          ),
          null,
        );
      },
    );

    check(
      "fresh phase observes newly created parent and child",
      (refusesLinks) => {
        const appearedDir = path.join(dist, "absent0");
        const appearedChild = path.join(appearedDir, "index.ts");
        fs.mkdirSync(appearedDir);
        fs.writeFileSync(appearedChild, "export const x = 1;\n", "utf8");
        try {
          assert.equal(
            PluginDescriptorEvaluationCache.read(
              entry,
              lanePhase(refusesLinks),
            ),
            null,
            "creating a previously absent parent and child must invalidate cache in a fresh phase",
          );
          const freshHashes = hashHostInputPaths(
            [appearedDir, appearedChild],
            lanePhase(refusesLinks),
          );
          assert.equal(freshHashes[appearedDir], DIRECTORY_HASH);
          assert.equal(
            freshHashes[appearedChild],
            digest("export const x = 1;\n"),
          );
        } finally {
          fs.rmSync(appearedDir, { recursive: true, force: true });
        }
        assert.notEqual(
          PluginDescriptorEvaluationCache.read(entry, lanePhase(refusesLinks)),
          null,
          "the record holds again once the created paths are gone",
        );
      },
    );
  } catch (cause) {
    failures.push(new Error("fixture setup", { cause }));
  } finally {
    for (const link of links) fs.unlinkSync(link);
    fs.rmSync(root, { recursive: true, force: true });
  }

  if (failures.length !== 0) {
    throw new AggregateError(
      failures,
      "warm descriptor load syscall budget checks failed",
    );
  }
}
