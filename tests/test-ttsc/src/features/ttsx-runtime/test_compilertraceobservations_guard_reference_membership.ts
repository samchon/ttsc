import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a fixed source root does not hide changes in the files a
 * referenced project selects (#3338).
 *
 * 1. Give an empty parent a child with inherited composite or emit settings. Add a
 *    parent file that can enable a reference diagnostic.
 * 2. Add and remove the source of a listed declaration with a relative import.
 * 3. Keep unrelated siblings and ordinary fixed references reusable. Check
 *    overlapping includes with different extension sets and a shared child.
 *
 * @evidence contracts/testing.md#behavioral-verification The real recorder reads authored compiler reports and replay observes edits to temporary projects.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go verifyProjectReferences tests parent file count for a non-composite or noEmit child. getRedirectForResolution consults the declaration's source even when the declaration was already listed.
 * @evidence contracts/testing.md#distinguishing-cases Only the invalid child settings require the parent listing. A matching source matters under outDir and declarationDir. A sibling and a different extension do not.
 * @evidence contracts/testing.md#execution-ownership The test owns the projects, content sessions and trace. No process starts.
 */
export function test_compilertraceobservations_guard_reference_membership(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        files: ["main.ts"],
        references: [{ path: "./lib" }],
      }),
      "main.ts": "export {};",
      "lib/tsconfig.json": JSON.stringify({
        compilerOptions: { composite: true },
        include: ["src/**/*.ts"],
        references: [{ path: "../leaf" }],
      }),
      "lib/src/readme.md": "",
      "leaf/tsconfig.json": JSON.stringify({
        extends: "./settings.json",
        files: ["leaf.ts"],
      }),
      "leaf/leaf.ts": "export {};",
    }),
  );
  const at = (file: string) => path.join(root, file);
  const config = at("tsconfig.json");
  const session = () =>
    RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
  const observe = (...files: string[]) => {
    const contents = session();
    try {
      return CompilerTraceObservations.observe({
        output: [...files, at("main.ts")].join("\n"),
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
        manifestLine: "7.1",
      });
    } finally {
      contents.close();
    }
  };
  const capture = (...files: string[]) => {
    const proof = observe(...files);
    assert.ok(proof);
    return proof;
  };
  const replay = (proof: ReturnType<typeof capture>) => {
    const contents = session();
    try {
      return RuntimeInputProof.replay(proof, at("emit"), contents);
    } finally {
      contents.close();
    }
  };
  const added = at("lib/src/new.ts");
  for (const [compilerOptions, diagnostic] of [
    [{ composite: false }, "TS6306"],
    [{ composite: true, noEmit: true }, "TS6310"],
    [{ composite: true }, undefined],
  ] as const) {
    fs.writeFileSync(
      at("leaf/settings.json"),
      JSON.stringify({ compilerOptions }),
    );
    const proof = capture();
    assert.equal(replay(proof), undefined);
    fs.writeFileSync(added, "export {};");
    assert.equal(
      replay(proof),
      diagnostic ? at("lib/src") : undefined,
      diagnostic
        ? `a new parent root can enable ${diagnostic}`
        : "a valid child needs no parent listing",
    );
    fs.unlinkSync(added);
  }

  fs.writeFileSync(at("lib/src/keep.ts"), "export {};");
  for (const [directory, suffix, extension] of [
    ["dist", ".d.ts", ".ts"],
    ["types", ".d.mts", ".mts"],
  ] as const) {
    const declarations = at(`lib/${directory}/nested`);
    fs.mkdirSync(declarations, { recursive: true });
    const api = path.join(declarations, "api" + suffix);
    const dep = path.join(declarations, "dep" + suffix);
    const js = extension === ".ts" ? ".js" : ".mjs";
    fs.writeFileSync(api, `export * from "./dep${js}";`);
    fs.writeFileSync(dep, "export declare const n: number;");
    fs.writeFileSync(
      at("main.ts"),
      `export * from "./lib/${directory}/nested/api${js}";`,
    );
    fs.writeFileSync(
      at("lib/tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          composite: true,
          rootDir: "src",
          outDir: "dist",
          declarationDir: directory === "types" ? "types" : undefined,
        },
        include: ["src"],
      }),
    );
    const before = capture(api, dep);
    assert.equal(before[at("lib/src")]?.accessibleEntries, undefined);
    assert.equal(replay(before), undefined);
    const source = at("lib/src/nested/api" + extension);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(added, "export {};");
    fs.writeFileSync(path.join(path.dirname(source), "api" + js), "export {};");
    assert.equal(replay(before), undefined);
    fs.writeFileSync(source, "export {};");
    assert.equal(replay(before), source);
    const after = capture(api, dep);
    assert.equal(replay(after), undefined);
    fs.unlinkSync(source);
    assert.equal(replay(after), source);
  }

  // The library and a sibling share the same child. Both include the same
  // directory, but only the sibling includes JavaScript.
  fs.writeFileSync(
    config,
    JSON.stringify({
      files: ["main.ts"],
      references: [{ path: "./sibling.json" }, { path: "./lib" }],
    }),
  );
  fs.writeFileSync(at("main.ts"), "export {};");
  fs.writeFileSync(at("leaf/settings.json"), "{}");
  fs.writeFileSync(
    at("sibling.json"),
    JSON.stringify({
      compilerOptions: { composite: true, allowJs: true },
      include: ["shared"],
      references: [{ path: "./leaf" }],
    }),
  );
  fs.writeFileSync(
    at("lib/tsconfig.json"),
    JSON.stringify({
      compilerOptions: { composite: true },
      include: ["../shared"],
      references: [{ path: "../leaf" }],
    }),
  );
  fs.mkdirSync(at("shared"));
  const shared = capture();
  assert.equal(replay(shared), undefined);
  fs.writeFileSync(at("shared/new.js"), "export {};");
  assert.equal(replay(shared), at("shared"));

  fs.writeFileSync(
    at("lib/tsconfig.json"),
    JSON.stringify({
      contentMappers: [{ package: "mapper" }],
      include: ["src"],
    }),
  );
  assert.equal(observe(), undefined, "an unknown source extension is unsafe");
}
