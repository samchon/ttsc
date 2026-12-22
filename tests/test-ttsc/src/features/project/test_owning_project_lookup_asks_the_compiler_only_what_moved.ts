import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies an owning-project lookup asks the compiler for the roots of a
 * referenced project once, believes only a complete answer, and reads an edited
 * config again.
 *
 * Under ttsx every served module asks which project owns it. Each lookup once
 * parsed the same nearest config again (samchon/ttsc#1852) and, under a
 * solution-style config, expanded each referenced project again
 * (samchon/ttsc#1747).
 *
 * 1. Look up through a config without references: nothing is asked, and the kept
 *    config is read again only after an edit.
 * 2. Look up through a solution: require the exact command, the owner, and that a
 *    kept expansion answers until a file appears after it.
 * 3. Answer the compiler's command with every failure and malformed text: the
 *    discovered config stays, and the compiler's error is not taken for an
 *    empty project.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual lookup runs over real configs and files; the launch owner answers the compiler's `--showConfig` and records it.
 * @evidence contracts/testing.md#independent-expectations The authored configs and listed roots fix the owner, and the command is a literal.
 * @evidence contracts/testing.md#distinguishing-cases No reference, an edited config, a kept and a stale expansion, a sibling project, an unlisted file, and each way a compiler can fail to list.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary project; the compiler is an empty file and nothing starts.
 */
export function test_owning_project_lookup_asks_the_compiler_only_what_moved(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/module.ts": "export const value = 1;\n",
      "tsconfig.json": '{"include":["src"]}',
      "tsconfig.lib.json": '{"include":["src"]}',
      "tsconfig.other.json": '{"files":["other.ts"]}',
      tsc: "",
    }),
  );
  const compiler = path.join(root, "tsc");
  const nearest = path.join(root, "tsconfig.json");
  const library = path.join(root, "tsconfig.lib.json");
  const module = path.join(root, "src", "module.ts");
  type Props = Parameters<typeof resolveOwningProjectConfig>[0];
  const lookup = (
    props: Partial<Props>,
    answer: (config: string) => answerCommands.IReply = (config) => ({
      stdout: JSON.stringify({
        files:
          config === library
            ? fs.readdirSync(path.join(root, "src")).map((name) => `./src/${name}`)
            : ["./other.ts"],
      }),
    }),
  ) => {
    const asked: string[] = [];
    const observed: string[] = [];
    const owner = answerCommands(
      (command) => {
        const config = command.args[1]!;
        assert.equal(command.binary, compiler);
        assert.deepEqual(command.args, ["-p", config, "--showConfig"]);
        assert.equal(command.cwd, root);
        assert.equal(command.env.CALLER, "kept");
        asked.push(path.basename(config));
        return answer(config);
      },
      () =>
        resolveOwningProjectConfig({
          binary: compiler,
          env: { CALLER: "kept" },
          file: module,
          onConfig: (config) => observed.push(path.basename(config)),
          tsconfig: nearest,
          ...props,
        }),
    );
    return { asked, observed, owner };
  };

  // 1. A config that declares no reference owns its files.
  const unreferenced = new Map<string, string>();
  for (const label of ["first", "kept"]) {
    assert.deepEqual(
      lookup({ unreferenced }),
      { asked: [], observed: ["tsconfig.json"], owner: nearest },
      label,
    );
    assert.ok(unreferenced.has(nearest));
  }
  const solution = {
    files: [],
    references: [
      { path: "./tsconfig.other.json" },
      { path: "./absent.json" },
      { path: "./tsconfig.lib.json" },
    ],
  };
  fs.writeFileSync(nearest, JSON.stringify(solution));
  // A file that changed after the question is asked for again.
  while (Date.now() <= fs.statSync(module).ctimeMs);
  const edited = lookup({ unreferenced });
  assert.equal(edited.owner, library, "an edited config is read again");
  assert.equal(unreferenced.has(nearest), false);

  // 2. A solution asks in declaration order, and a kept answer is not asked.
  const everything = ["tsconfig.json", "tsconfig.other.json", "tsconfig.lib.json"];
  assert.deepEqual(edited.asked, everything);
  // The owner itself is not read for references of its own.
  assert.deepEqual(edited.observed, everything.slice(0, 2));
  const expansions: NonNullable<Props["expansions"]> = new Map();
  assert.deepEqual(lookup({ expansions }).asked, everything);
  const kept = expansions.get(library);
  assert.ok(kept?.complete);
  assert.deepEqual(lookup({ expansions }), {
    asked: [],
    observed: edited.observed,
    owner: library,
  });
  const created = path.join(root, "src", "created.ts");
  while (Date.now() <= kept.takenAt);
  fs.writeFileSync(created, "export const created = 1;\n");
  const late = lookup({ expansions, file: created });
  assert.equal(late.owner, library);
  assert.equal(late.asked.at(-1), "tsconfig.lib.json");
  assert.notEqual(expansions.get(library), kept);
  assert.equal(lookup({ expansions, file: created }).owner, library);
  assert.equal(
    lookup({ file: path.join(root, "loose.ts") }).owner,
    nearest,
    "a file no project lists stays with the discovered config",
  );

  // 3. An answer that lists nothing.
  const listed = JSON.stringify({ files: ["./src/module.ts"] });
  for (const [name, reply] of [
    ["a refusal", { status: 1, stdout: "error TS5058: The path does not exist." }],
    ["a refusal with a list", { status: 1, stdout: listed }],
    ["a signal", { signal: "SIGKILL", stdout: listed }],
    ["a failed start", { error: new Error("spawnSync tsc ENOENT") }],
    ["silence", {}],
    ["cut text", { stdout: listed.slice(0, -3) }],
    ["no object", { stdout: "null" }],
    ["no list", { stdout: "{}" }],
    ["a malformed list", { stdout: '{"files":"./src/module.ts"}' }],
  ] as const) {
    const failed: NonNullable<Props["expansions"]> = new Map();
    const { owner } = lookup({ expansions: failed }, () => ({ ...reply }));
    assert.equal(owner, nearest, name);
    assert.equal(failed.get(library)!.complete, false, name);
    assert.equal(failed.get(library)!.files.size, 0, name);
  }
  assert.equal(
    lookup({}, () => ({ stdout: '{"files":[1,"./src/module.ts"]}' })).owner,
    nearest,
    "the discovered config owns a file it lists itself",
  );
}
