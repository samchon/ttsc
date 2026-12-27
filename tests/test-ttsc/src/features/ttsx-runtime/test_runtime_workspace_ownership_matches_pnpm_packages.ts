import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { RuntimeProjectOwnership } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectOwnership";

/**
 * Verifies which pnpm workspace dependencies can select their own config.
 *
 * 1. Create workspaces using an omitted list, wildcards and negated patterns.
 * 2. Query physical sources with different manifests and config boundaries, for a
 *    run and for an emit, and the root from one of its packages.
 * 3. Compare the selected packages with the corresponding pnpm list results.
 * 4. Read the whole answer the lint host receives for a member list, a list that
 *    leaves the root, an empty one, one that a regular file blocks and three it
 *    cannot use.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the runtime ownership predicate over real temporary paths, workspace manifests and compiler configs.
 * @evidence contracts/testing.md#independent-expectations pnpm 10.6.4 lists the authored alternative manifest and glob cases. A package needs its own config to change the runtime selection.
 * @evidence contracts/testing.md#distinguishing-cases Covers absent patterns, direct and recursive hidden directories, escaped and unescaped parentheses, native case aliases, negations, an unproven absolute exclusion, ignored directories, alternate manifests and an absent own config.
 * @evidence contracts/testing.md#execution-ownership The ttsc unit runner owns a fresh directory and removes its ordinary files after collecting all case results. No consumer or compiler subprocess runs in this test.
 */
export function test_runtime_workspace_ownership_matches_pnpm_packages(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-workspace-owner-"));
  const failures: Error[] = [];
  try {
    for (const scenario of [
      {
        name: "omitted",
        workspace: "linkWorkspacePackages: true\n",
        members: [],
      },
      {
        name: "wildcard",
        workspace: 'packages: ["packages/*/", "!packages/excluded/"]\n',
        members: ["ordinary", "json5", "yaml", "dir(alt)"],
      },
      {
        name: "extglob",
        workspace: 'packages: ["packages/!(excluded)"]\n',
        members: [".hidden", "ordinary", "json5", "yaml", "dir(alt)"],
      },
      {
        name: "double-negation",
        workspace: 'packages: ["packages/*", "!!packages/excluded"]\n',
        members: ["ordinary", "json5", "yaml", "excluded", "dir(alt)"],
      },
      {
        name: "absolute-exclusion",
        workspace: 'packages: ["packages/*", "!/packages/excluded"]\n',
        members: [],
      },
      {
        name: "hidden-from-static-prefix",
        workspace: 'packages: ["packages/.hidden/**"]\n',
        members: [".hidden", ".hidden/child"],
      },
      {
        name: "hidden-after-globstar",
        workspace: 'packages: ["packages/**/.hidden/**"]\n',
        members: [],
      },
      {
        name: "unescaped-parentheses",
        workspace: 'packages: ["packages/dir(alt)"]\n',
        members: [],
      },
      {
        name: "escaped-parentheses",
        workspace: "packages: ['packages/dir\\(alt\\)']\n",
        members: ["dir(alt)"],
      },
      {
        name: "native-prefix",
        workspace: 'packages: ["PACKAGES/ordinary"]\n',
        members: [],
      },
    ]) {
      const write = (file: string, contents: string) => {
        const target = path.join(root, scenario.name, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, contents);
        return fs.realpathSync.native(target);
      };
      write("pnpm-workspace.yaml", scenario.workspace);
      write("package.json", '{"name":"root"}');
      const selected = write("tsconfig.json", "{}");
      const source = write("entry.ts", "export {};");
      assert.equal(
        RuntimeProjectOwnership.hasWorkspaceDependencyConfig(source, selected),
        false,
      );
      const sources = [
        ".hidden",
        ".hidden/child",
        "ordinary",
        "json5",
        "yaml",
        "excluded",
        "bower_components",
        "no-config",
        "no-manifest",
        "dir(alt)",
      ].map((name) => {
        const directory = `packages/${name}`;
        const manifest =
          name === "json5"
            ? ["package.json5", "{ name: 'json5' }"]
            : name === "yaml"
              ? ["package.yaml", "name: yaml\n"]
              : ["package.json", JSON.stringify({ name })];
        if (name !== "no-manifest")
          write(`${directory}/${manifest[0]}`, manifest[1]!);
        if (name !== "no-config") write(`${directory}/tsconfig.json`, "{}");
        return [
          name,
          write(`${directory}/src/index.ts`, "export {};"),
        ] as const;
      });
      // The root is a package of its workspace, whatever the list names.
      assert.equal(
        RuntimeProjectOwnership.hasWorkspaceDependencyConfig(
          source,
          path.join(path.dirname(selected), "packages/ordinary/tsconfig.json"),
        ),
        scenario.name !== "absolute-exclusion",
        scenario.name,
      );
      const emitted = RuntimeProjectOwnership.workspaceBuild(selected);
      for (const [packageName, dependency] of sources) {
        const expected =
          scenario.members.includes(packageName) ||
          (scenario.name === "native-prefix" &&
            packageName === "ordinary" &&
            fs.existsSync(
              path.join(root, scenario.name, "PACKAGES", "ordinary"),
            ));
        const actual = RuntimeProjectOwnership.hasWorkspaceDependencyConfig(
          dependency,
          selected,
        );
        // An emit names the config itself, never one above the package.
        const owner = emitted?.owner(dependency) ?? null;
        const own = path.join(
          path.dirname(path.dirname(dependency)),
          "tsconfig.json",
        );
        if (actual !== expected || owner !== (expected ? own : null))
          failures.push(
            new Error(
              `${scenario.name}/${packageName}: expected ${expected}, got ${actual} and ${owner}`,
            ),
          );
      }
    }
    assertNativeAnswers(fs.realpathSync.native(root));
  } finally {
    fs.rmSync(root, { recursive: true });
  }
  if (failures.length)
    throw new AggregateError(failures, "pnpm workspace package ownership");
}

