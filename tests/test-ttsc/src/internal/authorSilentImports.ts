import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Projects beside an installed package `untyped`, which has no declarations,
 * each watched by a real topology.
 *
 * The compiler is authored: it counts how often it is asked where an import is
 * looked for, and always names `declarations`.
 */
export function authorSilentImports() {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-silent-import-"),
  );
  const installed = path.join(base, "node_modules");
  const write = (location: string, text: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  write(path.join(installed, "untyped", "index.js"), "module.exports = 1;\n");
  // Where the authored compiler looked, in a directory nothing else watches.
  const declarations = path.join(base, "shared", "untyped.d.ts");
  fs.mkdirSync(path.dirname(declarations));
  const members: string[] = [];
  return {
    declarations,

    /** Install a declaration that is a member of every project opened later. */
    install: (...names: string[]): string => {
      const file = write(path.join(installed, ...names), "export {};\n");
      members.push(file);
      return file;
    },

    installed,

    /** Watch a project of one main source and `own.ts`. */
    open: (
      name: string,
      compilerOptions: object,
      file: string,
      text: string,
      passthrough?: string[],
    ) => {
      const root = path.join(base, name);
      const main = write(path.join(root, "src", file), text);
      const own = write(path.join(root, "src", "own.ts"), "export {};\n");
      const tsconfig = write(
        path.join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions, include: ["src"] }),
      );
      const recorder = recordWatchers(watchDirectoryThroughFsWatch);
      const changes: WatchInputChange[] = [];
      let asked = 0;
      const program = [main, own, ...members];
      const topology = new WatchTopology(
        { cwd: root, files: [], passthrough, projectRoot: root, tsconfig },
        {
          onError: (location, error) => {
            throw new Error(`watch error on ${location}`, { cause: error });
          },
          onInputChange: (change) => changes.push(change),
          onTopologyChange: () => undefined,
        },
        recorder.openDirectoryWatch,
        recorder.openFileWatch,
        fs.readdirSync,
        () => program,
        undefined,
        undefined,
        undefined,
        async () => {
          ++asked;
          return {
            files: program,
            places: [{ kind: "file" as const, path: declarations }],
          };
        },
      );
      const settled = async (): Promise<WatchInputChange[]> => {
        await topology.whenIdle();
        return changes.splice(0);
      };
      const tell = (): void => {
        topology.refresh(true, program, undefined, Date.now() + 5_000);
        topology.followUnresolvedImports("");
      };
      topology.refresh(false);
      return {
        /** How often the compiler was asked. */
        asked: () => asked,
        main,
        /** The members of the program, which a case may extend. */
        members: program,
        own,
        recorder,
        /** Report a build without a diagnostic, and what it led to. */
        report: (): Promise<WatchInputChange[]> => {
          tell();
          return settled();
        },
        settled,
        /** Report a build without a diagnostic, and do not wait. */
        tell,
        topology,
      };
    },

    write,
  };
}

/** A source that uses the untyped package by a binding. */
export const UNTYPED_BINDING =
  'import value from "untyped";\nexport { value };\n';
