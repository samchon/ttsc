import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphQuestion } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphQuestion.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the graph benchmark asks exactly the question that its manifest names
 * (#3934).
 *
 * 1. Choose a question by its id, by its family, and by its family in one
 *    repository.
 * 2. Choose one that the manifest does not hold, and none at all.
 * 3. Read a file that another text replaced, one outside the directory, and one
 *    whose bytes are no UTF-8.
 * 4. Read manifests in which one field is wrong.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses take their question from here, and the suite takes its list of prompts.
 * @evidence contracts/testing.md#independent-expectations ITtscBenchmarkGraphPrompt defines the digest over the exact bytes of the file. The case computes it itself.
 * @evidence contracts/testing.md#distinguishing-cases The id wins over a family. The repository narrows a family, and an id of another one is an error (#3955). A digest of decoded text would accept the file that is no UTF-8 with a digest of other bytes.
 * @evidence contracts/testing.md#execution-ownership The case writes its own manifest and questions and starts no process.
 */
export function test_benchmark_questions_are_read_by_one_rule(): void {
  const failures = new TestFailureLedger();
  const { list, select } = TtscBenchmarkGraphQuestion;
  const root = TestProject.tmpdir("questions-");
  const directory = path.join(root, "questions");
  fs.mkdirSync(directory);
  const broken = Buffer.from([0x68, 0x69, 0xff]);
  fs.writeFileSync(path.join(directory, "common.md"), "\nHow does it start?\n");
  fs.writeFileSync(path.join(directory, "vue.md"), "Who renders?\n");
  fs.writeFileSync(path.join(directory, "broken.md"), broken);
  fs.writeFileSync(path.join(root, "outside.md"), "Outside?\n");
  const digest = (content: string | Buffer) =>
    crypto.createHash("sha256").update(content).digest("hex");
  const prompt = (
    id: string,
    repo: string,
    family: string,
    file: string,
    questionSha256: string,
  ) => ({
    id,
    repo,
    family,
    file,
    fixtureBranch: "graph",
    tsconfig: "tsconfig.json",
    questionSha256,
  });
  const common = digest("\nHow does it start?\n");
  const prompts = [
    prompt("zod-common-v1", "zod", "common", "common.md", common),
    prompt("vue-common-v1", "vue", "common", "common.md", common),
    prompt(
      "vue-dedicated-v1",
      "vue",
      "dedicated",
      "vue.md",
      digest("Who renders?\n"),
    ),
    prompt("changed", "vue", "dedicated", "vue.md", digest("Who else?\n")),
    prompt("bytes", "vue", "dedicated", "broken.md", digest(broken)),
    prompt(
      "decoded",
      "vue",
      "dedicated",
      "broken.md",
      digest(broken.toString("utf8")),
    ),
    prompt(
      "outside",
      "vue",
      "dedicated",
      "../outside.md",
      digest("Outside?\n"),
    ),
  ];
  const write = (manifest: unknown) =>
    fs.writeFileSync(
      path.join(directory, "manifest.json"),
      JSON.stringify(manifest),
    );
  write({ schemaVersion: 1, prompts });

  for (const [options, id, text] of [
    [{ "prompt-id": "vue-dedicated-v1" }, "vue-dedicated-v1", "Who renders?"],
    [{ "prompt-family": "common" }, "zod-common-v1", "How does it start?"],
    [
      { "prompt-family": "common", repo: "vue" },
      "vue-common-v1",
      "How does it start?",
    ],
    [
      {
        "prompt-id": "zod-common-v1",
        "prompt-family": "dedicated",
        repo: "zod",
      },
      "zod-common-v1",
      "How does it start?",
    ],
    [{ "prompt-id": "bytes" }, "bytes", "hi\uFFFD"],
  ] as const)
    failures.row(JSON.stringify(options), () => {
      const question = select(options, directory);
      assert.deepEqual(
        [question?.entry.id, question?.text, question?.questionSha256],
        [id, text, prompts.find((entry) => entry.id === id)!.questionSha256],
      );
    });
  failures.row("no prompt is named", () =>
    assert.equal(select({ repo: "vue" }, directory), undefined),
  );
  for (const [options, message] of [
    [{ "prompt-id": "vue-v2" }, /^unknown --prompt-id vue-v2; .*vue-common-v1/],
    [
      { "prompt-family": "dedicated", repo: "zod" },
      /^no manifest prompt for --prompt-family dedicated repo zod$/,
    ],
    [
      { "prompt-id": "zod-common-v1", repo: "vue" },
      /^--prompt-id zod-common-v1 asks about zod, and --repo names vue$/,
    ],
    [{ "prompt-id": "changed" }, /hash mismatch for vue\.md/],
    [{ "prompt-id": "decoded" }, /hash mismatch for broken\.md/],
    [{ "prompt-id": "outside" }, /escapes its root: \.\.\/outside\.md$/],
  ] as const)
    failures.row(JSON.stringify(options), () =>
      assert.throws(() => select(options, directory), { message }),
    );

  const entry = prompts[0]!;
  for (const [name, manifest] of [
    ["another version", { schemaVersion: 2, prompts }],
    ["no list", { schemaVersion: 1 }],
    ...(
      [
        ["id", 1],
        ["repo", undefined],
        ["family", "other"],
        ["file", null],
        ["fixtureBranch", "ttsc"],
        ["tsconfig", undefined],
        ["questionSha256", "unknown"],
      ] as const
    ).map(
      ([key, value]) =>
        [
          key,
          {
            schemaVersion: 1,
            prompts: [...prompts, { ...entry, [key]: value }],
          },
        ] as const,
    ),
  ] as const)
    failures.row(`manifest: ${name}`, () => {
      write(manifest);
      assert.throws(() => list(directory), {
        message: /^invalid graph benchmark prompt manifest: /,
      });
    });
  failures.throwIfFailed("a graph run asks another question");
}
