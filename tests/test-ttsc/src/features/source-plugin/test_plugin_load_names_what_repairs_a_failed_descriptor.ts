import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { passClock } from "../../../../utils/src/internal/passClock";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import type { answerCommands } from "../../internal/answerCommands";

type Evaluation = AuthoredDescriptorEvaluator.IEvaluation;

/**
 * Verifies a load whose descriptor failed names every file that can repair it
 * (samchon/ttsc#3903).
 *
 * A watch that starts over a broken descriptor has no earlier load to remember.
 * What the failed one read is all it can listen to, and without it the repair
 * starts no build.
 *
 * 1. Let Node's evaluation end in each way it can, over a descriptor that imports
 *    one file: a thrown error with and without a list of its own files, a
 *    killed evaluator, a record cut off in the middle, no record at all, and an
 *    answer that is no descriptor or names an absent source. List files behind
 *    a link too: the link and what it leads to are named with them.
 * 2. Let `ttsx` evaluate after Node could not, and fail as well.
 * 3. Fail beside a descriptor whose kept answer runs no evaluation, look for an
 *    absent package, and give an entry without a request.
 * 4. Refuse the handoff, and load without one.
 *
 * Every handoff also tells when the load began, which no evaluation precedes. A
 * repair saved between the two would otherwise look like what was read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader runs whole, with its real recorder reading real files; the case reads the handoff and the error.
 * @evidence contracts/testing.md#independent-expectations The files each evaluation reads and each error lists are authored here, and every expected set is written out from them.
 * @evidence contracts/testing.md#distinguishing-cases Each ending of an evaluation keeps another part of the records; a present and an absent file lie behind a link; a second evaluator, a kept answer, a package that is not installed and an entry that reads nothing follow; a refused handoff joins the failure it reports.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project and cache; the launch owner of the task answers each command, so no process starts.
 */
