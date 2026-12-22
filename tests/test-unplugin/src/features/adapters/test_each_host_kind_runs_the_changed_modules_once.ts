import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  COUNTING_HOSTS,
  type CountingHostKind,
  createCountingHost,
} from "../../internal/transform-project-cache/createCountingHost";
import { createGraphProject } from "../../internal/transform-project-cache/createGraphProject";

type GraphProject = ReturnType<typeof createGraphProject>;

/**
 * Verifies, for each kind of build host, which modules one edit runs and how
 * often (samchon/ttsc#2669).
 *
 * Every edit ran every module of the project, and the host ran them again
 * because of its own build. A module that does not run although its output
 * changed is worse, so each step also compares everything the host serves.
 *
 * 1. Open a host of each kind over a project whose modules `a` and `b` import the
 *    type of `types.ts`, and build.
 * 2. Edit a module nobody imports, the imported type, a file nobody loads and the
 *    tsconfig, delete a module, add a module, and add a global declaration.
 * 3. Let the bridge hear each edit before and after the host's own watcher.
 * 4. Assert the runs, the compiles, the builds and every served output.
 *
 * @evidence contracts/testing.md#behavioral-verification The real plugin, bridge, records and signals run. Each host keeps a module by the bundler's own rule and learns of the plugin's files only through its hooks.
 * @evidence contracts/testing.md#independent-expectations The runs follow from the import relations above, and each output from the files on disk.
 * @evidence contracts/testing.md#distinguishing-cases Hosts that take snapshots, ask, relate files, pool workers or keep nothing, against edits that reach no, some or all modules.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compiler, the observer's events and the delays are supplied, and no process, bundler or native watch opens.
 */
export async function test_each_host_kind_runs_the_changed_modules_once(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const kind of COUNTING_HOSTS)
    for (const observer of ["first", "last"] as const)
      await ledger.rowAsync(`${kind}, the bridge hears ${observer}`, () =>
        assertEdits(kind, observer),
      );
  ledger.throwIfFailed("a host ran other modules than its edits reach");
}

/** Edits, each with the files it changed and the modules it reaches. */
const EDITS: readonly {
  apply(project: GraphProject): string;
  label: string;
  reaches(project: GraphProject): readonly string[];
}[] = [
  {
    apply: (project) => write(project, "leaf.ts", "export const leaf = 22;\n"),
    label: "a module nobody imports",
    reaches: () => ["leaf.ts"],
  },
  {
    apply: (project) => write(project, "types.ts", "export type T = 1 | 2;\n"),
    label: "a type two modules import",
    reaches: () => ["a.ts", "b.ts"],
  },
  {
    // One module carries the compile that shows what the file reaches now.
    apply: (project) =>
      write(project, "loose.ts", "export const loose = 22;\n"),
    label: "a root file nobody loads",
    reaches: () => ["a.ts"],
  },
  {
    apply: (project) => {
      fs.writeFileSync(
        project.tsconfig,
        '{"compilerOptions":{"strict":true},"include":["src"]}',
      );
      return project.tsconfig;
    },
    label: "the tsconfig",
    reaches: (project) => project.modules(),
  },
  {
    apply: (project) => {
      fs.unlinkSync(project.file("gone.ts"));
      return project.file("gone.ts");
    },
    label: "a deleted module",
    reaches: () => [],
  },
  {
    apply: (project) => write(project, "added.ts", "export const added = 1;\n"),
    label: "an added module",
    reaches: () => ["added.ts"],
  },
  {
    apply: (project) =>
      write(project, "global.d.ts", "declare const added: 1;\n"),
    label: "an added global declaration",
    reaches: (project) => project.modules(),
  },
];

async function assertEdits(
  kind: CountingHostKind,
  observer: "first" | "last",
): Promise<void> {
  const project = createGraphProject();
  const host = createCountingHost(kind, project);
  const assertServed = (label: string): void => {
    for (const name of project.modules())
      assert.equal(
        host.served(name),
        project.output(name),
        `${label}: ${name}`,
      );
  };
  try {
    const first = `${kind}, the first build`;
    const opened = await host.settle();
    assert.deepEqual(opened.runs, once(project.modules()), first);
    assert.equal(opened.builds, 1, first);
    assertServed(first);

    for (const { apply, label, reaches } of EDITS) {
      const title = `${kind}, ${label}, the bridge hears it ${observer}`;
      const settled = await host.settle([apply(project)], observer);
      assertServed(title);
      if (kind === "turbopack" && label === "a root file nobody loads") {
        // Each worker sends a module of its own, and none knows the other's.
        const modules = Object.entries(settled.runs);
        assert.ok(modules.length === 1 || modules.length === 2, title);
        assert.ok(
          modules.every(([, count]) => count === 1),
          title,
        );
        continue;
      }
      // Rolldown runs every module of the one build a change starts.
      const expected =
        kind === "rolldown" ? project.modules() : reaches(project);
      assert.deepEqual(settled.runs, once(expected), title);
      if (kind === "rolldown") assert.equal(settled.builds, 1, title);
      // The workers of a pool take a compile from each other where it is ready.
      if (kind === "turbopack") assert.ok(settled.compiles <= 2, title);
      else assert.equal(settled.compiles, expected.length === 0 ? 0 : 1, title);
    }
  } finally {
    await host.close();
    project.release();
  }
}

function once(names: readonly string[]): Record<string, number> {
  return Object.fromEntries(names.map((name) => [name, 1]));
}

function write(project: GraphProject, name: string, text: string): string {
  project.write(name, text);
  return project.file(name);
}
