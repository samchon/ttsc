import assert from "node:assert/strict";
import path from "node:path";

import { readEffectiveTsconfigPaths } from "../../../../../packages/unplugin/src/core/tsconfig/readEffectiveTsconfigPaths";
import { readEffectiveTsconfigTemplateCompilerOptions } from "../../../../../packages/unplugin/src/core/tsconfig/readEffectiveTsconfigTemplateCompilerOptions";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a config that sets `paths` to null inherits no alias.
 *
 * TypeScript-Go resets an option whose own value is null while it merges a
 * config with its bases. The adapter restates the effective aliases in a
 * generated config, so an alias it kept would resolve an import that the
 * project's own compile rejects.
 *
 * 1. Declare one ordinary alias and one with `${configDir}` in a base config.
 * 2. Read both views of a config that inherits them, of one that clears them, and
 *    of one that extends the cleared config.
 *
 * @evidence contracts/testing.md#behavioral-verification The two readers that assemble the generated config run over real config files.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's `mergeCompilerOptions` sets a member to its zero value where the config states null. The aliases are authored literals.
 * @evidence contracts/testing.md#distinguishing-cases An inheriting config keeps both aliases, one with null keeps none, and a null in the middle of the chain hides the base from the config above it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary chain of configs; no compiler starts.
 */
export function test_inherited_paths_are_cleared_by_null(): void {
  const root = TestProject.createProject({
    "above.json": '{"extends":"./cleared.json"}',
    "base.json": JSON.stringify({
      compilerOptions: {
        paths: { "@a/*": ["./src/*"], "@t/*": ["${configDir}/types/*"] },
      },
    }),
    "cleared.json":
      '{"extends":"./base.json","compilerOptions":{"paths":null}}',
    "inherits.json": '{"extends":"./base.json"}',
  });
  const aliases = (name: string) => ({
    effective: Object.keys(readEffectiveTsconfigPaths(path.join(root, name))),
    template: Object.keys(
      readEffectiveTsconfigTemplateCompilerOptions(path.join(root, name))
        .paths ?? {},
    ),
  });
  const both = ["@a/*", "@t/*"];
  assert.deepEqual(aliases("inherits.json"), {
    effective: both,
    template: both,
  });
  for (const name of ["cleared.json", "above.json"])
    assert.deepEqual(
      aliases(name),
      { effective: [], template: [] },
      `${name} inherits no alias from below a null`,
    );
}
