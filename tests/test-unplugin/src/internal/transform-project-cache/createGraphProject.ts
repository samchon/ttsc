import fs from "node:fs";
import path from "node:path";

import { createSuppliedCompilerProject } from "./createSuppliedCompilerProject";

/**
 * A supplied compiler project whose modules depend on each other, for cases
 * that count which modules run.
 *
 * `a.ts` and `b.ts` import a type from `types.ts`. A bundler never loads that
 * file, because the import is erased. Nothing imports the modules `leaf.ts` and
 * `gone.ts`, and `loose.ts` is a root file that is neither imported nor loaded.
 * A declaration file is global until it exports something. The compiler writes
 * all that a module depends on into its output, so an output is stale exactly
 * when it differs from {@link createGraphProject}'s `output`.
 */
export function createGraphProject() {
  const project = createSuppliedCompilerProject();
  const list = (): string[] =>
    fs.readdirSync(path.join(project.root, "src")).sort();
  const imports = (name: string): string[] =>
    [...project.read(name).matchAll(/from "\.\/(\w+)"/g)].map(
      ([, target]) => `${target}.ts`,
    );
  const globals = (): string[] =>
    list().filter(
      (name) => name.endsWith(".d.ts") && !/^export /m.test(project.read(name)),
    );
  /** What a compile of the current files makes of a module. */
  const output = (name: string): string =>
    [
      fs.readFileSync(path.join(project.root, "tsconfig.json"), "utf8"),
      ...[...globals(), ...imports(name)].map(project.read),
      project.read(name),
    ].join("\n");

  for (const [name, text] of Object.entries({
    "a.ts": 'import type { T } from "./types";\nexport const a: T = 1;\n',
    "b.ts": 'import type { T } from "./types";\nexport const b: T = 1;\n',
    "gone.ts": "export const gone = 1;\n",
    "leaf.ts": "export const leaf = 1;\n",
    "loose.ts": "export const loose = 1;\n",
    "types.ts": "export type T = 1;\n",
  }))
    project.write(name, text);
  const compile: typeof project.answer = async () => {
    const compiled = project.compiled();
    const names = list();
    return {
      ...compiled,
      graph: {
        ...compiled.graph!,
        edges: Object.fromEntries(
          names.map((name) => [
            `src/${name}`,
            imports(name).map((target) => `src/${target}`),
          ]),
        ),
        globals: globals().map((name) => `src/${name}`),
      },
      typescript: Object.fromEntries(
        names.map((name) => [`src/${name}`, output(name)]),
      ),
    };
  };
  project.answer = compile;
  return {
    ...project,
    /** Let the compiler answer otherwise, or, without one, as before. */
    answerWith: (answer = compile): void => {
      project.answer = answer;
    },
    /** The modules a bundler loads now. */
    modules: (): string[] =>
      list().filter(
        (name) =>
          !["loose.ts", "types.ts"].includes(name) && !name.endsWith(".d.ts"),
      ),
    output,
    tsconfig: path.join(project.root, "tsconfig.json"),
  };
}
