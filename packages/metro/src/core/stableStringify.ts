/**
 * Represent acyclic JSON-like records with recursively sorted keys for hashing.
 * Arrays preserve order and JSON primitives use JSON escaping. This is an
 * internal key representation, not JSON for interchange.
 *
 * Undefined uses an unquoted marker and sparse array slots use a separate
 * unquoted hole marker, preserving cardinality and the distinction from null
 * and literal strings. Non-finite numbers, functions, symbols, BigInt and
 * cyclic structures are unsupported and throw rather than supplying a key.
 * Shared with the transformer's option digest.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Recursive Object.entries sorting and JSON primitive escaping provide a
 *   stable internal key representation, not another transport parser. The
 *   undefined and hole markers cannot collide with quoted string values.
 *   Array.from visits each slot, preserving length and explicit absence.
 *   Unsupported primitive values and cyclic graphs fail instead of aliasing
 *   null, absence or overflowing the call stack.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One recursive encoder owns array, record and primitive representations;
 *   sorted record entries keep ordering policy in that one boundary.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Each visited value is encoded once. Each record sorts its own keys in
 *   O(k log k), and encoding space follows output bytes plus recursion depth.
 *   Sorting is necessary for insertion-order-independent record keys.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This encoder accepts potentially mutable caller records and coordinates
 *   no cross-call computation; consumers own whether encoded values can recur.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The encoder returns its owned string and retains no caller data or handle
 *   after return; temporary recursion state is computation space.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Absence is represented at its owning serializer rather than patched in
 *   individual key consumers. Unsupported primitives and cycles fail explicitly.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   This operation sorts and encodes caller values for a key; it has no
 *   native path, filesystem or process boundary.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains sorted keys, the acyclic value domain,
 *   unsupported JSON interchange and explicit absence markers. Checked
 *   against the documentation skill: separate paragraphs state the contract
 *   and why its nonobvious boundary matters; field comments retain their own
 *   useful facts.
 */
export function stableStringify(value: unknown): string {
  return stringifyStableValue(value, new WeakSet());
}

function stringifyStableValue(value: unknown, seen: WeakSet<object>): string {
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) {
      throw new TypeError("Cannot fingerprint a cyclic structure.");
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return `[${Array.from(value, (item, index) =>
          Object.prototype.hasOwnProperty.call(value, index)
            ? stringifyStableValue(item, seen)
            : "hole",
        ).join(",")}]`;
      }
      return `{${Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(
          ([key, item]) =>
            `${JSON.stringify(key)}:${stringifyStableValue(item, seen)}`,
        )
        .join(",")}}`;
    } finally {
      seen.delete(value);
    }
  }
  if (value === undefined) return "undefined";
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Cannot fingerprint a non-finite number.");
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new TypeError("Cannot fingerprint an unsupported primitive value.");
  }
  return encoded;
}
