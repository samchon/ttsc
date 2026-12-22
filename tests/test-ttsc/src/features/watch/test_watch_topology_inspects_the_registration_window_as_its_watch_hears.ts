import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { crowdDirectory } from "../../internal/crowdDirectory";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a registration's inspection lists again for every entry the steady
 * watch would list for, and only for those (samchon/ttsc#2016).
 *
 * The Program gains files through module resolution as well as through
 * `include`. An inspection that admitted only what the include expansion
 * selects missed a JSON file an import names, a source outside every include
 * base and a package's declarations, all of which a watch event lists for, so
 * an entry created in the registration window stayed out of membership. The
 * inspection walks no further than the watch hears, either: a per-directory
 * backend hears nothing below a `node_modules` installed before the watch, and
 * walking it whole listed a workspace's root project again at every start
 * (automovie run 48231151118).
 *
 * 1. Start a project whose `node_modules` holds more older declarations than the
 *    walk's bound: assert it lists once, and twice under the recursive Windows
 *    backend, which hears below it. Write names the compiler never reads in the
 *    window instead, beside an older tree of them: assert it lists once.
 * 2. Write a JSON file a member imports under `resolveJsonModule`, a source a
 *    member imports from outside `include`, or a package a member imports into
 *    `node_modules` there instead: assert each lists twice.
 * 3. Write a source three directories deep, or a script into a jsconfig project,
 *    whose compiler defaults `allowJs` on: assert each lists twice.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over real projects with recorded watchers; listings counted through its supplied compiler-input operation are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations Each config, each member's imports and which entry appears in the registration window are authored, so whether the compiler could read it follows from its documented resolution and include rules alone.
 * @evidence contracts/testing.md#distinguishing-cases An older package tree under a per-directory versus a recursive backend separates a walk the watch's reach bounds from a bounded doubt; unreadable names versus a resolved JSON file, a source outside include, a package's declarations, a deep source and a jsconfig script separate no second listing from one.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_inspects_the_registration_window_as_its_watch_hears(): Promise<void> {
  const old = new Date(Date.now() - 60_000);
  const project = (
    prefix: string,
    config: { name?: string; text: Record<string, unknown> },
    main = "export const main = 1;\n",
  ) => {
    const root = TestProject.physicalPath(TestProject.tmpdir(prefix));
    const write = (name: string, text: string) => {
      const file = path.join(root, ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    return {
      config: write(
        config.name ?? "tsconfig.json",
        JSON.stringify(config.text),
      ),
      main: write("src/main.ts", main),
      root,
      write,
    };
  };
  /** Lists after a refresh with no following build, writing in its window. */
  const listings = async (
    fixture: ReturnType<typeof project>,
    window: () => void = () => undefined,
    platform: NodeJS.Platform = process.platform,
  ): Promise<number> => {
    let listed = 0;
    let next: (() => void) | undefined = window;
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: fixture.root,
        emit: false,
        files: [],
        projectRoot: fixture.root,
        tsconfig: fixture.config,
      },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => {
        ++listed;
        next?.();
        next = undefined;
        return [fixture.main];
      },
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => true },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      return listed;
    } finally {
      topology.close();
    }
  };

  // 1. A package tree installed before the watch, larger than the walk's bound.
  const installedBefore = project("ttsc-watch-window-installed-before-", {
    text: { compilerOptions: { noEmit: true } },
  });
  const releases = Array.from({ length: 10 }, (_, index) => {
    const file = installedBefore.write(
      `node_modules/pkg${index}/index.d.ts`,
      "export {};\n",
    );
    fs.utimesSync(file, old, old);
    return crowdDirectory(file, 109);
  });
  try {
    // Writing moved each change time, which no call sets back: let the read
    // start past the slack it keeps for the file time's granularity.
    await waitPastFileTimeSlack(installedBefore.root);
    for (const [platform, listed] of [
      ["win32", 2],
      ["linux", 1],
      ["darwin", 1],
    ] as const)
      assert.equal(
        await listings(installedBefore, undefined, platform),
        listed,
        `an unchanged package tree costs a listing only where the backend hears below it: ${platform}`,
      );
  } finally {
    for (const release of releases) release();
  }

  // Names the compiler never reads, written in the window and before it.
  const quiet = project("ttsc-watch-window-quiet-", {
    text: { compilerOptions: { noEmit: true } },
  });
  const note = quiet.write("docs/old/note.md", "notes\n");
  fs.utimesSync(note, old, old);
  const release = crowdDirectory(note, 1_099);
  try {
    assert.equal(
      await listings(quiet, () => {
        quiet.write("docs/a/b/notes.md", "notes\n");
        quiet.write("logs/run.log", "log\n");
        quiet.write(".cache/blob.bin", "bin\n");
      }),
      1,
      "nothing the compiler could read appeared",
    );
  } finally {
    release();
  }

  // 2. Entries a member's import reaches outside the include expansion.
  const json = project(
    "ttsc-watch-window-json-",
    { text: { compilerOptions: { noEmit: true, resolveJsonModule: true } } },
    'import data from "./data.json";\nexport const main = data;\n',
  );
  assert.equal(
    await listings(json, () => {
      json.write("src/data.json", "{}\n");
    }),
    2,
    "a JSON file an import names is resolved",
  );
  const outside = project(
    "ttsc-watch-window-outside-",
    { text: { compilerOptions: { noEmit: true }, include: ["src"] } },
    'import { util } from "../lib/util";\nexport const main = util;\n',
  );
  assert.equal(
    await listings(outside, () => {
      outside.write("lib/util.ts", "export const util = 1;\n");
    }),
    2,
    "a source an import names outside include is resolved",
  );
  const installed = project(
    "ttsc-watch-window-package-",
    { text: { compilerOptions: { noEmit: true } } },
    'import { value } from "pkg";\nexport const main = value;\n',
  );
  assert.equal(
    await listings(installed, () => {
      installed.write(
        "node_modules/pkg/index.d.ts",
        "export declare const value: number;\n",
      );
    }),
    2,
    "a package an import names is resolved",
  );

  // 3. Entries the include expansion selects.
  const deep = project("ttsc-watch-window-deep-", {
    text: { compilerOptions: { noEmit: true } },
  });
  assert.equal(
    await listings(deep, () => {
      deep.write("tools/a/b/created.ts", "export {};\n");
    }),
    2,
    "a source created three directories deep is selected",
  );
  const javascript = project("ttsc-watch-window-jsconfig-", {
    name: "jsconfig.json",
    text: { compilerOptions: { noEmit: true } },
  });
  assert.equal(
    await listings(javascript, () => {
      javascript.write("src/created.js", "export {};\n");
    }),
    2,
    "a jsconfig project selects a script",
  );
}
