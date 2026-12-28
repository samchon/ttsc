import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TsconfigReadTransaction } from "../../../../../packages/unplugin/src/core/tsconfig/TsconfigReadTransaction";
import { findDeclaredFileSpecs } from "../../../../../packages/unplugin/src/core/tsconfig/findDeclaredFileSpecs";
import { mergeMembershipPolicyOverlay } from "../../../../../packages/unplugin/src/core/tsconfig/mergeMembershipPolicyOverlay";
import { readEffectiveTsconfigPaths } from "../../../../../packages/unplugin/src/core/tsconfig/readEffectiveTsconfigPaths";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { readTsconfigReferences } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigReferences";
import { readTsconfigSourceSnapshot } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigSourceSnapshot";
import { selectReferencedProject } from "../../../../../packages/unplugin/src/core/tsconfig/selectReferencedProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a member of a tsconfig that the compiler would reject is left out,
 * and that the members beside it keep their meaning.
 *
 * The compiler reports the mistake. The adapter reads the same files before it,
 * and must neither fail first nor lose the project over one entry.
 *
 * 1. Read paths, content mappers, exclusions and references that hold one wrong
 *    entry beside a right one.
 * 2. Read a chain of configs that shares a parent, one that returns to its start,
 *    and one whose parent is a list.
 * 3. Route a module past a reference that cannot be read.
 *
 * @evidence contracts/testing.md#behavioral-verification The readers of the package parse real config files.
 * @evidence contracts/testing.md#independent-expectations The right entries are written beside the wrong ones, and the result is written out from them alone.
 * @evidence contracts/testing.md#distinguishing-cases A wrong entry stands before a right one, so a reader that stops at the first loses the second.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary projects. No compiler starts.
 */
export function test_malformed_config_members_leave_the_others_in_force(): void {
  const ledger = new TestFailureLedger();
  const project = (files: Record<string, unknown>) => {
    const root = TestProject.physicalPath(
      TestProject.createProject(
        Object.fromEntries(
          Object.entries(files).map(([name, value]) => [
            name,
            typeof value === "string" ? value : JSON.stringify(value),
          ]),
        ),
      ),
    );
    return (name: string): string => path.join(root, ...name.split("/"));
  };

  ledger.row("paths", () => {
    const at = project({
      "tsconfig.json": {
        compilerOptions: {
          paths: { "#a": "src/a.ts", "#b": [5, "src/b.ts"], "#c": [] },
        },
      },
    });
    assert.deepEqual(
      Object.entries(readEffectiveTsconfigPaths(at("tsconfig.json"))).map(
        ([key, targets]) => [key, targets.map((file) => path.resolve(file))],
      ),
      [["#b", [at("src/b.ts")]]],
    );
  });
  ledger.row("content mappers and exclusions", () => {
    const at = project({
      "tsconfig.json": {
        contentMappers: [
          null,
          { package: "broken", extensions: ".sql" },
          { package: "mapper", extensions: [7, "vue", ".vue"] },
        ],
        exclude: ["", 5, "generated"],
      },
    });
    const policy = readProjectMembershipPolicy(at("tsconfig.json"));
    assert.ok(policy.inputExtensions.includes(".vue"));
    assert.equal(policy.inputExtensions.includes(".sql"), false);
    assert.deepEqual(
      policy.excludedDirectories.map((directory) => path.resolve(directory)),
      [at("generated")],
    );
  });
  ledger.row("references", () => {
    const at = project({
      "tsconfig.json": {
        references: [
          null,
          {},
          { path: "" },
          { path: 5 },
          { path: "app" },
          { path: "lib/tsconfig.build.json" },
        ],
      },
      "list.json": { references: { path: "app" } },
      "broken.json": "{",
    });
    const read = (name: string): string[] =>
      readTsconfigReferences(at(name), new TsconfigReadTransaction());
    assert.deepEqual(read("tsconfig.json"), [
      at("app/tsconfig.json"),
      at("lib/tsconfig.build.json"),
    ]);
    assert.deepEqual(read("list.json"), []);
    assert.deepEqual(read("broken.json"), []);
    assert.deepEqual(read("absent.json"), []);
  });

  ledger.row("configs that share a parent or return to their start", () => {
    const at = project({
      "tsconfig.json": { extends: ["./left.json", "./right.json"] },
      "left.json": { extends: "./base.json" },
      "right.json": { extends: "./base.json" },
      "base.json": { extends: "./tsconfig.json" },
    });
    assert.deepEqual(
      readTsconfigSourceSnapshot(at("tsconfig.json"))
        .map((source) => path.basename(source.path))
        .sort(),
      ["base.json", "left.json", "right.json", "tsconfig.json"],
    );
  });
  ledger.row("a config that extends itself through a link", () => {
    const at = project({
      "tsconfig.json": { extends: "./linked/tsconfig.json" },
    });
    fs.symlinkSync(
      path.dirname(at("tsconfig.json")),
      at("linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.deepEqual(
      readTsconfigSourceSnapshot(at("tsconfig.json")).map(
        (source) => source.path,
      ),
      [at("tsconfig.json")],
    );
  });
  ledger.row("a parent that is a list", () => {
    const at = project({
      "tsconfig.json": { extends: "./list.json" },
      "list.json": [{ include: ["src"] }],
    });
    assert.equal(
      findDeclaredFileSpecs(at("tsconfig.json"), "include"),
      undefined,
    );
    assert.equal(findDeclaredFileSpecs(at("list.json"), "include"), null);
  });

  ledger.row("a reference that cannot be read", () => {
    const at = project({
      "tsconfig.json": {
        files: [],
        references: [{ path: "broken" }, { path: "app" }],
      },
      "broken/tsconfig.json": "{",
      "app/tsconfig.json": { include: ["."] },
      "app/main.ts": "export {};\n",
    });
    const selected = selectReferencedProject(
      at("app/main.ts"),
      at("tsconfig.json"),
    );
    assert.equal(selected.tsconfig, at("app/tsconfig.json"));
    assert.deepEqual(selected.consulted.sort(), [
      at("broken/tsconfig.json"),
      at("tsconfig.json"),
    ]);
  });

  ledger.row("options laid over a policy without their origin", () => {
    const base = {
      excludedDirectories: [],
      inputExtensions: [".ts", ".json"],
      sources: [],
    };
    const extensions = (options: Record<string, unknown>): string[] =>
      [
        ...mergeMembershipPolicyOverlay(base, options, path.resolve("project"))
          .inputExtensions,
      ].sort();
    assert.deepEqual(extensions({}), [".json", ".ts"]);
    assert.deepEqual(extensions({ allowJs: "yes" }), [".json", ".ts"]);
    assert.deepEqual(extensions({ resolveJsonModule: false }), [".ts"]);
    assert.deepEqual(extensions({ allowJs: true }), [
      ".cjs",
      ".js",
      ".json",
      ".jsx",
      ".mjs",
      ".ts",
    ]);
  });
  ledger.throwIfFailed("a wrong config member changed the right ones");
}
