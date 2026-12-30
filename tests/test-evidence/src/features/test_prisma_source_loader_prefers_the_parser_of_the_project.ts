import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the schema parser is the one the project installed, and that a
 * rejection says which one spoke.
 *
 * Prisma's rules move between major versions, so parsing with a parser the
 * project never chose turns a valid schema into a build failure.
 *
 * 1. Give one project its own parser, one none, and one a module that is no
 *    parser.
 * 2. Load one schema with each.
 * 3. Load a schema both kinds of parser reject and read the version and the origin
 *    in each reason.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadPrismaModels over three project roots. The project's parser answers with a model no schema declares, so its answer cannot come from the plugin's parser.
 * @evidence contracts/testing.md#independent-expectations The authored parser names its model, its version 6.0.0-authored and its failure; the plugin's own version is read from its manifest and not from the message.
 * @evidence contracts/testing.md#distinguishing-cases A project parser wins, an absent one falls back, and so does an installed module without get_datamodel. When neither project nor plugin can resolve a parser, loadPrismaModels rejects with both failure reasons. A model without a name is no unit. A coloured JSON envelope and a plain message both become the reason.
 * @evidence contracts/testing.md#execution-ownership The matching src/features export is discovered by test-evidence's runner. The loader resolves authored modules below a temporary root in this process; nothing is installed.
 */
export async function test_prisma_source_loader_prefers_the_parser_of_the_project(): Promise<void> {
  const loader = fileURLToPath(
    new URL(
      "../../../../packages/evidence/src/internal/loadPrismaModels.ts",
      import.meta.url,
    ),
  );
  const { loadPrismaModels } = createRequire(import.meta.url)(loader) as {
    loadPrismaModels(
      request: {
        root: string;
        sets: Array<{ id: string; files: string[] }>;
      },
      open?: unknown,
      createResolver?: (filename: string) => NodeRequire,
    ): Promise<{
      documents: Array<{ models: Array<{ name: string }> }>;
      problems: Array<{ message: string }>;
    }>;
  };
  const plugin: string = createRequire(loader)(
    "@prisma/prisma-schema-wasm/package.json",
  ).version;
  const root = TestProject.tmpdir("prisma-project-parser-");
  const module = "node_modules/@prisma/prisma-schema-wasm";
  const manifest = JSON.stringify({
    name: "@prisma/prisma-schema-wasm",
    version: "6.0.0-authored",
    main: "index.js",
  });
  try {
    const load = async (name: string, files: Record<string, string>) => {
      const project = path.join(root, name);
      TestProject.writeFiles(project, {
        "package.json": "{}",
        "valid.prisma":
          'datasource db {\n  provider = "postgresql"\n}\n\nmodel Sale {\n  id Int @id\n}\n',
        "broken.prisma": "model Sale {\n",
        ...files,
      });
      const result = await loadPrismaModels({
        root: project,
        sets: [
          { id: "valid", files: ["valid.prisma"] },
          { id: "broken", files: ["broken.prisma"] },
        ],
      });
      return {
        models: result.documents.map((document) =>
          document.models.map((model) => model.name),
        ),
        problems: result.problems.map((problem) => problem.message),
      };
    };
    const parser = (failure: string) => ({
      [`${module}/package.json`]: manifest,
      [`${module}/index.js`]: `exports.get_datamodel = (input) => {
        if (JSON.parse(input).prismaSchema[0][0] === "broken.prisma") throw new Error(${JSON.stringify(failure)});
        return JSON.stringify({ models: [{}, { name: "" }, { name: 1 }, { name: "FromTheProject" }] });
      };`,
    });

    const ledger = new TestFailureLedger();
    await ledger.rowAsync("envelope", async () => {
      assert.deepEqual(
        await load(
          "envelope",
          parser(
            JSON.stringify({
              message: "\u001b[1;91mno closing brace\u001b[0m\n",
            }),
          ),
        ),
        {
          models: [["FromTheProject"]],
          problems: [
            "no closing brace (parsed by @prisma/prisma-schema-wasm@6.0.0-authored resolved from the project)",
          ],
        },
      );
    });
    await ledger.rowAsync("plain", async () => {
      assert.deepEqual((await load("plain", parser(" plain "))).problems, [
        "plain (parsed by @prisma/prisma-schema-wasm@6.0.0-authored resolved from the project)",
      ]);
    });
    for (const [name, files] of [
      ["absent", {}],
      [
        "foreign",
        {
          [`${module}/package.json`]: manifest,
          [`${module}/index.js`]: "exports.get_datamodel = 1;",
        },
      ],
    ] as const) {
      await ledger.rowAsync(name, async () => {
        const { models, problems } = await load(name, files);
        assert.deepEqual(models, [["Sale"]]);
        assert.equal(problems.length, 1);
        assert.ok(
          problems[0]!.endsWith(
            `(parsed by @prisma/prisma-schema-wasm@${plugin} resolved from the plugin)`,
          ),
          problems[0],
        );
      });
    }
    await ledger.rowAsync("both origins missing", async () => {
      const missing = ((id: string) => {
        throw new Error(`cannot resolve ${id}`);
      }) as unknown as NodeRequire;
      await assert.rejects(
        () => loadPrismaModels({ root, sets: [] }, undefined, () => missing),
        /no Prisma schema parser could be resolved \(project: cannot resolve @prisma\/prisma-schema-wasm\/package\.json; plugin: cannot resolve @prisma\/prisma-schema-wasm\/package\.json\)/u,
      );
    });
    ledger.throwIfFailed("a project got the answer of another parser");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