export function test_plugin_load_names_what_repairs_a_failed_descriptor(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-repairs-"),
  );
  TestProject.writeFiles(root, {
    "package.json": '{"private":true}',
    "tsconfig.json": '{"files":[]}',
    "plugin/broken.cjs": "// descriptor\n",
    "plugin/dep.cjs": "// import\n",
    "plugin/good.cjs": "// descriptor\n",
    "plugin/schema.json": "{}",
    "plugin/typed.ts": "// descriptor\n",
    "target/there.json": "{}",
    "tools/node": "authored node",
  });
  const file = (name: string): string => path.join(root, ...name.split("/"));
  fs.symlinkSync(
    file("target"),
    file("plugin/alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  // The files of the case. `name.js` is a place Node searched in vain.
  const authored = [
    "broken.cjs",
    "dep.cjs",
    "good.cjs",
    "name.js",
    "schema.json",
    "typed.ts",
  ].map((name) => file(`plugin/${name}`));
  const evaluator = new AuthoredDescriptorEvaluator(
    () => ({ name: "kept", source: "./absent", hostInputHashes: {} }),
    () => [file("plugin/dep.cjs")],
  );
  const load = (
    transforms: readonly string[],
    reply: (evaluation: Evaluation) => answerCommands.IReply | undefined,
    publish: (() => void) | null = () => undefined,
  ) => {
    evaluator.evaluations.length = 0;
    const started = Date.now();
    let evaluatedAt: number | undefined;
    evaluator.reply = (evaluation) => {
      evaluatedAt ??= Date.now();
      // Whatever the load does from here on has a later time.
      passClock(evaluatedAt);
      return reply(evaluation);
    };
    const published: (readonly string[])[] = [];
    const begun: number[] = [];
    let error: unknown;
    try {
      evaluator.run(() =>
        loadProjectPlugins({
          binary: "",
          cacheDir: file("cache"),
          cwd: root,
          entries: transforms.map((transform) => ({ transform })),
          env: SidecarEnvironment.merge(process.env, {
            NODE_OPTIONS: undefined,
            TTSC_CACHE_DIR: undefined,
            TTSC_NODE_BINARY: file("tools/node"),
            TTSC_TTSX_BINARY: file("tools/ttsx.js"),
            [TtsxNodeOptions.RECORD]: undefined,
          }),
          print: evaluator.print,
          tsconfig: file("tsconfig.json"),
          onDescriptorInputs:
            publish === null
              ? undefined
              : (files, since) => {
                  published.push(files);
                  begun.push(since);
                  publish();
                },
        }),
      );
    } catch (failure) {
      error = failure;
    }
    assert.ok(error instanceof Error, "the load fails");
    for (const since of begun)
      assert.ok(
        started <= since && since <= (evaluatedAt ?? Date.now()),
        `the load began at ${since}, asked at ${started} and read at ${evaluatedAt}`,
      );
    return {
      error,
      evaluated: evaluator.evaluations.map(({ command }) =>
        path.basename(command.env.TTSC_PLUGIN_ENTRY!),
      ),
      published,
    };
  };
  const names = (files: readonly string[] | undefined): string[] =>
    authored
      .filter((name) => files?.includes(name))
      .map((name) => path.basename(name));

  // Every ending of an evaluation, over a report that would have been good.
  const fail =
    (inputs?: string[], change?: (evaluation: Evaluation) => void) =>
    (evaluation: Evaluation) => {
      evaluation.report = AuthoredDescriptorEvaluator.failure(
        "boom",
        false,
        inputs,
      );
      change?.(evaluation);
      return { status: 1 };
    };
  const silent =
    (reply: answerCommands.IReply, extra = "") =>
    (evaluation: Evaluation) => {
      evaluation.report = undefined;
      evaluation.rows += extra;
      return reply;
    };
  const schema = [file("plugin/schema.json")];
  // Node reaches no `./name`, and `ttsx` then ends as the row says.
  const typed =
    (end: (evaluation: Evaluation) => answerCommands.IReply) =>
    (evaluation: Evaluation) => {
      if (evaluation.typed) return end(evaluation);
      evaluation.report = AuthoredDescriptorEvaluator.failure("no", true);
      evaluation.rows = `${JSON.stringify({ resolved: file("plugin/name.js") })}\n`;
      return { status: 1 };
    };
  const broken = ["./plugin/broken.cjs"];
  type Row = [
    name: string,
    transforms: string[],
    reply: Parameters<typeof load>[1],
    message: RegExp,
    files: string[],
  ];
  const rows: Row[] = [
    // 1.
    [
      "an error that lists a file",
      broken,
      fail(schema),
      /exit code 1\nboom$/,
      ["broken.cjs", "dep.cjs", "schema.json"],
    ],
    [
      "an error that lists nothing",
      broken,
      fail(),
      /exit code 1\nboom$/,
      ["broken.cjs", "dep.cjs"],
    ],
    [
      "a killed evaluator",
      broken,
      silent({ signal: "SIGKILL" }),
      /killed by signal SIGKILL/,
      ["broken.cjs", "dep.cjs"],
    ],
    [
      "a record cut off",
      broken,
      silent({ status: 3 }, '{"resolved":"'),
      /exit code 3$/,
      ["broken.cjs", "dep.cjs"],
    ],
    [
      "no record",
      broken,
      fail(schema, (evaluation) => (evaluation.rows = undefined)),
      /exit code 1\nboom$/,
      ["broken.cjs", "schema.json"],
    ],
    [
      "an answer that is no descriptor",
      broken,
      (evaluation) => void (evaluation.report!.descriptor = 1),
      /does not export a valid ttsc plugin/,
      ["broken.cjs", "dep.cjs"],
    ],
    // This answer is kept, so no other row uses its descriptor.
    [
      "an absent source",
      ["./plugin/good.cjs"],
      () => undefined,
      /plugin "kept" source does not exist/,
      ["dep.cjs", "good.cjs"],
    ],
    // 2.
    [
      "a typed factory that throws",
      ["./plugin/typed.ts"],
      typed(fail(schema)),
      /through ttsx failed with exit code 1\nboom$/,
      ["dep.cjs", "name.js", "schema.json", "typed.ts"],
    ],
    [
      "a type error",
      ["./plugin/typed.ts"],
      typed(silent({ status: 2 })),
      /through ttsx failed with exit code 2$/,
      ["dep.cjs", "name.js", "typed.ts"],
    ],
  ];
  const ledger = new TestFailureLedger();
  for (const [name, transforms, reply, message, files] of rows)
    ledger.row(name, () => {
      const { error, published } = load(transforms, reply);
      assert.match(error.message, message);
      assert.equal(published.length, 1, "one handoff");
      const named = published[0]!;
      assert.deepEqual(names(named), files);
      assert.deepEqual([...new Set(named)].sort(), named, "sorted and unique");
      assert.ok(named.every((one) => path.isAbsolute(one)));
    });
  // The link can be replaced, and what it leads to can be edited or appear.
  ledger.row("files listed behind a link", () => {
    const listed = ["alias/there.json", "alias/later/absent.json"].map((name) =>
      file(`plugin/${name}`),
    );
    const { published } = load(broken, fail(listed));
    assert.deepEqual(
      [
        ...listed,
        file("plugin/alias"),
        file("target/there.json"),
        file("target/later"),
      ].filter((one) => !published[0]!.includes(one)),
      [],
    );
  });

  // 3. The answer of `good.cjs` is kept, so only the broken one is evaluated.
  ledger.row("a kept answer beside a failure", () => {
    const good = "./plugin/good.cjs";
    load([good], () => undefined);
    const { evaluated, published } = load([good, ...broken], fail(schema));
    assert.deepEqual(evaluated, ["broken.cjs"]);
    assert.deepEqual(names(published[0]), [
      "broken.cjs",
      "dep.cjs",
      "good.cjs",
      "schema.json",
    ]);
  });
  ledger.row("a package that is not installed", () => {
    const { evaluated, published } = load(["absent-plugin"], () => undefined);
    assert.deepEqual(evaluated, []);
    assert.equal(published.length, 1);
    assert.ok(
      published[0]!.includes(file("node_modules/absent-plugin")),
      published[0]!.join("\n"),
    );
  });
  ledger.row("an entry without a request", () =>
    assert.deepEqual(load([""], () => undefined).published, []),
  );

  // 4. Neither the failure nor the refusal hides the other.
  ledger.row("a refused handoff", () => {
    const refusal = new Error("no watch");
    const { error, published } = load(broken, fail(), () => {
      throw refusal;
    });
    assert.equal(published.length, 1, "a failed owner is not asked again");
    assert.ok(error instanceof AggregateError);
    assert.match((error.errors[0] as Error).message, /exit code 1\nboom$/);
    assert.equal(error.errors[1], refusal);
    assert.equal(
      error.message,
      `${(error.errors[0] as Error).message}\nttsc: could not publish the files that repair a descriptor: no watch`,
    );
  });
  ledger.row("a load without a watch", () => {
    const { error } = load(broken, fail(schema), null);
    assert.match(error.message, /exit code 1\nboom$/);
  });
  ledger.throwIfFailed("Failed descriptors left files unnamed");
}
