import assert from "node:assert/strict";
import path from "node:path";

import { selectNotifiableAbsentInputs } from "../../../../../packages/unplugin/src/core/transform/envelope/selectNotifiableAbsentInputs";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a resolution candidate that many modules share is looked up once.
 *
 * Every module that imports a package lists the same candidates, so their
 * occurrences grow with the modules times the packages.
 *
 * 1. Give one module an absent and an existing candidate without an observation,
 *    and count the existence checks.
 * 2. Repeat both in a thousand modules, in two spellings, and require the same
 *    checks and the same selection.
 *
 * @evidence contracts/testing.md#behavioral-verification The real selection runs over a supported filesystem view that counts existence checks by path.
 * @evidence contracts/testing.md#independent-expectations One question about one path needs one check, whoever asks it. The absent path is an authored name.
 * @evidence contracts/testing.md#distinguishing-cases An admitted and a refused candidate are counted apart, since a memory of the admitted ones alone would check an existing file again each time. A second spelling of the same path is no new question.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal graph data and the ordinary fixture; no compiler or watcher starts.
 */
export function test_absent_candidates_are_classified_once_per_lexical_path(): void {
  const fixture = createCachedDeliveryUnitFixture();
  const projectRoot = fixture.good.projectRoot;
  const absent = path.join(projectRoot, "src", "absent.ts");
  const observe = (modules: number) => {
    const checks = new Map([
      [absent, 0],
      [fixture.file, 0],
    ]);
    const candidates = [
      "src/absent.ts",
      "./src/absent.ts",
      "src/main.ts",
      "./src/main.ts",
    ];
    const { candidates: selected } = selectNotifiableAbsentInputs({
      filesystem: {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        exists(file) {
          const count = checks.get(file);
          if (count !== undefined) checks.set(file, count + 1);
          return DEFAULT_FILESYSTEM_OPERATIONS.exists(file);
        },
      },
      projectRoot,
      result: {
        ...fixture.good.result,
        graph: {
          candidates: Object.fromEntries(
            Array.from({ length: modules }, (_, index) => [
              `src/module${index}.ts`,
              candidates,
            ]),
          ),
          configs: [],
          edges: {},
          globals: [],
          resolutionInputs: candidates,
        },
      },
    });
    return { checks: [...checks.values()], selected };
  };
  try {
    for (const modules of [1, 1_000])
      assert.deepEqual(
        observe(modules),
        { checks: [1, 1], selected: [absent] },
        `${modules} modules ask about each candidate once`,
      );
  } finally {
    fixture.dispose();
  }
}
