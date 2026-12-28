import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { mergeMembershipPolicyOverlay } from "../../../../../packages/unplugin/src/core/tsconfig/mergeMembershipPolicyOverlay";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an inline output directory replaces the inherited one, so sources
 * below the old directory count and emitted files below the new one do not.
 *
 * An exclusion that stays keeps every edit of a source from the cache. One that
 * is missing makes each build's own output an edit.
 *
 * 1. Inherit `src` as the output directory and replace it by `generated`.
 * 2. Add forty emitted files to each directory, and assert no further file read.
 * 3. Add, edit and remove a source below `src`, and assert each change.
 *
 * @evidence contracts/testing.md#behavioral-verification The policy reader, its overlay and the snapshot run over a real project, and every file read is counted.
 * @evidence contracts/testing.md#independent-expectations A later `outDir` replaces an inherited one in TypeScript. Node hashes the authored texts apart from the product.
 * @evidence contracts/testing.md#distinguishing-cases The old directory against the new one, a script against a source in the same directory, and three changes of one source.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. It starts no compiler, and the cache is reset at the end.
 */
export function test_a_replaced_output_directory_holds_sources_again(): void {
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "base.json": '{"compilerOptions":{"outDir":"src"}}',
      "tsconfig.json": '{"extends":"./base.json"}',
      "src/main.ts": "export const main = 1;\n",
    }),
  );
  const source = path.join(root, "src");
  const main = path.join(source, "main.ts");
  const digest = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const inherited = readProjectMembershipPolicy(
    path.join(root, "tsconfig.json"),
  );
  const policy = mergeMembershipPolicyOverlay(
    inherited,
    { outDir: "${configDir}\\generated" },
    root,
  );
  assert.ok(inherited.excludedDirectories.includes(source));
  assert.ok(!policy.excludedDirectories.includes(source));
  assert.ok(policy.excludedDirectories.includes(path.join(root, "generated")));

  const reads: string[] = [];
  const cache = createTtscTransformCache({
    readFile: (input) => {
      reads.push(input);
      return fs.readFileSync(input);
    },
  });
  const collect = () => {
    reads.length = 0;
    const filesystem = transformFilesystem(cache);
    const snapshot = collectProjectInputSnapshot(
      root,
      createHostPathIdentityContext(filesystem),
      filesystem,
      undefined,
      { policy, declaredKeys: new Set(["src/main.ts", "src/late.ts"]) },
    );
    assert.equal(snapshot.complete, true);
    return snapshot.hashes;
  };
  try {
    const initial = collect();
    assert.deepEqual(reads, [main]);
    const emitted: Record<string, string> = {
      "generated/emitted.ts": "export const generated = 1;\n",
    };
    for (let index = 0; index < 40; index += 1) {
      emitted[`generated/chunk-${index}.js`] = "// output\n";
      emitted[`src/asset-${index}.js`] = "// ignored\n";
    }
    TestProject.writeFiles(root, emitted);
    assert.deepEqual(collect(), initial, "emitted files are no inputs");
    assert.deepEqual(reads, [main], "and none of them is read");

    const late = path.join(source, "late.ts");
    fs.writeFileSync(late, "export const late = 1;\n");
    assert.deepEqual(collect(), {
      ...initial,
      "src/late.ts": digest("export const late = 1;\n"),
    });
    fs.writeFileSync(late, "export const late = 2;\n");
    assert.equal(collect()["src/late.ts"], digest("export const late = 2;\n"));
    fs.unlinkSync(late);
    assert.deepEqual(collect(), initial, "the removal is seen too");
  } finally {
    resetTtscTransformCache(cache);
  }
}
