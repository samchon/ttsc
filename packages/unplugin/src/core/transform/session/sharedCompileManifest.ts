import crypto from "node:crypto";
import type fs from "node:fs";
import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { WireSchema } from "../utils/WireSchema";
import { SharedCompilePayloads } from "./SharedCompilePayloads";
import type { TtscSharedCompilePublication } from "./TtscSharedCompilePublication";

/**
 * Store format: a manifest names each module and map by its content key, and
 * keeps a digest for each environment variable. Format 2 kept the values, so a
 * prune removes such a manifest like a damaged one (samchon/ttsc#3916).
 */
export const SHARED_COMPILE_FORMAT = 3;

/**
 * What a publishing process already knows of a store, so a prune asks only
 * about what changed since the last one.
 *
 * @evidence contracts/common.md#principled-implementation Tracks manifest witness/key metadata and immutable content-key byte sizes per store.
 * @evidence contracts/common.md#clear-and-simple-design Two-map memo structure separating manifest inspection from payload byte accounting.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Member comments explain witness validity and content-key size immutability.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory interface with no platform dependencies.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface; `claimSharedCompile` bounds memo retention per store.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; `claimSharedCompile` bounds store memos via `BoundedMap`.
 */
export interface SharedCompileStoreMemo {
  /** Named payloads per manifest path, valid for the file `witness` names. */
  manifests: Map<
    string,
    { witness: string; fingerprint: string; keys: string[] | undefined }
  >;

  /** Byte size per content key, which its content fixes. */
  sizes: Map<string, number>;
}

/**
 * Build a witness string distinguishing a replaced manifest from a touched one.
 *
 * Plain stats round 64-bit file ids, so bigint stats preserve exact device,
 * inode, birth time, and size identity.
 *
 * @evidence contracts/common.md#principled-implementation Encodes bigint device, inode, birth time, and byte size so replacements never collide with mtime-only touches.
 * @evidence contracts/common.md#clear-and-simple-design Single template string formatter shared by eviction and memoized key inspection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never uses lossy IEEE-754 numbers for 64-bit file identifiers.
 * @evidence contracts/common.md#meaningful-documentation Explains why bigint stats are required.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Formats Node `BigIntStats` fields across all OSes.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant-time string formatting.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure witness derivation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a short string and retains nothing.
 */
