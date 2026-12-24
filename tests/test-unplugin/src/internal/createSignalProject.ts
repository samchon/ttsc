import fs from "node:fs";
import path from "node:path";

import { projectRecordFile } from "../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../packages/unplugin/src/core/bridge/projectSignals";
import { writeProjectRecordFile } from "../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { createHostPathIdentityContext } from "../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { hostInputStateHash } from "../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { captureCompilerArguments } from "../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import type { TtscWatchInput } from "../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * One project, its record and the files its hosts watch.
 *
 * The project has the modules `a`, `b` and `c`. `c` imports `a`, `b` reads
 * `types.d.ts`, all read `global.d.ts`, and nothing reads `loose.d.ts`.
 */
export function createSignalProject() {
  const modules = ["a.ts", "b.ts", "c.ts"] as const;
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-module-signals-"),
  );
  const source = (name: string): string => path.join(root, "src", name);
  const names = [...modules, "types.d.ts", "loose.d.ts", "global.d.ts"];
  TestProject.writeFiles(
    root,
    Object.fromEntries(names.map((name) => [`src/${name}`, `// ${name} 0\n`])),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, "{}");
  const record = projectRecordFile(path.join(root, ".ttsc"), tsconfig);
  /** Write the record of a generation that read `inputs`. */
  const state = (inputs: readonly TtscWatchInput[]): void =>
    void writeProjectRecordFile(record, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: Object.fromEntries(
        inputs.map(({ evidence, file }) => [file, evidence!]),
      ),
      membership: null,
      root,
      signal: 0,
      tsconfig,
    });
  state([]);

  const reached = new Map<string, readonly string[]>([
    [source("a.ts"), [source("c.ts")]],
    [source("types.d.ts"), [source("b.ts")]],
    [source("global.d.ts"), modules.map(source)],
  ]);
  /** What a compile of the current files hands over. */
  const compile = () => {
    const identities = createHostPathIdentityContext();
    const inputs: TtscWatchInput[] = names
      .map(source)
      .filter((file) => fs.existsSync(file))
      .map((file) => ({
        evidence: {
          identity: pathIdentityKey(file, identities),
          missing: false,
          state: { codec: "host" as const, hash: hostInputStateHash(file)! },
        },
        file,
      }));
    const graph = new Map(reached);
    return {
      affected: (file: string, changed: ReadonlySet<string>): boolean =>
        [...changed].some((input) => graph.get(input)?.includes(file)),
      inputs,
    };
  };

  const watched = new Map<string, string>([
    ["project", projectSignals.ofProject(record)],
    ...modules.map(
      (name) => [name, projectSignals.ofModule(record, source(name))] as const,
    ),
  ]);
  const seen = new Map<string, string>();
  /** The watched files that moved since the last look. */
  const moved = (): string[] =>
    [...watched]
      .filter(([name, file]) => {
        if (!fs.existsSync(file)) return false;
        const text = fs.readFileSync(file, "utf8");
        const before = seen.get(name);
        seen.set(name, text);
        return before !== undefined && before !== text;
      })
      .map(([name]) => name);

  let edits = 0;
  return {
    compile,
    edit: (name: string): string => {
      edits += 1;
      fs.writeFileSync(source(name), `// ${name} ${edits}\n`);
      return source(name);
    },
    modules,
    moved,
    /** Let all modules read an input from the next compile on. */
    readByAll: (name: string): void =>
      void reached.set(source(name), modules.map(source)),
    record,
    root,
    source,
    state,
    watched,
  };
}
