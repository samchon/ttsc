import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Bind a plugin record to its request before any stored path is observed.
 *
 * The filename carries the request key even when the cache root is reached
 * through an alias. The checksum detects damage and intact records moved
 * between keys. It cannot authenticate a writer with access to the cache.
 *
 * @evidence contracts/common.md#principled-implementation The requested filename and the complete serialized answer enter one checksum.
 * @evidence contracts/common.md#clear-and-simple-design The codec owns framing. Each cache owns its key, schema, freshness checks and atomic publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The checksum never replaces input validation.
 * @evidence contracts/common.md#meaningful-documentation States the identity boundary and the limit of damage detection.
 * @evidence contracts/portability.md#os-neutral-implementation Native basename extraction preserves the key across cache root aliases.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Members describe encoding and reading costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caches decide when a record can be reused.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This namespace keeps no state.
 */
export namespace PluginCacheRecord {
  /**
   * Encode a nonempty JSON object for its final filename. The first comma
   * separates the checksum field from the exact text it covers.
   *
   * @param file Final record path, including the request key.
   * @param value Record with at least one persistent field.
   * @evidence contracts/common.md#principled-implementation The key is separated from the body by a NUL, which no filename can contain.
   * @evidence contracts/common.md#clear-and-simple-design The checksum replaces the opening brace so records remain ordinary JSON objects.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every serialized field contributes to the checksum.
   * @evidence contracts/common.md#meaningful-documentation Describes the framing and the writer's obligations.
   * @evidence contracts/portability.md#os-neutral-implementation Uses the native basename of the publication path.
   * @evidence contracts/performance.md#efficient-algorithms Serializes once and hashes the key and record text once.
   * @evidence contracts/performance.md#reuse-equivalent-work The exact text hashed is also published.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned text survives the call.
   */
  export function encode(file: string, value: object): string {
    const body = JSON.stringify(value).slice(1);
    return header(file, body) + body;
  }

  /**
   * Read a record for the caller's schema checks. A missing, damaged or
   * displaced record is a miss.
   *
   * @param file Record path selected by the request.
   * @evidence contracts/common.md#principled-implementation Verify the requested key and exact body before parsing any observations.
   * @evidence contracts/common.md#clear-and-simple-design Return the original object without the storage header.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Read errors and incompatible records return undefined.
   * @evidence contracts/common.md#meaningful-documentation States which validations still belong to the caller.
   * @evidence contracts/portability.md#os-neutral-implementation Uses a native file read and the same filename rule as publication.
   * @evidence contracts/performance.md#efficient-algorithms One read and one hash, followed by one parse on a match.
   * @evidence contracts/performance.md#reuse-equivalent-work Verification uses the serialized text directly without reserializing the record.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous read closes its file and only the decoded object escapes.
   */
  export function read(file: string): unknown {
    try {
      const text = fs.readFileSync(file, "utf8");
      const start = text.indexOf(",") + 1;
      const body = text.slice(start);
      if (start === 0 || text.slice(0, start) !== header(file, body))
        return undefined;
      return JSON.parse("{" + body);
    } catch {
      return undefined;
    }
  }

  function header(file: string, body: string): string {
    const checksum = crypto
      .createHash("sha256")
      .update(path.basename(file))
      .update("\0")
      .update(body)
      .digest("hex");
    return `{"checksum":"${checksum}",`;
  }
}
