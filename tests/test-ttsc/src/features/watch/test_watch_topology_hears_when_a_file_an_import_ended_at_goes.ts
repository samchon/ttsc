import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { unresolvedImportPlaces } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportPlaces";
import { unresolvedImportsOf } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportsOf";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch hears when the file an import ended at goes, although the
 * Program holds no such file.
 *
 * An import can end at a file the Program does not load: JavaScript without
 * declarations, a `.tsx` without `jsx`, or the declarations of an arbitrary
 * extension. Deleting that file started no build, since no member stood there.
 *
 * 1. For each kind of file, in a directory outside the project and in one the
 *    topology hears, with the answer of a resident host and with that of the
 *    compiler: rewrite it, then delete it. Only the deletion starts a build,
 *    and it starts one.
 * 2. Report the build that found the file missing, twice: nothing starts while it
 *    stays absent. Create it again: one build starts. Create its declarations:
 *    one more does.
 * 3. Delete the file between the build and the answer: one build starts, and the
 *    same report starts no other.
 * 4. Point a package's manifest at another JavaScript file: one build starts.
 *    Delete that file and create it again: one build each, and the report that
 *    follows at once starts none.
 * 5. Lose the names of the events that deleted a file: one build starts.
 * 6. Leave a path reference missing under a localized report, which the compiler's
 *    listing does not name: its file is waited for.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology, trace reader and places act on real files; the compiler's answers and the watch events are authored.
 * @evidence contracts/testing.md#independent-expectations Each authored change moves what one import resolves to exactly once, or not at all, so the number of builds is known before.
 * @evidence contracts/testing.md#distinguishing-cases A rewrite against a deletion, a heard directory against another one, a host against the compiler, a loss before and after the answer. On the unrepaired code no deletion starts a build.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned directories with recorded subscriptions; no compiler starts.
 */
