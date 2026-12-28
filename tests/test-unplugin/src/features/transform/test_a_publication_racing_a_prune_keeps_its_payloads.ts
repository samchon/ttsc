import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";
import { interceptFilesystem } from "../../internal/shared-compile/interceptFilesystem";

/**
 * Verifies a payload that a publication names while another process prunes is
 * in the store afterwards, whichever of the two came first.
 *
 * A prune lists the manifests before it moves the payloads that none names. A
 * manifest that arrives in between would point to files that are gone, and each
 * adopter would compile again.
 *
 * 1. Store two payloads that no manifest names.
 * 2. Publish, and remove the payload of that publication as its manifest is put in
 *    place.
 * 3. Name one of the two in another manifest as the prune moves it aside.
 *
 * @evidence contracts/testing.md#behavioral-verification One real publication with its own prune runs over real files. The other process acts between two of its operations.
 * @evidence contracts/testing.md#independent-expectations A payload that some manifest names must exist under the SHA-256 of its text. One that none names is due for removal.
 * @evidence contracts/testing.md#distinguishing-cases A payload that was removed before its confirmation, one that was named after the first listing, and one that nobody named.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The order of the race is set by the supplied operations, so no second process runs.
 */
export async function test_a_publication_racing_a_prune_keeps_its_payloads(): Promise<void> {
  const store = createSharedCompileStore();
  const id = (digit: string): string => digit.repeat(32);
  const sha256 = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  // The first claim of a process prunes, too. It must not meet the race.
  await store.publish(id("6"), id("1"));

  const text = 'export const kind = "named meanwhile";\n';
  const own = 'export const kind = "removed meanwhile";\n';
  const named = sha256(text);
  const orphan = "2".repeat(64);
  fs.writeFileSync(store.payload(named), text);
  fs.writeFileSync(store.payload(orphan), "orphan");
  const manifest = store.manifest(id("8"), id("1"));
  const events: string[] = [];
  const io = interceptFilesystem(async (method, args, call) => {
    const answer = await call();
    if (method === "rename" && args[1] === manifest) {
      events.push("removed");
      fs.rmSync(store.payload(sha256(own)));
    }
    if (method === "rename" && path.basename(String(args[0])) === named) {
      events.push("named");
      const other = JSON.parse(fs.readFileSync(manifest, "utf8"));
      other.result.typescript = { "o.ts": named };
      fs.writeFileSync(store.manifest(id("7"), id("1")), JSON.stringify(other));
    }
    return answer;
  });
  await store.publish(id("8"), id("1"), store.publication({ "y.ts": own }), {
    io,
    limits: { bytes: 4096, publications: 2 },
  });
  assert.deepEqual(events, ["removed", "named"], "both races took place");
  assert.deepEqual(
    store.payloads(),
    [named, sha256(own)].sort(),
    "the named one is back, the removed one is written again",
  );
}
