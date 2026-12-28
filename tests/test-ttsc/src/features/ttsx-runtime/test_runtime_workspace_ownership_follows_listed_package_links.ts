import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeProjectOwnership } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectOwnership";

/**
 * Verifies physical package ownership for pnpm members reached through links.
 *
 * 1. Link an external package and an installed package under a workspace glob.
 * 2. Query their physical sources and one external source without a link.
 * 3. Check the manifest and config observations shared by two source directories,
 *    and those of a listed directory without a manifest.
 * 4. Add a nearer config and retarget the link between builds.
 *
 * @evidence contracts/testing.md#behavioral-verification Native links and real files exercise runtime and emit ownership. The emit observer reports each consulted config and its file kind.
 * @evidence contracts/testing.md#independent-expectations pnpm 10.6.4 lists a package linked under the positive workspace glob. The runtime's installed-package boundary still governs a physical node_modules target.
 * @evidence contracts/testing.md#distinguishing-cases The linked package qualifies and its installed sibling does not. Two branches share one config observation. A directory cannot select a config. The next build sees a nearer file and a retargeted link drops the former owner.
 * @evidence contracts/testing.md#execution-ownership The ttsc unit runner owns the workspace, link targets and created links. The links are unlinked before removing the temporary tree.
 */
export function test_runtime_workspace_ownership_follows_listed_package_links(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-workspace-links-"));
  const links: string[] = [];
  try {
    const write = (file: string, content: string) => {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
      return fs.realpathSync.native(target);
    };
    write("workspace/pnpm-workspace.yaml", 'packages: ["packages/*"]\n');
    write("workspace/package.json", '{"name":"root"}');
    const tsconfig = write("workspace/tsconfig.json", "{}");
    fs.mkdirSync(path.join(root, "workspace/packages"));
    const results = [
      { name: "listed", directory: "external/listed", expected: true },
      {
        name: "installed",
        directory: "external/node_modules/installed",
        expected: false,
      },
      { name: "unlisted", directory: "external/unlisted", expected: false },
    ].map(({ name, directory, expected }) => {
      write(`${directory}/package.json`, JSON.stringify({ name }));
      write(`${directory}/tsconfig.json`, "{}");
      const source = write(`${directory}/index.ts`, "export {};");
      if (name !== "unlisted") {
        const link = path.join(root, "workspace/packages", name);
        fs.symlinkSync(path.dirname(source), link, "junction");
        links.push(link);
      }
      return { name, source, expected };
    });
    assert.deepEqual(
      results.map(({ name, source }) => [
        name,
        RuntimeProjectOwnership.hasWorkspaceDependencyConfig(source, tsconfig),
      ]),
      results.map(({ name, expected }) => [name, expected]),
    );
    // A directory of the running process is answered once.
    const own = path.join(path.dirname(results[0]!.source), "tsconfig.json");
    fs.renameSync(own, `${own}.moved`);
    assert.equal(
      RuntimeProjectOwnership.hasWorkspaceDependencyConfig(
        path.join(path.dirname(own), "sibling.ts"),
        tsconfig,
      ),
      true,
    );
    fs.renameSync(`${own}.moved`, own);
    const owners = () => {
      const scope = RuntimeProjectOwnership.workspaceBuild(tsconfig)!;
      assert.ok(
        scope
          .candidates()
          ?.includes(path.join(path.dirname(tsconfig), "packages", "listed")),
        "a linked workspace source can be emitted under its lexical root",
      );
      return results.map(({ source }) => scope.owner(source));
    };
    const selected = (index: number) =>
      path.join(path.dirname(results[index]!.source), "tsconfig.json");
    assert.deepEqual(owners(), [selected(0), null, null]);
    const left = write("external/listed/src/left/index.ts", "export {};");
    const right = write("external/listed/src/right/index.ts", "export {};");
    const nested = path.join(path.dirname(left), "tsconfig.json");
    fs.mkdirSync(nested);
    const manifest = path.join(path.dirname(selected(0)), "package.json");
    const observed: [string, string | undefined][] = [];
    const scope = RuntimeProjectOwnership.workspaceBuild(
      tsconfig,
      (paths, kind) => {
        for (const file of paths)
          if (file === manifest || path.basename(file) === "tsconfig.json")
            observed.push([file, kind]);
      },
    )!;
    scope.candidates();
    assert.equal(scope.owner(left), selected(0));
    assert.equal(scope.owner(right), selected(0));
    assert.deepEqual(observed, [
      [manifest, "file"],
      [nested, "directory"],
      [path.join(path.dirname(selected(0)), "src/tsconfig.json"), "missing"],
      [selected(0), "file"],
      [path.join(path.dirname(right), "tsconfig.json"), "missing"],
    ]);
    fs.mkdirSync(path.join(path.dirname(tsconfig), "packages", "empty"));
    const absent: string[] = [];
    RuntimeProjectOwnership.workspaceBuild(tsconfig, (paths, kind) => {
      for (const file of paths)
        if (kind === "missing" && path.basename(path.dirname(file)) === "empty")
          absent.push(path.basename(file));
    })!.candidates();
    assert.deepEqual(absent, ["package.json", "package.json5", "package.yaml"]);
    fs.rmdirSync(nested);
    fs.writeFileSync(nested, "{}");
    const next = RuntimeProjectOwnership.workspaceBuild(tsconfig)!;
    assert.equal(next.owner(left), nested);
    assert.equal(next.owner(right), selected(0));
    const listed = links.shift()!;
    fs.unlinkSync(listed);
    fs.symlinkSync(path.dirname(results[2]!.source), listed, "junction");
    links.push(listed);
    assert.deepEqual(owners(), [null, null, selected(2)]);
  } finally {
    for (const link of links) fs.unlinkSync(link);
    fs.rmSync(root, { recursive: true });
  }
}