export function manifestWitness(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.size}`;
}

/**
 * Read or reuse a manifest's fingerprint and content keys, returning `keys:
 * undefined` for malformed manifests.
 *
 * @evidence contracts/common.md#principled-implementation Reuses memoized manifest keys only when `manifestWitness(stat)` matches, otherwise rereads, parses, and hashes the manifest bytes.
 * @evidence contracts/common.md#clear-and-simple-design Single memoized reader shared across pruning passes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed JSON or schema-invalid manifests yield `keys: undefined` so pruning removes them instead of trusting corrupt entries.
 * @evidence contracts/common.md#meaningful-documentation States witness-validated reuse and malformed-file behavior.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates file reads through `SharedCompilePayloads.IO`.
 * @evidence contracts/performance.md#efficient-algorithms Constant-time hit on unchanged witness; O(bytes) read, parse, and SHA-256 on miss.
 * @evidence contracts/performance.md#reuse-equivalent-work Reuses parsed distinct payload keys and SHA-256 fingerprint across prunes while the manifest witness holds.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Stores entries in caller-owned bounded `SharedCompileStoreMemo`.
 */
export async function readManifestKeys(
  file: string,
  stat: fs.BigIntStats,
  memo: SharedCompileStoreMemo,
  io: SharedCompilePayloads.IO,
): Promise<{
  witness: string;
  fingerprint: string;
  keys: string[] | undefined;
}> {
  const witness = manifestWitness(stat);
  const known = memo.manifests.get(file);
  if (known?.witness === witness) return known;
  const text = await io.readFile(file, "utf8");
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    // A malformed manifest names nothing, and the prune removes it.
  }
  const keys = extractPayloadKeys(manifest, true);
  const fingerprint = crypto.createHash("sha256").update(text).digest("hex");
  const record = { witness, keys, fingerprint };
  memo.manifests.set(file, record);
  return record;
}

/**
 * Extract content keys from a parsed manifest, or `undefined` when invalid.
 *
 * Only pruning requests deduplicated keys (`distinct = true`); adoption checks
 * membership against the store's payload set directly.
 *
 * @evidence contracts/common.md#principled-implementation Validates plain-record shape, exact `SHARED_COMPILE_FORMAT`, and every `typescript`/`sourceMaps` content key via `SharedCompilePayloads.isKey`.
 * @evidence contracts/common.md#clear-and-simple-design One shared validator used by both adoption reads and pruning scans.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Any invalid section or non-SHA-256 key rejects the entire manifest fail-closed.
 * @evidence contracts/common.md#meaningful-documentation States `distinct` usage between pruning and adoption.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory JSON schema inspection.
 * @evidence contracts/performance.md#efficient-algorithms Single linear scan over `typescript` and `sourceMaps` entries with optional Set deduplication.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure extraction over a parsed manifest.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a fresh key array and retains nothing.
 */
export function extractPayloadKeys(
  manifest: unknown,
  distinct = false,
): string[] | undefined {
  if (
    !WireSchema.isPlainRecord(manifest) ||
    manifest.format !== SHARED_COMPILE_FORMAT ||
    !WireSchema.isPlainRecord(manifest.result)
  )
    return undefined;
  const keys: string[] = [];
  const seen = distinct ? new Set<string>() : undefined;
  for (const field of ["typescript", "sourceMaps"] as const) {
    const section = manifest.result[field];
    if (section === undefined) continue;
    if (!WireSchema.isPlainRecord(section)) return undefined;
    for (const key of Object.values(section)) {
      if (!SharedCompilePayloads.isKey(key)) return undefined;
      if (seen?.has(key)) continue;
      seen?.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Write content-addressed payloads for `value` and build the manifest
 * referencing them, returning the post-rename confirmation callback.
 *
 * @evidence contracts/common.md#principled-implementation Stores texts and source maps once by content key and replaces plaintext environment values with SHA-256 digests before manifest serialization.
 * @evidence contracts/common.md#clear-and-simple-design Isolates manifest assembly from lock acquisition and store pruning.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never stores plaintext environment values or skips payload confirmation.
 * @evidence contracts/common.md#meaningful-documentation States payload deduplication and environment digest encoding.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates all storage I/O through `SharedCompilePayloads.write` and `io`.
 * @evidence contracts/performance.md#efficient-algorithms Writes only payloads absent from the store via `SharedCompilePayloads.write`.
 * @evidence contracts/performance.md#reuse-equivalent-work Content-addressed storage reuses unchanged module texts and source maps across states.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Transfers the manifest object and confirmation callback to the publisher and retains nothing.
 */
export async function writeSharedCompilePayloads(
  store: string,
  value: TtscSharedCompilePublication,
  io: SharedCompilePayloads.IO,
): Promise<{
  manifest: Record<string, unknown>;
  confirm: () => Promise<void>;
}> {
  const result = value.result;
  const { confirm, ...sections } = await SharedCompilePayloads.write(
    store,
    result,
    io,
  );
  const reads = result.environmentInputs;
  return {
    manifest: {
      format: SHARED_COMPILE_FORMAT,
      ...value,
      result: {
        ...result,
        ...(reads === undefined
          ? {}
          : { environmentInputs: EnvironmentInputDigests.of(reads) }),
        ...sections,
      },
    },
    confirm,
  };
}

/**
 * Decode a stored source map payload, throwing when its shape cannot support
 * provenance.
 *
 * @evidence contracts/common.md#principled-implementation Parses JSON and validates exact source-map shape via `WireSchema.isSourceMap`.
 * @evidence contracts/common.md#clear-and-simple-design Single decoder callback for lazy `sourceMaps` payload getters.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Throws on invalid shape so the lazy reader refuses and retires the corrupted payload.
 * @evidence contracts/common.md#meaningful-documentation States validation and throw contract.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JSON parse and schema check.
 * @evidence contracts/performance.md#efficient-algorithms Linear parse and validation over the source map text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Decodes lazily on first source-map access.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns the decoded object and retains nothing.
 */
export function decodeSharedSourceMap(text: string): unknown {
  const map: unknown = JSON.parse(text);
  if (!WireSchema.isSourceMap(map)) throw new Error("not a source map");
  return map;
}
