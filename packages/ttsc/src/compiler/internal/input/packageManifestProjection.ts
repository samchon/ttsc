import crypto from "node:crypto";

import type { CompilerTarget } from "../../../plugin/internal/source/CompilerTarget";

/**
 * Hash the members of a `package.json` that one compiler line reads, or return
 * `undefined` when only the whole text can stand for what it reads.
 *
 * The compiler decodes a manifest's top-level members and ignores every other
 * one (`Parse` in `internal/packagejson` of the TypeScript-Go each compiler
 * target pins). Both lines read `name`, `version`, `type`, `tsconfig`, `main`,
 * `types`, `typings`, `typesVersions`, `imports`, `exports` and the four
 * dependency maps; 7.1 also reads `typescript`, whose `contentMapper` it runs.
 * The projection keeps the members of the line that produced the result and no
 * other, so an edit of a member that line never reads, such as `typescript`
 * under 7.0, leaves it unchanged. Editing `scripts`, `description` or any other
 * member likewise changes nothing a compile reads as package metadata, yet a
 * result proven by the manifest's whole text was compiled again for it. A
 * cached result that read a `package.json` as package metadata may stand for
 * its projection instead: equal projections mean the compiler reads the same
 * manifest. A `package.json` the Program imports as a JSON module is checked
 * and emitted whole, so only its whole text stands for it, and the caller takes
 * no projection of it. A compiler whose decoder is not one a target pins, such
 * as a declared compiler source or an installed line newer than every target,
 * has no member set here, so its caller takes no projection either.
 *
 * The projection names its line before the hash (`7.0:<hex>`), so a replay
 * reads the manifest under the same line's members
 * ({@link packageManifestProjectionHolds}) without being told the line again,
 * and a projection of one line never equals one of another.
 *
 * The projection is syntactic, so no rule of the compiler's decoder is
 * reproduced: it is the raw text of every top-level member whose name is one of
 * those fields in any letter case, in source order, duplicates included. Any
 * edit inside such a member, a reordering of them or a new duplicate changes
 * it; only members the compiler never reads can change without changing it.
 *
 * Text the compiler might decode differently from `JSON.parse` has no
 * projection, so its whole text keeps standing for it: a manifest that is not a
 * JSON object, is not valid UTF-8 or is UTF-16, escapes a surrogate, or nests
 * deeper than the compiler's decoder admits. A change between such a manifest
 * and a projectable one changes the whole text, which the proof compares
 * first.
 *
 * @param bytes The manifest's bytes as read.
 * @param line The compiler line whose pinned decoder read the manifest.
 * @returns `<line>:<hex SHA-256>` under a versioned domain, or `undefined`.
 * @evidence contracts/common.md#principled-implementation The fields are the top-level members the manifest decoder of the producing line's pinned compiler reads, and every occurrence of each is kept verbatim, so equal projections mean equal compiler fields under any duplicate-name, case or escape rule; it stands only for a manifest read as package metadata, never for one the Program lists as a JSON module.
 * @evidence contracts/common.md#clear-and-simple-design One pure function maps bytes and a line to one self-describing projection; recording and replay call the same function.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No member is dropped for a recognized value, no line borrows another line's members, and any text whose decoding could differ from the compiler's falls back to the whole-text hash rather than being projected.
 * @evidence contracts/common.md#meaningful-documentation The prose names each line's fields, their source, the encoding, the syntactic rule and each fallback.
 * @evidence contracts/portability.md#os-neutral-implementation The projection depends only on the bytes and the line, never on the platform or the path.
 * @evidence contracts/performance.md#efficient-algorithms One validation parse and one linear scan of the text, then one hash of the selected members.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure hash of the bytes it is given; callers decide when to read them.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the projection escapes; the decoded text and member list are call-local.
 */
export function packageManifestProjection(
  bytes: Buffer,
  line: CompilerTarget.Line,
): string | undefined {
  const hash = manifestMemberProjection(
    bytes,
    `package-manifest-${line}-v1`,
    FIELDS[line],
  );
  return hash === undefined ? undefined : `${line}:${hash}`;
}

/**
 * Whether a manifest's bytes still project to a recorded
 * {@link packageManifestProjection}, under the line the projection names.
 *
 * @param bytes The manifest's current bytes.
 * @param projection A projection recorded with a result.
 * @returns False for a projection naming no supported line.
 * @evidence contracts/common.md#principled-implementation The line comes from the recorded projection, so the replay reads exactly the members the producing compiler's decoder read.
 * @evidence contracts/common.md#clear-and-simple-design Every replay of a compiler projection goes through this one comparison.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A projection of an unknown shape or line holds for nothing, so only the whole text can stand for it.
 * @evidence contracts/common.md#meaningful-documentation The prose names where the line comes from and the unknown-line answer.
 * @evidence contracts/portability.md#os-neutral-implementation The comparison depends only on the bytes and the recorded text.
 * @evidence contracts/performance.md#efficient-algorithms One projection of the bytes and one string comparison.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure comparison; callers decide when to read the bytes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the call.
 */
export function packageManifestProjectionHolds(
  bytes: Buffer,
  projection: string,
): boolean {
  const line = projection.slice(0, projection.indexOf(":"));
  return (
    Object.hasOwn(FIELDS, line) &&
    packageManifestProjection(bytes, line as CompilerTarget.Line) === projection
  );
}

