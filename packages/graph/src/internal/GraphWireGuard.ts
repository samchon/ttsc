import typia from "typia";

import type { ITtscGraphDump } from "../structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";
import type { IGraphWireGuard } from "./IGraphWireGuard";

/**
 * The guards typia generates from the declared wire types.
 *
 * Only the built package holds them: in untransformed source every member
 * throws.
 *
 * @internal
 */
export namespace GraphWireGuard {
  export const GENERATED: IGraphWireGuard = {
    schemaVersion: (value) =>
      typia.is<{ provenance: { schemaVersion: number } }>(value)
        ? value.provenance.schemaVersion
        : undefined,
    dump: (value) => typia.assert<ITtscGraphDump>(value),
    protocolVersion: (value) =>
      typia.is<{ protocolVersion: number }>(value)
        ? value.protocolVersion
        : undefined,
    snapshot: (value) => typia.assert<ITtscGraphSnapshot>(value),
  };
}
