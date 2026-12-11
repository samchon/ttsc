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
 * 3. Require ownership only for the listed external source.
 *
 * @evidence contracts/testing.md#behavioral-verification Native links and real file paths exercise cross-package selection through the actual workspace membership predicate.
 * @evidence contracts/testing.md#independent-expectations pnpm 10.6.4 lists a package linked under the positive workspace glob. The runtime's installed-package boundary still governs a physical node_modules target.
 * @evidence contracts/testing.md#distinguishing-cases Two external packages have compiler configs. The glob can discover only the linked one. A linked installed target still cannot replace entry output.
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
  } finally {
    for (const link of links) fs.unlinkSync(link);
    fs.rmSync(root, { recursive: true });
  }
}
