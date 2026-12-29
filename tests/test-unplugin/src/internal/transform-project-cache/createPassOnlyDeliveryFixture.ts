import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { createCachedDeliveryUnitFixture } from "./createCachedDeliveryUnitFixture";

/**
 * A kept generation of two modules whose inputs could not be observed, so that
 * only the first deliveries of its own pass may take it.
 */
export function createPassOnlyDeliveryFixture() {
  const fixture = createCachedDeliveryUnitFixture();
  const { good } = fixture;
  const sibling = path.join(good.projectRoot, "src", "other.ts");
  fs.writeFileSync(sibling, fixture.source);
  /**
   * A generation of its own for each question. The derived indexes belong to
   * the result, and the served modules to the generation.
   */
  const generation = () => ({
    ...good,
    authority: GenerationAuthority.FRESH_PASS,
    inputHashes: {
      ...good.inputHashes,
      "src/other.ts": good.inputHashes["src/main.ts"]!,
    },
    result: {
      ...good.result,
      typescript: { ...good.result.typescript, "src/other.ts": fixture.code },
    },
    servedFiles: new Set<string>(),
  });
  return { ...fixture, generation, sibling };
}
