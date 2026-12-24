import typia from "typia";

import type { ITtscGraphDump } from "../structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";

/**
 * What the wire decoders ask about a parsed value before they trust it.
 *
 * Typia generates each answer from the declared wire type when the package is
 * built, so a field the interface gains is checked without a line here. A field
 * the interface does not declare passes: a newer producer may prove more.
 *
 * @internal
 */
export namespace GraphWireGuard {
  /**
   * The schema version a dump declares, or `undefined` if it declares none.
   *
   * @internal
   */
  export function schemaVersion(value: unknown): number | undefined {
    return typia.is<{ provenance: { schemaVersion: number } }>(value)
      ? value.provenance.schemaVersion
      : undefined;
  }

  /**
   * The value as a dump. Throws an error naming the first wrong field.
   *
   * @internal
   */
  export function dump(value: unknown): ITtscGraphDump {
    return typia.assert<ITtscGraphDump>(value);
  }

  /**
   * The version a serve frame declares, or `undefined` if it declares none.
   *
   * @internal
   */
  export function protocolVersion(value: unknown): number | undefined {
    return typia.is<{ protocolVersion: number }>(value)
      ? value.protocolVersion
      : undefined;
  }

  /**
   * The value as a serve frame. Throws an error naming the first wrong field.
   *
   * @internal
   */
  export function snapshot(value: unknown): ITtscGraphSnapshot {
    return typia.assert<ITtscGraphSnapshot>(value);
  }
}
