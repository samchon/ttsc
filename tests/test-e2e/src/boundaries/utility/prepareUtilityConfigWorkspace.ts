import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestUtilityPlugins } from "../../internal/ttsc/internal/TestUtilityPlugins";

/** Stages the executable configuration graph without the adapter workspace. */
export function prepareUtilityConfigWorkspace(
  root: string,
  fixtures: string,
): string {
  const tools = path.join(root, "tools");
  const fixtureTools = path.join(fixtures, "shared", "tools");
  const config = path.join(tools, "native-lint-config");
  TestProject.copyDirectory(
    path.join(fixtureTools, "native-lint-config"),
    config,
  );
  TestProject.copyDirectory(
    path.join(fixtureTools, "native-watch"),
    path.join(tools, "native-watch"),
  );
  TestUtilityPlugins.seedPackages(config, ["lint"]);
  fs.symlinkSync(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/lint/test/lint-contributor-demo",
    ),
    path.join(config, "node_modules/lint-contributor-demo"),
    "junction",
  );
  const generated = path.join(config, ".next/types");
  fs.mkdirSync(generated, { recursive: true });
  fs.copyFileSync(
    path.join(config, "templates/next-types.ts"),
    path.join(generated, "generated.ts"),
  );

  const volume = path.parse(config).root;
  const absentAncestor = path.join(volume, "ttsc-lint-absent-ancestor");
  const absentMain = path.join(volume, "ttsc-lint-absent-root-main.js");
  for (const location of [absentAncestor, absentMain])
    assert.throws(() => fs.lstatSync(location), { code: "ENOENT" });
  for (const [name, main] of [
    ["root-boundary-absent-main", path.join(absentAncestor, "main.cjs")],
    ["root-boundary-root-main", absentMain],
    [
      "root-boundary-owned-main",
      path.join(config, "owned-root-boundary/target.cjs"),
    ],
  ] as const) {
    const target = path.join(config, "node_modules", name);
    fs.mkdirSync(target);
    fs.writeFileSync(
      path.join(target, "package.json"),
      JSON.stringify({ main }),
    );
    if (name !== "root-boundary-owned-main")
      fs.copyFileSync(
        path.join(config, "root-boundary-templates", name, "index.js"),
        path.join(target, "index.js"),
      );
  }

  const wrappers = path.join(root, "lint-wrappers");
  for (const mode of ["fallback", "selected"]) {
    const target = path.join(wrappers, mode);
    TestProject.copyDirectory(
      path.join(fixtureTools, "native-lint-wrappers", mode),
      target,
    );
    const tsconfig = path.join(target, "tsconfig.json");
    const wrapper = JSON.parse(fs.readFileSync(tsconfig, "utf8")) as {
      extends: string;
      include: string[];
      files: string[];
    };
    const original = path.join(tools, "native-lint-wrappers", mode);
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({
        ...wrapper,
        extends: path.resolve(original, wrapper.extends),
        files: wrapper.files.map((file) => path.resolve(original, file)),
      }),
    );
  }
  return wrappers;
}
