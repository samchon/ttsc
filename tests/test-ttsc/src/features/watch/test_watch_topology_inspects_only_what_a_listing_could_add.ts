import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a registration's inspection lists again only for an entry a listing
 * of the project could add (samchon/ttsc#2016).
 *
 * The inspection judged entries by every name the compiler might read and
 * walked every subdirectory, so a `node_modules` below the project root, which
 * the include expansion never enters, filled the walk's bound or held a fresh
 * declaration file, and each registration cost a whole listing again.
 *
 * 1. Start a project whose root holds a large, older `node_modules`: assert it
 *    lists once.
 * 2. Between its listing and the registration, write a declaration into a package,
 *    a source into a hidden directory, a script without `allowJs`, JSON without
 *    `resolveJsonModule` and notes: assert it lists once.
 * 3. Write a source three directories deep, a script under `allowJs`, or a
 *    declaration into a type root under `types: ["*"]` there instead: assert it
 *    lists twice.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over a real project with recorded watchers; listings counted through its supplied compiler-input operation are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations Each config and which entry appears in the registration window are authored, so whether the compiler's include expansion or type root listing could select it follows from the compiler's documented matcher alone.
 * @evidence contracts/testing.md#distinguishing-cases A script with versus without allowJs, a declaration in a type root versus a package the matcher skips, and a deep source versus sources in hidden or package directories separate a second listing from none.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_inspects_only_what_a_listing_could_add(): Promise<void> {
  const old = new Date(Date.now() - 60_000);
  const project = (
    prefix: string,
    compilerOptions: Record<string, unknown>,
  ) => {
    const root = TestProject.physicalPath(TestProject.tmpdir(prefix));
    const write = (name: string, text: string) => {
      const file = path.join(root, ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const main = write("src/main.ts", "export const main = 1;\n");
    const config = write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { noEmit: true, ...compilerOptions } }),
    );
    return { config, main, root, write };
  };
  /** Lists after a refresh with no following build, writing in its window. */
  const listings = async (
    fixture: ReturnType<typeof project>,
    window: () => void = () => undefined,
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
    );
    try {
      topology.refresh(false);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await settleWatchEvents();
      return listed;
    } finally {
      topology.close();
    }
  };

  // 1. A large package directory older than the read.
  const large = project("ttsc-watch-reach-large-", {});
  for (let index = 0; index < 1_100; ++index) {
    const file = large.write(
      `node_modules/pkg${index % 10}/${index}.d.ts`,
      "export {};\n",
    );
    fs.utimesSync(file, old, old);
  }
  assert.equal(
    await listings(large),
    1,
    "a package directory no include enters adds no listing",
  );

  // 2. Entries no listing of this project selects.
  const quiet = project("ttsc-watch-reach-quiet-", {
    resolveJsonModule: false,
  });
  assert.equal(
    await listings(quiet, () => {
      quiet.write("node_modules/pkg/index.d.ts", "export {};\n");
      quiet.write(".cache/hidden.ts", "export {};\n");
      quiet.write("scripts/run.js", "export {};\n");
      quiet.write("data/value.json", "{}\n");
      quiet.write("docs/a/b/notes.md", "notes\n");
    }),
    1,
    "nothing a listing could select appeared",
  );

  // 3. Entries a listing would add.
  const deep = project("ttsc-watch-reach-deep-", {});
  assert.equal(
    await listings(deep, () => {
      deep.write("tools/a/b/created.ts", "export {};\n");
    }),
    2,
    "a source created three directories deep is selected",
  );
  const scripts = project("ttsc-watch-reach-js-", { allowJs: true });
  assert.equal(
    await listings(scripts, () => {
      scripts.write("scripts/run.js", "export {};\n");
    }),
    2,
    "a script is selected under allowJs",
  );
  const types = project("ttsc-watch-reach-types-", { types: ["*"] });
  assert.equal(
    await listings(types, () => {
      types.write("node_modules/@types/added/index.d.ts", "export {};\n");
    }),
    2,
    "a package in a listed type root is read",
  );
}
