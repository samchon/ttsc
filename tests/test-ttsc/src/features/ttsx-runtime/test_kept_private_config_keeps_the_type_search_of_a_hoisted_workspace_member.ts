import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { KeptPrivateConfig } from "../../../../../packages/ttsc/src/launcher/internal/KeptPrivateConfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a private config is kept for a workspace member without its own
 * dependency installation, where the compiler's type search from the kept place
 * is the member's, and refused once the two searches differ.
 *
 * 1. Lay out a workspace whose hoisted installation holds the member's types, and
 *    a member with no `node_modules`.
 * 2. Keep a config that extends the member's and names its types, and require it
 *    in the workspace's default cache root, outside the member, with the
 *    compiler checking a use of those types through it.
 * 3. Give the member's parent an installation the workspace cache root does not
 *    meet, and require nothing to be kept.
 *
 * @evidence contracts/testing.md#behavioral-verification The exported keep places the file, and the workspace's pinned TypeScript-Go checks a project through the kept file.
 * @evidence contracts/testing.md#independent-expectations The kept place is the authored workspace's node_modules/.cache/ttsc/ttsx-configs, and the compiler alone decides whether the hoisted types resolve.
 * @evidence contracts/testing.md#distinguishing-cases A hoisted installation both places meet is kept; an intermediate installation only the member meets is refused.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary workspace and runs the native compiler without emitting.
 */
export function test_kept_private_config_keeps_the_type_search_of_a_hoisted_workspace_member(): void {
  const workspace = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-hoisted-member-"),
  );
  const write = (file: string, text: string): string => {
    const target = path.join(workspace, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    return target;
  };
  write("package.json", JSON.stringify({ workspaces: ["apps/*"] }));
  write(
    "node_modules/@types/hoisted/index.d.ts",
    "declare const hoisted: 1;\n",
  );
  const member = path.join(workspace, "apps", "member");
  const config = write(
    "apps/member/tsconfig.json",
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }),
  );
  const entry = write(
    "apps/member/entry.ts",
    "export const seen: 1 = hoisted;\n",
  );
  const text = JSON.stringify({
    extends: config,
    compilerOptions: { types: ["hoisted"] },
    files: [entry],
  });

  // 2. Kept in the workspace's cache root, with the member's type search.
  const kept = KeptPrivateConfig.keep(member, "hoisted.tsconfig.json", text);
  assert.equal(
    kept,
    path.join(
      workspace,
      "node_modules",
      ".cache",
      "ttsc",
      "ttsx-configs",
      "hoisted.tsconfig.json",
    ),
  );
  const checked = TestProject.spawn(
    TestProject.TSGO_BINARY,
    ["-p", kept!, "--pretty", "false"],
    { cwd: member },
  );
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);

  // 3. An installation only the member meets refuses the place.
  write("apps/node_modules/.keep", "");
  assert.equal(
    KeptPrivateConfig.keep(member, "intermediate.tsconfig.json", text),
    undefined,
  );
}