/** The lint host decodes this object from the helper's output. */
function assertNativeAnswers(root: string): void {
  const { answer, packageDirectoryObservation } = createRequire(
    import.meta.url,
  )("../../../../../packages/ttsc/internal/pnpm-workspace.cjs") as {
    answer: (root: string, content: string) => unknown;
    packageDirectoryObservation: (parent: string) => string;
  };
  const workspace = path.join(root, "native-answer", "workspace");
  const at = (...names: string[]): string => path.join(workspace, ...names);
  for (const directory of [
    at("packages", "one"),
    at("packages", "empty"),
    at("..", "sibling"),
  ]) {
    fs.mkdirSync(directory, { recursive: true });
    if (path.basename(directory) !== "empty")
      fs.writeFileSync(path.join(directory, "package.yaml"), "name: member\n");
  }
  const manifestNames = ["package.json", "package.json5", "package.yaml"];
  const member = (directory: string) => ({ directory, physical: directory });
  const received = (content: string): unknown =>
    JSON.parse(JSON.stringify(answer(workspace, content)));
  assert.deepEqual(received("packages: [packages/*]\n"), {
    manifestNames,
    leavesRoot: false,
    inputs: {
      entries: {
        [at("packages")]: packageDirectoryObservation(at("packages")),
      },
      candidates: {
        [at("packages", "empty")]: {},
        [at("packages", "one")]: {
          manifest: "package.yaml",
          physical: at("packages", "one"),
        },
      },
    },
    packages: [member(at("packages", "one"))],
  });
  assert.deepEqual(received('packages: ["../sibling", "!../x"]\n'), {
    manifestNames,
    leavesRoot: true,
    inputs: null,
    packages: [member(at("..", "sibling"))],
  });
  assert.deepEqual(received("packages: []\n"), {
    manifestNames,
    leavesRoot: false,
    inputs: { entries: {}, candidates: {} },
    packages: [],
  });
  // A regular file blocks both wildcards and the literal, and proves that
  // neither has a member (samchon/ttsc#3600).
  fs.writeFileSync(at("blocked"), "not a directory");
  assert.deepEqual(
    received("packages: [blocked/*, blocked/deeper/*, blocked/member]\n"),
    {
      manifestNames,
      leavesRoot: false,
      inputs: {
        entries: {
          [at("blocked")]: "file",
          [at("blocked", "deeper")]: "missing",
        },
        candidates: { [at("blocked", "member")]: {} },
      },
      packages: [],
    },
    "a regular file in the way withdrew the proof",
  );
  for (const unusable of [
    "packages: [unclosed\n",
    "packages: one\n",
    `packages: [${JSON.stringify(at("packages", "*"))}]\n`,
  ])
    assert.equal(received(unusable), null, unusable);
}