export async function test_watch_topology_hears_when_a_file_an_import_ended_at_goes(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-ended-import-"),
  );
  const write = (location: string, text: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  /** The compiler's own paths have forward slashes on every system. */
  const spelled = (location: string): string => location.replaceAll("\\", "/");

  /** A project whose one import looks for `declared`, then for `target()`. */
  const open = async (
    name: string,
    answers: "compiler" | "host",
    inspect: (root: string) => {
      code: number;
      declared: (root: string) => string;
      manifest?: string;
      target: () => string;
    },
  ) => {
    const root = path.join(base, name, "project");
    const main = write(path.join(root, "src", "main.ts"), "export {};\n");
    const tsconfig = write(path.join(root, "tsconfig.json"), '{"files":[]}');
    const { code, declared, manifest, target } = inspect(root);
    await waitPastFileTimeSlack(base);
    let asked = 0;
    let afterBuild: (() => void) | undefined;
    // What the last build found, as a resident host remembers it.
    let built: string | undefined;
    const answer = () => {
      ++asked;
      const file = target();
      const stands = fs.existsSync(file);
      const lines = [
        `======== Resolving module 'subject' from '${spelled(main)}'. ========`,
        ...(manifest === undefined
          ? []
          : [
              `Found 'package.json' at '${spelled(manifest)}'.`,
              `File '${spelled(path.dirname(manifest))}.ts' does not exist.`,
            ]),
        ...(fs.existsSync(declared(root))
          ? []
          : [`File '${spelled(declared(root))}' does not exist.`]),
        ...(stands
          ? [
              `File '${spelled(file)}' exists - use it as a name resolution result.`,
              `======== Module name 'subject' was successfully resolved to '${spelled(file)}'. ========`,
            ]
          : [
              `File '${spelled(file)}' does not exist.`,
              "======== Module name 'subject' was not resolved. ========",
            ]),
      ];
      return {
        files: built !== undefined && !stands ? [spelled(built)] : [],
        lines,
      };
    };
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
        onUnresolvedLookups: async () =>
          answers === "host" ? answer() : undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      undefined,
      async () => [main],
      async () => ({
        files: [main],
        places: unresolvedImportPlaces(answer().lines, root, Date.now(), [
          main,
        ]),
      }),
    );
    const settled = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    topology.refresh(false);
    assert.deepEqual(await settled(), []);
    return {
      asked: () => asked,
      /** Report a build that reads the project as it stands now. */
      build: (): Promise<WatchInputChange[]> => {
        const file = target();
        built = fs.existsSync(file) ? file : undefined;
        topology.followUnresolvedImports(
          unresolvedImportsOf([
            {
              category: "error",
              code: built === undefined ? 2307 : code,
              file: main,
              messageText:
                built === undefined
                  ? "'subject' 모듈을 찾을 수 없습니다."
                  : `모듈 'subject'에 대한 선언 파일을 찾을 수 없습니다. '${spelled(built)}'에는 암시적으로 'any' 형식이 포함됩니다.`,
            },
          ]),
        );
        afterBuild?.();
        afterBuild = undefined;
        return settled();
      },
      event: (location: string, kind = "rename") => {
        deliverWatchEvent(recorder.watchers, location, kind);
        return settled();
      },
      lose: () => {
        for (const watcher of [...recorder.watchers])
          if (watcher.active) watcher.listener("rename", null);
        return settled();
      },
      raceWith: (change: () => void) => {
        afterBuild = change;
      },
      topology,
    };
  };
  const once = (location: string): WatchInputChange[] => [
    { invalidate: true, kind: "compiler", path: location },
  ];

  const kinds = [
    ["script.js", "script.d.ts", 7016],
    ["view.tsx", "view.ts", 6142],
    ["sheet.d.css.ts", "sheet.css.ts", 6263],
  ] as const;
  for (const answers of ["host", "compiler"] as const)
    for (const place of ["src", "../shared"])
      for (const [name, declaration, code] of kinds) {
        const message = `${answers} ${place} ${name}`;
        let file = "";
        let declared = "";
        const watch = await open(
          message.replace(/\W+/g, "-"),
          answers,
          (root) => {
            file = write(path.join(root, place, name), "one\n");
            declared = path.join(root, place, declaration);
            return { code, declared: () => declared, target: () => file };
          },
        );
        try {
          // 1.
          assert.deepEqual(await watch.build(), [], message);
          assert.equal(watch.asked(), 1, message);
          write(file, "another content\n");
          assert.deepEqual(await watch.event(file, "change"), [], message);
          assert.equal(watch.asked(), 1, `${message}: an edit asks nothing`);
          fs.rmSync(file);
          assert.deepEqual(await watch.event(file), once(file), message);

          // 2.
          assert.deepEqual(await watch.build(), [], message);
          assert.equal(watch.asked(), 2, message);
          assert.deepEqual(await watch.build(), [], message);
          assert.equal(watch.asked(), 2, message);
          write(file, "again\n");
          assert.deepEqual(await watch.event(file), once(file), message);
          assert.deepEqual(await watch.build(), [], message);
          write(declared, "export {};\n");
          assert.deepEqual(
            await watch.event(declared),
            once(declared),
            message,
          );
          fs.rmSync(declared);

          // 3.
          watch.raceWith(() => fs.rmSync(file));
          assert.deepEqual(
            await watch.build(),
            once(file),
            `${message}: gone before the answer`,
          );
          assert.deepEqual(await watch.build(), [], message);
          assert.deepEqual(await watch.build(), [], message);
        } finally {
          watch.topology.close();
        }
      }

  for (const answers of ["host", "compiler"] as const) {
    // 4.
    for (const place of ["src", "../shared"]) {
      let manifest = "";
      let first = "";
      let second = "";
      const moving = await open(
        `main-${answers}-${place.replace(/\W+/g, "")}`,
        answers,
        (root) => {
          const folder = path.join(root, place, "package");
          first = write(path.join(folder, "one.js"), "");
          second = write(path.join(folder, "two.js"), "");
          manifest = write(
            path.join(folder, "package.json"),
            '{"main":"one.js"}',
          );
          return {
            code: 7016,
            declared: () => path.join(folder, "one.d.ts"),
            manifest,
            target: () =>
              fs.readFileSync(manifest, "utf8").includes("one")
                ? first
                : second,
          };
        },
      );
      const message = `${answers} ${place}: another main`;
      try {
        assert.deepEqual(await moving.build(), [], message);
        write(manifest, '{ "main": "two.js" }');
        assert.deepEqual(
          await moving.event(manifest, "change"),
          once(manifest),
          message,
        );
        await waitPastFileTimeSlack(base);
        assert.deepEqual(await moving.build(), [], message);
        fs.rmSync(first);
        assert.deepEqual(await moving.event(first), [], "no import ends there");
        fs.rmSync(second);
        assert.deepEqual(await moving.event(second), once(second), message);
        assert.deepEqual(
          await moving.build(),
          [],
          `${message}: the package was looked in, however new its change is`,
        );
        write(second, "");
        assert.deepEqual(await moving.event(second), once(second), message);
        assert.deepEqual(await moving.build(), [], `${message}: it returned`);
      } finally {
        moving.topology.close();
      }
    }

    // 5.
    let lost = "";
    const losing = await open(`lost-${answers}`, answers, (root) => {
      lost = write(path.join(root, "src", "lost.js"), "");
      return {
        code: 7016,
        declared: () => path.join(root, "src", "lost.d.ts"),
        target: () => lost,
      };
    });
    try {
      assert.deepEqual(await losing.build(), []);
      fs.rmSync(lost);
      assert.deepEqual(await losing.lose(), once(lost), "lost names");
    } finally {
      losing.topology.close();
    }
  }

  // 6.
  const root = path.join(base, "reference", "project");
  const main = write(
    path.join(root, "main.ts"),
    '/// <reference path="../types/globals.d.ts" />\n',
  );
  const tsconfig = write(path.join(root, "tsconfig.json"), '{"files":[]}');
  const globals = path.join(base, "reference", "types", "globals.d.ts");
  fs.mkdirSync(path.dirname(globals));
  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    async () => [main],
    async () => ({ files: [main], places: [] }),
  );
  try {
    topology.refresh(false);
    topology.followUnresolvedImports(
      unresolvedImportsOf([
        {
          category: "error",
          code: 6053,
          file: main,
          messageText: "Soubor ../types/globals.d.ts se nenašel.",
        },
      ]),
    );
    await topology.whenIdle();
    assert.deepEqual(changes, []);
    write(globals, "declare const value: 1;\n");
    deliverWatchEvent(watchers, globals, "rename");
    await topology.whenIdle();
    assert.deepEqual(changes, once(globals));
  } finally {
    topology.close();
  }
}
