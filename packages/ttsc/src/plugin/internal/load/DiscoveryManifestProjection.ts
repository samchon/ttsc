import crypto from "node:crypto";
import fs from "node:fs";

import { manifestMemberProjection } from "../../../compiler/internal/input/packageManifestProjection";

/**
 * The members of the project `package.json` that plugin discovery reads, and
 * the projection that stands for that manifest when discovery is its only
 * reader in a load.
 *
 * Discovery reads the project manifest in two ways. Its own reader parses it
 * (`PluginPackageResolution.readPackageManifest`, which drops a byte-order
 * mark) and requires a JSON object, then takes the names of `dependencies` and
 * `devDependencies` in order. Node resolution anchored at the project
 * (`createRequire` in `resolveDependencyPackageJson` and
 * `resolvePluginRequest`) reads the same manifest as the package scope of every
 * request: `name` and `exports` for a self-reference, `imports` for a `#`
 * specifier, `main` for the project directory itself and `type` for a module
 * loaded in that scope. A self-referenced plugin export reads `exports` again
 * through discovery's reader. No other member reaches discovery, so editing
 * `scripts`, `description` or any other member changes nothing it decides, yet
 * a load proven by the manifest's whole text was redone for it.
 *
 * The projection holds only for discovery: a load records it for the project
 * manifest when no descriptor, configured `configFile` or native stage also
 * named that path and every descriptor declared what it read, since any of
 * those may read members outside this set.
 *
 * @evidence contracts/common.md#principled-implementation The member set is every member the discovery reader and Node's package-scope resolution read from the project manifest, and the shared projection keeps each occurrence verbatim.
 * @evidence contracts/common.md#clear-and-simple-design The shared manifest projection parses; this owner supplies the discovery member set and the read that pairs a projection with the hash it stands beside.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A projection is taken only from bytes whose hash is the recorded one, and any text the shared parser cannot project keeps its whole-text proof.
 * @evidence contracts/common.md#meaningful-documentation The prose names each reader and the members it reads.
 * @evidence contracts/portability.md#os-neutral-implementation Native reads of one path; the projection depends only on its bytes.
 * @evidence contracts/performance.md#efficient-algorithms One read and one hash of a manifest when recording, one read and one projection when a changed hash is checked.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the manifest as it is now; callers decide when.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only digests escape; bytes are call-local and no handle is kept.
 */
export namespace DiscoveryManifestProjection {
  /** The project manifest members plugin discovery reads, lower-cased. */
  export const MEMBERS: ReadonlySet<string> = new Set([
    "dependencies",
    "devdependencies",
    "exports",
    "imports",
    "main",
    "name",
    "type",
  ]);

  /** The discovery projection of manifest bytes, or `undefined`. */
  export function of(bytes: Buffer): string | undefined {
    return manifestMemberProjection(
      bytes,
      "plugin-discovery-manifest-v1",
      MEMBERS,
    );
  }

  /**
   * The projection of `file` as it is now, when its bytes still hash to `hash`,
   * the raw-content SHA-256 a load recorded for it.
   */
  export function observe(file: string, hash: string): string | undefined {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return undefined;
    }
    return crypto.createHash("sha256").update(bytes).digest("hex") === hash
      ? of(bytes)
      : undefined;
  }

  /** Whether `file` as it is now has the recorded discovery projection. */
  export function holds(file: string, projection: string): boolean {
    try {
      return of(fs.readFileSync(file)) === projection;
    } catch {
      return false;
    }
  }
}
