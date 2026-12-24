import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { locateUnresolvedImports } from "../../../../../packages/ttsc/src/launcher/internal/watch/locateUnresolvedImports";
import { unresolvedImportPlaces } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportPlaces";
import { unresolvedImportsOf } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportsOf";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import type { ITtscCompilerDiagnostic } from "../../../../../packages/ttsc/src/structures/ITtscCompilerDiagnostic";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch hears the file an unresolved import waits for, wherever
 * the compiler looked for it.
 *
 * A project that imports a missing file outside its root stayed failed after
 * the file was created: no Program member stands there, so no watcher did
 * either (samchon/ttsc#2231). `tsc --watch` watches its failed lookups.
 *
 * 1. Read the places from the compiler's trace of the unresolved imports: a
 *    manifest counts with the metadata it had, a resolved import's lookups do
 *    not count, and no missing manifest or package directory above the project
 *    does.
 * 2. Report a build that left three imports unresolved: a file missing in a
 *    directory beside the project, one whose directories are missing too, and a
 *    package. One question to the compiler yields one watcher for each, none
 *    recursive, and an unrelated file beside a place starts nothing. Report the
 *    same imports again: nothing is asked and no watcher moves, except that of
 *    a directory another one has replaced.
 * 3. Create the first missing directory: the watch moves into it without a build.
 *    Create the second: the watch moves on, and another file in it starts a
 *    build, whose report asks again. Create one file right after that answer
 *    and install the package before the next one, both without an event: each
 *    starts one build. Create the last file: its event starts a build under its
 *    path. Remove its directories, and create them while the watch above them
 *    opens: a build starts without an event.
 * 4. Name a place that exists already, twice: one build starts, not one for every
 *    report. Remove the imports, which the edit's event tells: every watcher of
 *    the places closes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production trace reader, places and topology act on real files; the compiler's trace and the watch events are authored, and the events reach the topology through a watcher it holds.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes the nearest existing directory of each import and the file that resolves it, and the trace's sentences are the compiler's own diagnostic texts. The diagnostics carry a localized text with no path in it.
 * @evidence contracts/testing.md#distinguishing-cases A present, a partly missing and a package directory; an unrelated name beside a place; an equal report against a moved one; a file that appears before the question, after its answer and with an event. On the unrepaired code nothing outside the project is watched.
 * @evidence contracts/testing.md#execution-ownership One in-process topology over a test-owned directory with recorded subscriptions; no compiler starts.
 */
export const test_watch_topology_hears_where_an_unresolved_import_would_appear =
  async (): Promise<void> => {
    const base = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-unresolved-"),
    );
    const at = (...parts: string[]): string => path.join(base, ...parts);
    const write = (location: string, text: string): string => {
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, text, "utf8");
      return location;
    };
    const root = at("project");
    const main = write(
      at("project", "src", "main.ts"),
      [
        'import "../../generated/deep/value";',
        'import "../../shared/value";',
        'import "absent-package";',
      ].join("\n"),
    );
    const tsconfig = write(
      at("project", "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution: "bundler",
          noEmit: true,
          noLib: true,
          types: [],
        },
        include: ["src"],
      }),
    );
    fs.mkdirSync(at("shared"));
    // The package's folder stands already, so its file adds no entry to the
    // directory of packages, which the topology hears by itself.
    fs.mkdirSync(at("node_modules", "absent-package"), { recursive: true });
    // One as new as the compiler's run may have been missing when it looked.
    await waitPastFileTimeSlack(base);

    const unresolved = (start: number): string =>
      unresolvedImportsOf(
        ["generated", "shared", "absent"].map(
          (name): ITtscCompilerDiagnostic => ({
            category: "error",
            code: 2307,
            file: main,
            messageText: `${name}: 모듈을 찾을 수 없습니다.`,
            start,
          }),
        ),
      );
    assert.equal(unresolved(0), unresolved(40), "an edit above moves nothing");
    for (const [code, name] of [
      [2664, "an augmentation of a missing module"],
      [2665, "an augmentation of an untyped module"],
      [7016, "a module without declarations"],
      [6053, "a missing referenced file"],
      [6231, "a missing reference without an extension"],
    ] as const)
      assert.notEqual(
        unresolvedImportsOf([
          { category: "error", code, file: main, messageText: name },
        ]),
        "",
        `${name} is waited for`,
      );
    assert.equal(
      unresolvedImportsOf([
        { category: "error", code: 2322, file: main, messageText: "type" },
      ]),
      "",
    );

    // What the compiler says of each import while its file is missing.
    const traces: [specifier: string, target: string, lines: string[]][] = [
      [
        "../../generated/deep/value",
        at("generated", "deep", "value.ts"),
        [
          `File '${at("generated", "deep", "value.ts")}' does not exist.`,
          `Directory '${at("generated", "deep")}' does not exist, skipping all lookups in it.`,
        ],
      ],
      [
        "../../shared/value",
        at("shared", "value.ts"),
        [
          `File '${at("shared", "value.ts")}' does not exist.`,
          `File '${at("shared", "value.d.ts")}' does not exist.`,
        ],
      ],
      [
        "absent-package",
        at("node_modules", "absent-package", "index.d.ts"),
        [
          `File '${path.join(root, "package.json")}' does not exist according to earlier cached lookups.`,
          `File '${at("package.json")}' does not exist.`,
          `File '${path.join(path.dirname(base), "package.json")}' does not exist.`,
          `Directory '${path.join(root, "node_modules")}' does not exist, skipping all lookups in it.`,
          `File '${at("node_modules", "absent-package.ts")}' does not exist.`,
          `Directory '${path.join(path.dirname(base), "node_modules")}' does not exist, skipping all lookups in it.`,
        ],
      ],
    ];
    // A file that stands there, though the compiler makes nothing of it.
    let ignored: string | undefined;
    const compile = (): ReturnType<typeof locateUnresolvedImports> => {
      const files = [main];
      const lines = [
        // A resolved import's lookups are of no interest.
        `======== Resolving module './resolved' from '${main}'. ========`,
        `File '${at("elsewhere", "resolved.ts")}' does not exist.`,
        `======== Module name './resolved' was successfully resolved to '${main}'. ========`,
      ];
      for (const [specifier, target, steps] of traces) {
        lines.push(
          `======== Resolving module '${specifier}' from '${main}'. ========`,
        );
        if (fs.existsSync(target)) files.push(target);
        else
          lines.push(
            ...steps.filter((step) => !fs.existsSync(/'(.+)'/.exec(step)![1]!)),
            `======== Module name '${specifier}' was not resolved. ========`,
          );
      }
      if (ignored !== undefined)
        lines.push(
          `======== Resolving module '../../shared/ignored' from '${main}'. ========`,
          `File '${ignored}' does not exist.`,
          "======== Module name '../../shared/ignored' was not resolved. ========",
        );
      return { files, places: unresolvedImportPlaces(lines, root, Date.now()) };
    };

    // A manifest the compiler read counts with the metadata it had.
    const manifest = write(at("shared", "broken", "package.json"), "{}\n");
    const broken = [
      `======== Resolving module '../../shared/broken' from '${main}'. ========`,
      `Found 'package.json' at '${manifest}'.`,
      "======== Module name '../../shared/broken' was not resolved. ========",
    ];
    const [read] = unresolvedImportPlaces(broken, root, Date.now() + 5_000);
    assert.ok(read !== undefined && read.kind === "manifest");
    assert.equal(read.path, manifest);
    assert.equal(UnresolvedImportPlace.moved(read), false);
    write(manifest, '{ "main": "index.ts" }\n');
    assert.equal(UnresolvedImportPlace.moved(read), true, "an edit moves it");
    assert.ok(
      unresolvedImportPlaces(broken, root, 0).every(
        UnresolvedImportPlace.moved,
      ),
      "one written after the run began may have been read before",
    );

    const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
      watchDirectoryThroughFsWatch,
    );
    const changes: WatchInputChange[] = [];
    let asked = 0;
    let afterAnswer: (() => void) | undefined;
    let afterOpening: ((location: string) => void) | undefined;
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig,
      },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      (location, recursive, listener) => {
        const watcher = openDirectoryWatch(location, recursive, listener);
        afterOpening?.(location);
        return watcher;
      },
      openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      undefined,
      undefined,
      async () => {
        ++asked;
        const answer = compile();
        afterAnswer?.();
        afterAnswer = undefined;
        return answer;
      },
    );
    /** What the topology hears outside the project whatever is unresolved. */
    const packages = at("node_modules");
    /** What is watched outside the project. */
    const outside = (): string[] =>
      watchers
        .filter(
          ({ active, location }) =>
            active &&
            location !== root &&
            !location.startsWith(root + path.sep),
        )
        .map(({ location, recursive }) => {
          assert.equal(recursive, false, `${location} is not recursive`);
          return location;
        })
        .sort();
    const settled = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    const report = (imports: string): Promise<WatchInputChange[]> => {
      topology.followUnresolvedImports(imports);
      return settled();
    };
    const event = (entry: string): Promise<WatchInputChange[]> => {
      deliverWatchEvent(watchers, entry, "rename");
      return settled();
    };
    const build = (location?: string): WatchInputChange[] => [
      {
        invalidate: true,
        kind: "compiler",
        ...(location === undefined ? {} : { path: location }),
      },
    ];
    try {
      topology.refresh(false);
      assert.deepEqual(await settled(), []);
      assert.deepEqual(outside(), [packages]);

      assert.deepEqual(await report(unresolved(0)), []);
      assert.equal(asked, 1);
      const places = [packages, base, packages, at("shared")].sort();
      assert.deepEqual(outside(), places);
      assert.deepEqual(await event(write(at("shared", "other.ts"), "")), []);

      const opened = watchers.length;
      assert.deepEqual(await report(unresolved(40)), []);
      assert.equal(asked, 1, "the same imports ask nothing");
      assert.equal(watchers.length, opened);
      assert.deepEqual(outside(), places);

      // A watch stays with the directory it was opened on.
      const replaced = watchers.filter(
        ({ active, location }) => active && location === at("shared"),
      );
      assert.equal(replaced.length, 1);
      fs.renameSync(at("shared"), at("shared-gone"));
      fs.mkdirSync(at("shared"));
      assert.deepEqual(await report(unresolved(40)), []);
      assert.equal(replaced[0]!.active, false);
      assert.deepEqual(outside(), places, "the new directory is watched");
      assert.equal(asked, 1);

      fs.mkdirSync(at("generated"));
      assert.deepEqual(await event(at("generated")), []);
      assert.deepEqual(
        outside(),
        [packages, at("generated"), packages, at("shared")].sort(),
      );
      fs.mkdirSync(at("generated", "deep"));
      assert.deepEqual(
        await event(at("generated", "deep")),
        [],
        "an empty directory resolves nothing",
      );
      assert.deepEqual(
        outside(),
        [packages, at("generated", "deep"), packages, at("shared")].sort(),
      );
      assert.deepEqual(
        await event(write(at("generated", "deep", "other.ts"), "")),
        build(),
      );

      const shared = at("shared", "value.ts");
      afterAnswer = () => write(shared, "export {};\n");
      assert.deepEqual(
        await report(unresolved(0)),
        build(shared),
        "a file created after the answer needs no event",
      );
      assert.equal(asked, 2);

      const installed = write(
        at("node_modules", "absent-package", "index.d.ts"),
        "export {};\n",
      );
      topology.refresh(true, [main, shared], undefined, Date.now() + 5_000);
      assert.deepEqual(await settled(), []);
      assert.deepEqual(
        await report(unresolved(0)),
        build(installed),
        "an import that resolves by the time of the question starts a build",
      );
      assert.equal(asked, 3);

      const generated = write(
        at("generated", "deep", "value.ts"),
        "export {};\n",
      );
      assert.deepEqual(await event(generated), build(generated));

      fs.rmSync(at("generated"), { recursive: true });
      const member = async (...files: string[]): Promise<void> => {
        topology.refresh(true, files, undefined, Date.now() + 5_000);
        assert.deepEqual(await settled(), []);
      };
      await member(main, shared, installed);
      afterOpening = (location) => {
        if (location !== base) return;
        afterOpening = undefined;
        write(generated, "export {};\n");
      };
      assert.deepEqual(
        await report(unresolved(0)),
        build(),
        "what appears before the watch opens needs no event",
      );
      assert.equal(asked, 4);

      await member(main, shared, installed, generated);
      ignored = write(at("shared", "ignored.ts"), "");
      assert.deepEqual(await report(unresolved(0)), build(ignored));
      assert.equal(asked, 5);
      assert.deepEqual(
        await report(unresolved(0)),
        [],
        "a place the compiler makes nothing of builds once",
      );
      assert.equal(asked, 6);

      write(main, "export {};\n");
      deliverWatchEvent(watchers, main, "change");
      assert.deepEqual(await settled(), [{ kind: "compiler", path: main }]);
      topology.refresh(false, [main], undefined, Date.now() + 5_000);
      assert.deepEqual(await report(""), []);
      assert.deepEqual(outside(), [packages], "nothing is left to wait for");
      assert.equal(asked, 6);
    } finally {
      topology.close();
      assert.ok(watchers.every(({ active }) => !active));
    }
  };
