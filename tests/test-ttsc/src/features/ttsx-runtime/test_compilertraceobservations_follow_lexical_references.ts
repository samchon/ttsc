import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";
import { recordReferenceTrace } from "../../internal/recordReferenceTrace";

/**
 * Verifies that the compiler reads relative references and inherited configs
 * beside the selected name of a linked project (#3357).
 *
 * 1. Give the link and its physical target separate siblings and base configs.
 * 2. Edit the nested project and inherited settings through each spelling.
 * 3. Keep ordinary launches anchored physically and refuse a growing link cycle.
 *
 * @evidence contracts/testing.md#behavioral-verification Trace capture and replay follow a directory junction. The launch control reads its config directly.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go GetParsedCommandLineOfConfigFilePath passes the selected filename's directory to the parser. Changing noEmit on that branch can introduce TS6310.
 * @evidence contracts/testing.md#distinguishing-cases An edit beside the physical target is irrelevant. Distinct lexical parents select different files. An expanding loop cannot supply a finite proof.
 * @evidence contracts/testing.md#execution-ownership This unit owns temporary configs, links and the authored listing. No process starts.
 */
export function test_compilertraceobservations_follow_lexical_references(): void {
  const settings = (noEmit: boolean) =>
    JSON.stringify({ compilerOptions: { composite: true, noEmit } });
  const leaf = (noEmit: boolean) =>
    JSON.stringify({
      compilerOptions: { composite: true, noEmit },
      files: ["entry.ts"],
    });
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "main.ts": "export {};",
      "tsconfig.json": JSON.stringify({
        files: ["main.ts"],
        references: [{ path: "./lib" }, { path: "./sibling/lib" }],
      }),
      "other/lib/tsconfig.json": JSON.stringify({
        extends: "../settings.json",
        files: ["entry.ts"],
        references: [{ path: "../leaf" }],
      }),
      "other/lib/entry.ts": "export {};",
      "settings.json": settings(false),
      "sibling/settings.json": settings(false),
      "sibling/leaf/tsconfig.json": leaf(false),
      "sibling/leaf/entry.ts": "export {};",
      "other/settings.json": settings(false),
      "leaf/tsconfig.json": leaf(false),
      "leaf/entry.ts": "export {};",
      "other/leaf/tsconfig.json": leaf(false),
      "other/leaf/entry.ts": "export {};",
    }),
  );
  const at = (file: string) => path.join(root, file);
  fs.symlinkSync(at("other/lib"), at("lib"), "junction");
  fs.symlinkSync(at("other/lib"), at("sibling/lib"), "junction");
  const replay = recordReferenceTrace(root);
  assert.equal(replay(), undefined);
  const selected = at("leaf/tsconfig.json");
  fs.writeFileSync(selected, leaf(true));
  assert.equal(replay(), selected, "a linked config lost its selected leaf");
  fs.writeFileSync(selected, leaf(false));
  const sibling = at("sibling/leaf/tsconfig.json");
  fs.writeFileSync(sibling, leaf(true));
  assert.equal(replay(), sibling);
  fs.writeFileSync(sibling, leaf(false));
  fs.writeFileSync(at("settings.json"), settings(true));
  assert.equal(replay(), at("settings.json"));
  fs.writeFileSync(at("settings.json"), settings(false));
  fs.writeFileSync(at("other/leaf/tsconfig.json"), leaf(true));
  fs.writeFileSync(at("other/settings.json"), settings(true));
  assert.equal(replay(), undefined);
  const launched = readProjectConfig({ tsconfig: at("lib/tsconfig.json") });
  assert.equal(launched.compilerOptions.noEmit, true);

  fs.symlinkSync(at("other/lib"), at("other/lib/again"), "junction");
  fs.writeFileSync(
    at("other/lib/tsconfig.json"),
    JSON.stringify({ references: [{ path: "./again" }] }),
  );
  const config = at("tsconfig.json");
  const contents = RuntimeInputContents.open(
    config,
    undefined,
    RuntimeInputProof.textCodec,
  );
  try {
    assert.equal(
      CompilerTraceObservations.observe({
        output: at("main.ts"),
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
        manifestLine: "7.1",
      }),
      undefined,
    );
  } finally {
    contents.close();
  }
}