/**
 * Hash the top-level members of a `package.json` that one reader reads, or
 * return `undefined` when only the whole text can stand for what it reads.
 *
 * The rule of {@link packageManifestProjection} with the reader's own member
 * names: the raw text of every top-level member whose name, in any letter case,
 * is in `members`, in source order with duplicates, hashed under `domain`, and
 * no projection for text that is not a JSON object, not valid UTF-8, UTF-16,
 * escapes a surrogate or nests too deep. A reader whose decoder is stricter
 * than `JSON.parse` in no other way, and which ignores every other member, may
 * stand for its manifest by this projection.
 *
 * @param bytes The manifest's bytes as read.
 * @param domain The reader's versioned name, which keeps projections of
 *   different member sets apart.
 * @param members The member names the reader reads, lower-cased.
 * @returns A hex SHA-256 under `domain`, or `undefined`.
 * @evidence contracts/common.md#principled-implementation Every occurrence of each named member is kept verbatim, so equal projections under one domain mean equal values of those members under any duplicate-name, case or escape rule.
 * @evidence contracts/common.md#clear-and-simple-design One parser serves every reader; a reader supplies only its domain and member names.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Text whose decoding could differ from `JSON.parse` falls back to the whole text rather than being projected.
 * @evidence contracts/common.md#meaningful-documentation The prose names the shared rule, its parameters and its fallbacks.
 * @evidence contracts/portability.md#os-neutral-implementation The projection depends only on the bytes, never on the platform or the path.
 * @evidence contracts/performance.md#efficient-algorithms One validation parse and one linear scan of the text, then one hash of the selected members.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure hash of the bytes it is given; callers decide when to read them.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the digest escapes; the decoded text and member list are call-local.
 */
export function manifestMemberProjection(
  bytes: Buffer,
  domain: string,
  members: ReadonlySet<string>,
): string | undefined {
  const text = manifestText(bytes);
  // A surrogate escape decodes differently under the compiler's strict
  // decoder, which refuses an unpaired one.
  if (text === undefined || /\\u[dD][89a-fA-F]/.test(text)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return undefined;
  } catch {
    return undefined;
  }
  const found = topLevelMembers(text);
  if (found === undefined) return undefined;
  return crypto
    .createHash("sha256")
    .update(`${domain}\0`)
    .update(
      JSON.stringify(found.filter(([name]) => members.has(name.toLowerCase()))),
    )
    .digest("hex");
}

/** The manifest members the 7.0 compiler's decoder reads, lower-cased. */
const FIELDS_7_0 = [
  "name",
  "version",
  "type",
  "tsconfig",
  "main",
  "types",
  "typings",
  "typesversions",
  "imports",
  "exports",
  "dependencies",
  "devdependencies",
  "peerdependencies",
  "optionaldependencies",
];

/** The manifest members each compiler line's decoder reads, lower-cased. */
const FIELDS: Readonly<Record<CompilerTarget.Line, ReadonlySet<string>>> = {
  "7.0": new Set(FIELDS_7_0),
  "7.1": new Set([...FIELDS_7_0, "typescript"]),
};

/** The compiler decoder's nesting limit, with room below it. */
const MAX_DEPTH = 1000;

/**
 * The text of a UTF-8 manifest without its byte-order mark, or `undefined` for
 * UTF-16 or bytes that are not valid UTF-8.
 */
function manifestText(bytes: Buffer): string | undefined {
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) ||
      (bytes[0] === 0xfe && bytes[1] === 0xff))
  )
    return undefined;
  const body =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  const text = body.toString("utf8");
  return Buffer.from(text, "utf8").equals(body) ? text : undefined;
}

/**
 * The decoded name and raw value text of each top-level member of a text that
 * `JSON.parse` accepted as an object, in source order, or `undefined` when a
 * value nests deeper than {@link MAX_DEPTH}.
 */
function topLevelMembers(text: string): [string, string][] | undefined {
  const members: [string, string][] = [];
  let at = skipSpace(text, 0) + 1; // the opening brace
  for (;;) {
    at = skipSpace(text, at);
    if (text[at] === "}") return members;
    if (text[at] === ",") at = skipSpace(text, at + 1);
    const nameEnd = stringEnd(text, at);
    const name = JSON.parse(text.slice(at, nameEnd)) as string;
    at = skipSpace(text, nameEnd) + 1; // the colon
    const start = skipSpace(text, at);
    const end = valueEnd(text, start);
    if (end === undefined) return undefined;
    members.push([name, text.slice(start, end)]);
    at = end;
  }
}

/** The index after the JSON string starting at `at`. */
function stringEnd(text: string, at: number): number {
  for (let index = at + 1; ; ++index) {
    if (text[index] === "\\") ++index;
    else if (text[index] === '"') return index + 1;
  }
}

/**
 * The index after the JSON value starting at `start`, or `undefined` past
 * {@link MAX_DEPTH} levels of nesting.
 */
function valueEnd(text: string, start: number): number | undefined {
  const first = text[start];
  if (first === '"') return stringEnd(text, start);
  if (first !== "{" && first !== "[") {
    // A number or literal runs to the next delimiter.
    let index = start;
    while (index < text.length && !/[ \t\r\n,}\]]/.test(text[index]!)) ++index;
    return index;
  }
  let depth = 0;
  for (let index = start; ; ++index) {
    const char = text[index];
    if (char === '"') index = stringEnd(text, index) - 1;
    else if (char === "{" || char === "[") {
      if (++depth > MAX_DEPTH) return undefined;
    } else if ((char === "}" || char === "]") && --depth === 0)
      return index + 1;
  }
}

/** The index of the first non-whitespace character at or after `at`. */
function skipSpace(text: string, at: number): number {
  while (at < text.length && /[ \t\r\n]/.test(text[at]!)) ++at;
  return at;
}
