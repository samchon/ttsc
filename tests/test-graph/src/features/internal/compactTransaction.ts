import { createHash } from "node:crypto";

import type { ITtscGraphSnapshot } from "../../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import type { CompleteTransaction } from "./sessionTransactions";

/**
 * The answer a `compact` request gets instead of this complete transaction.
 *
 * It has no manifest, no universe either when the receiver holds it, and the
 * name `ITransaction.generation` documents for that form. The name is derived
 * here from that text alone, over big integers, so it shares no step with the
 * store that has to agree with it.
 */
export function compactTransaction(
  tx: CompleteTransaction,
  universeHeld = false,
): ITtscGraphSnapshot.ITransaction {
  const shards = tx.manifest.reduce(
    (set, { key, digest }) => set ^ BigInt(`0x${sha256(`${key}\0${digest}`)}`),
    0n,
  );
  return {
    ...tx,
    universe: universeHeld ? undefined : tx.universe,
    manifest: undefined,
    generation: sha256(
      JSON.stringify({
        tsconfig: tx.tsconfig,
        producer: tx.producer,
        capabilities: tx.capabilities,
        universe: sha256(JSON.stringify(tx.universe)),
        shards: shards.toString(16).padStart(64, "0"),
      }),
    ),
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
