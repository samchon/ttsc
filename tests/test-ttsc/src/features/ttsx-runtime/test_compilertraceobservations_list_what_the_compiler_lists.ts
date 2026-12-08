import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the directory listings recorded for a project are the ones its
 * compiler's file selection depends on: a change the compiler would answer
 * differently is noticed, and a change it never looks at is not.
 *
 * The recorder answered membership and automatic type inclusion by rules of its
 * own. It listed only the directory an extensionless include names, though the
 * compiler matches every file below it, so a source added in a subdirectory was
 * missed. It skipped the type roots whenever `types` was declared, though `"*"`
 * makes the compiler list them, so a new `@types` package was missed. It listed
 * every ancestor type root when `types` was unset, though the compiler then
 * lists none, and it walked package and excluded directories the compiler never
 * enters, so any install there cost a full rebuild.
 *
 * 1. Record two projects from the workspace tsc's own trace: one with `types:
 *    ["*"]`, an extensionless include and a literal exclude, and one without
 *    `types`.
 * 2. Make each change, ask tsc for its file list again, and replay the record: the
 *    replay names a moved input exactly when tsc's list changed.
 * 3. Restate `--types` among the compiler arguments: nothing is recorded.
 *
 * @evidence contracts/testing.md#behavioral-verification The real installed compiler produces the trace and, after each change, the file list the replay verdict is compared with; the production recorder and replay judge real filesystem changes.
 * @evidence contracts/testing.md#independent-expectations Whether a change matters is tsc's own file list before and after it, not the recorder's rules.
 * @evidence contracts/testing.md#distinguishing-cases A source below an included directory, a new type package under `"*"` and a withdrawn one change tsc's answer; an excluded directory, a package directory below a wildcard and a type package without `"*"` do not.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects below the checkout's ignored `.cache` and runs the workspace's TypeScript-Go compiler; no ttsc host, plugin or installed consumer runs.
 */
export function test_compilertraceobservations_list_what_the_compiler_lists(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsc-trace-listings-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  const tsc = resolveTsgo({ cwd: TestProject.WORKSPACE_ROOT }).binary;
  const failures: Error[] = [];
  try {
    const write = (file: string, text: string): string => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const project = (
      name: string,
      compilerOptions: Record<string, unknown>,
    ): string => {
      const directory = path.join(root, name);
      write(path.join(directory, "src", "main.ts"), "export const m = 1;\n");
      write(
        path.join(directory, "src", "nested", "inner.ts"),
        "export const i = 1;\n",
      );
      write(
        path.join(directory, "src", "generated", "gen.ts"),
        "export const g = 1;\n",
      );
      write(
        path.join(directory, "src", "node_modules", "pkg", "index.ts"),
        "export const p = 1;\n",
      );
      write(
        path.join(directory, "node_modules", "@types", "foo", "package.json"),
        '{"name":"@types/foo","types":"index.d.ts"}',
      );
      write(
        path.join(directory, "node_modules", "@types", "foo", "index.d.ts"),
        "declare const foo: number;\n",
      );
      return write(
        path.join(directory, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            module: "commonjs",
            target: "es2022",
            noEmit: true,
            ...compilerOptions,
          },
          include: ["src"],
          exclude: ["src/generated"],
        }),
      );
    };
    const query = (config: string, flags: string[]): string => {
      const result = spawnSync(tsc, ["-p", config, ...flags], {
        cwd: path.dirname(config),
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout;
    };
    const fileList = (config: string): string =>
      query(config, ["--listFilesOnly", "true"]);
    const session = (config: string) =>
      RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
    const record = (config: string, compilerArgs: string[] = []) => {
      const contents = session(config);
      try {
        return CompilerTraceObservations.observe({
          output: query(config, [
            "--listFilesOnly",
            "true",
            "--traceResolution",
            "true",
          ]),
          configPaths: [config],
          configInputs: [],
          compilerArgs,
          contents,
        });
      } finally {
        contents.close();
      }
    };
    const check = (
      config: string,
      label: string,
      change: () => () => void,
    ): void => {
      const observations = record(config);
      assert.ok(observations !== undefined, `${label}: recorded`);
      const before = fileList(config);
      const restore = change();
      try {
        const contents = session(config);
        let moved: string | undefined;
        try {
          moved = RuntimeInputProof.replay(
            observations,
            path.join(root, "private-emit"),
            contents,
          );
        } finally {
          contents.close();
        }
        const changed = fileList(config) !== before;
        assert.equal(
          moved !== undefined,
          changed,
          `${label}: tsc's file list ${changed ? "changed" : "held"}, the replay reported ${moved ?? "nothing"}`,
        );
      } catch (cause) {
        failures.push(new Error(label, { cause }));
      } finally {
        restore();
      }
    };
    const add = (file: string) => (): (() => void) => {
      write(file, "export const added = 1;\n");
      return () => fs.rmSync(file);
    };
    const addPackage = (directory: string) => (): (() => void) => {
      write(
        path.join(directory, "package.json"),
        `{"name":"@types/${path.basename(directory)}","types":"index.d.ts"}`,
      );
      write(
        path.join(directory, "index.d.ts"),
        `declare const ${path.basename(directory)}: number;\n`,
      );
      return () => fs.rmSync(directory, { recursive: true });
    };

    const wildcard = project("wildcard", { types: ["*"] });
    const at = (...names: string[]) =>
      path.join(path.dirname(wildcard), ...names);
    check(
      wildcard,
      "source added below an included directory",
      add(at("src", "nested", "added.ts")),
    );
    check(
      wildcard,
      "source added in an excluded directory",
      add(at("src", "generated", "more.ts")),
    );
    check(
      wildcard,
      "source added in a package directory below the include",
      add(at("src", "node_modules", "pkg", "more.ts")),
    );
    check(
      wildcard,
      'type package installed under types ["*"]',
      addPackage(at("node_modules", "@types", "bar")),
    );
    check(wildcard, "type package withdrawn by its manifest", () => {
      const manifest = at("node_modules", "@types", "foo", "package.json");
      const text = fs.readFileSync(manifest, "utf8");
      fs.writeFileSync(manifest, '{"name":"@types/foo","typings":null}');
      return () => fs.writeFileSync(manifest, text);
    });

    const unset = project("unset", {});
    check(
      unset,
      "type package installed with types unset",
      addPackage(
        path.join(path.dirname(unset), "node_modules", "@types", "bar"),
      ),
    );

    if (record(wildcard, ["--types", "*"]) !== undefined)
      failures.push(
        new Error("restated type options leave the population unrecorded"),
      );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (failures.length)
    throw new AggregateError(failures, "trace observation listings");
}
