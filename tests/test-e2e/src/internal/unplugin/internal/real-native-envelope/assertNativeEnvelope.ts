import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { assertProductionEnvelope } from "./assertProductionEnvelope";
import { createRealNativeEnvelopeFixture } from "./createRealNativeEnvelopeFixture";
import { loadApi } from "./loadApi";
import { programRuns } from "./programRuns";

/** Deliver sibling source through one real producer, then invalidate it. */
export async function assertNativeEnvelope(
  temporaryParent?: string,
): Promise<void> {
  const fixture = createRealNativeEnvelopeFixture({
    resolutionCorpus: true,
    temporaryParent,
  });
  const api = await loadApi();
  const cache = api.createTtscTransformCache();
  const options = api.resolveOptions({
    compilerOptions: { strict: true },
    project: path.join(fixture.root, "tsconfig.json"),
    // The 7.1 host must accept this explicit assignment. The 7.0 host rejects it.
    ...(temporaryParent === undefined ? {} : { runExternalCode: false }),
  });
  const [first, sibling] = fixture.modules;
  assert.ok(first && sibling);
  const deliver = (file: string) =>
    api.transformTtsc(
      file,
      fs.readFileSync(file, "utf8"),
      options,
      undefined,
      cache,
    );
  try {
    const original = await Promise.allSettled([
      deliver(first),
      deliver(sibling),
    ]);
    const failures = new TestFailureLedger();
    for (const delivery of original)
      if (delivery.status === "rejected") failures.add(delivery.reason);
    failures.throwIfFailed("native unplugin sibling deliveries failed");
    for (const [index, delivery] of original.entries()) {
      assert.equal(delivery.status, "fulfilled");
      assert.match(delivery.value?.code ?? "", new RegExp(`label: "${index}"`));
    }
    assert.equal(programRuns(fixture.runLog), 1);
    await assertProductionEnvelope(cache, fixture);

    fs.writeFileSync(
      sibling,
      'import type { Shared } from "typed-dep";\nexport const value1: Shared = { label: "edited" };\n',
    );
    assert.match((await deliver(sibling))?.code ?? "", /label: "edited"/);
    assert.match((await deliver(first))?.code ?? "", /label: "0"/);
    assert.equal(programRuns(fixture.runLog), 2);
  } finally {
    api.resetTtscTransformCache(cache);
    await Promise.resolve();
  }
}
