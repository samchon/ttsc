import { canonicalDigest } from "./canonicalDigest";
import type { normalizeSwaggerDocument } from "./normalizeSwaggerDocument";

type INormalizedDocument = ReturnType<typeof normalizeSwaggerDocument>;

/** One component target, identified by its decoded pointer. */
interface ITarget {
  pointer: string;
  value: unknown;
}

/** What a resolved value holds beyond its own text. */
interface ITally {
  /** Characters of the value written out, without JSON punctuation. */
  size: number;

  /** Digests of the targets that stay references. */
  components: Set<string>;
}

/** A target written into its users, or one that they name with its digest. */
type ISettledTarget = ({ value: unknown } & ITally) | { digest: string };

/**
 * The size from which a target is named instead of written into its users. Each
 * level of a document can refer to the next one several times, so without a
 * bound the text doubles per level.
 */
const MAX_INLINE_SIZE: number = 1024 * 1024;

/**
 * Replaces local `$ref` values into `components` with what they name.
 *
 * The converter preserves references rather than inlining them, so an operation
 * as written covers the name of a contract and not the contract. Every pointer
 * under `#/components/` is followed, because a request body, a response, a
 * parameter, a header, a callback and a link are each part of the operation. A
 * pointer anywhere else stays as written: `#/paths/...` would fold one
 * operation into another.
 *
 * Siblings of a `$ref` are kept and override what it names, as OpenAPI 3.1
 * says. An undeclared or malformed reference stays as written. Example,
 * default, const, enum and extension values are data and are copied.
 *
 * A target that refers to itself is written out once, and its inner reference
 * stays. Targets that refer to each other have no such text: written out from
 * any of them, every route through the others is another text. They are
 * digested together instead. Their users keep the reference, and `components`
 * holds the digest. A target larger than {@link MAX_INLINE_SIZE} is treated the
 * same way.
 *
 * The resolver settles each target once for one document, so the operations of
 * the document share the work.
 *
 * @internal
 */
export const swaggerReferenceResolver = (normalized: INormalizedDocument) => {
  const settled = new Map<string, ISettledTarget>();

  const isData = (holder: object, key: string): boolean =>
    key.startsWith("x-") || normalized.isLiteral(holder, key);

  /** The targets that a value refers to, outside of what they hold. */
  const targetsOf = (value: unknown, targets: ITarget[] = []): ITarget[] => {
    if (value === null || typeof value !== "object") return targets;
    if (Array.isArray(value)) {
      for (const element of value) targetsOf(element, targets);
      return targets;
    }
    for (const [key, element] of Object.entries(value))
      if (key === "$ref" && typeof element === "string") {
        const target = normalized.referenceAt(element).target;
        if (target !== undefined) targets.push(target);
      } else if (!isData(value, key)) targetsOf(element, targets);
    return targets;
  };

  /**
   * Settles a target after everything it refers to.
   *
   * This is Tarjan's search for strongly connected components with its own
   * stack, so its depth is the nesting of one target and not the length of a
   * chain of references.
   */
  const settle = (root: ITarget): ISettledTarget => {
    const indexes = new Map<string, number>();
    const open: ITarget[] = [];
    const frames: Array<{
      target: ITarget;
      index: number;
      lowest: number;
      pending: ITarget[];
    }> = [];
    const enter = (target: ITarget): void => {
      const index = indexes.size;
      indexes.set(target.pointer, index);
      open.push(target);
      frames.push({
        target,
        index,
        lowest: index,
        pending: targetsOf(target.value),
      });
    };
    enter(root);
    while (frames.length !== 0) {
      const frame = frames[frames.length - 1]!;
      const next = frame.pending.pop();
      if (next !== undefined) {
        if (settled.has(next.pointer)) continue;
        const index = indexes.get(next.pointer);
        if (index === undefined) enter(next);
        else frame.lowest = Math.min(frame.lowest, index);
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent !== undefined)
        parent.lowest = Math.min(parent.lowest, frame.lowest);
      if (frame.lowest === frame.index)
        settleGroup(open.splice(open.lastIndexOf(frame.target)));
    }
    return settled.get(root.pointer)!;
  };

  /** Settles targets that all reach each other, or a single one. */
  const settleGroup = (group: ITarget[]): void => {
    const pointers = new Set(group.map((target) => target.pointer));
    const tally: ITally = { size: 0, components: new Set() };
    const members = group.map(
      (target) =>
        [target.pointer, resolve(target.value, tally, pointers)] as const,
    );
    if (members.length === 1 && tally.size <= MAX_INLINE_SIZE) {
      settled.set(members[0]![0], { value: members[0]![1], ...tally });
      return;
    }
    const digest = canonicalDigest({
      components: [...tally.components].sort(),
      members: Object.fromEntries(members),
    });
    for (const [pointer] of members) settled.set(pointer, { digest });
  };

  const resolve = (
    value: unknown,
    tally: ITally,
    group: ReadonlySet<string> = new Set(),
  ): unknown => {
    if (value === null || typeof value !== "object") {
      tally.size += String(value).length;
      return value;
    }
    if (Array.isArray(value))
      return value.map((element) => resolve(element, tally, group));

    const written = (value as Record<string, unknown>)["$ref"];
    const reference =
      typeof written === "string" ? normalized.referenceAt(written) : undefined;
    const own: Record<string, unknown> = {};
    // The converter writes the attributes a reference does not have as
    // undefined. Such a key says nothing, so it must not override the target's.
    for (const [key, element] of Object.entries(value)) {
      if (element === undefined || (key === "$ref" && reference !== undefined))
        continue;
      tally.size += key.length;
      own[key] = isData(value, key)
        ? literalValue(element, tally)
        : resolve(element, tally, group);
    }
    if (reference === undefined) return own;

    const target = reference.target;
    if (target === undefined || (group.size === 1 && group.has(target.pointer)))
      return { $ref: reference.reference, ...own };
    // The decoded pointer, so that every spelling of it is one contract.
    const named = { $ref: `#${target.pointer}`, ...own };
    if (group.has(target.pointer)) return named;
    const result = settled.get(target.pointer) ?? settle(target);
    if ("digest" in result) {
      tally.components.add(result.digest);
      return named;
    }
    tally.size += result.size;
    for (const digest of result.components) tally.components.add(digest);
    if (Object.keys(own).length === 0) return result.value;
    return result.value === null || typeof result.value !== "object"
      ? own
      : { ...result.value, ...own };
  };

  return resolve;
};

/**
 * Copies data without interpreting `$ref`, refusing non-JSON object cycles.
 *
 * Each occurrence contributes its JSON value, even when YAML anchors share an
 * acyclic child. The active path is released in finally; the allocated value
 * lasts through hashing. This is not a total memory or depth bound.
 *
 * @internal
 */
export const literalValue = (
  value: unknown,
  tally?: ITally,
  open: Set<object> = new Set<object>(),
): unknown => {
  if (value === null || typeof value !== "object") {
    if (tally !== undefined) tally.size += String(value).length;
    return value;
  }
  if (open.has(value))
    throw new Error("a Swagger literal value contains an object cycle");
  open.add(value);
  try {
    return Array.isArray(value)
      ? value.map((element) => literalValue(element, tally, open))
      : Object.fromEntries(
          Object.entries(value).map(([key, element]) => {
            if (tally !== undefined) tally.size += key.length;
            return [key, literalValue(element, tally, open)];
          }),
        );
  } finally {
    open.delete(value);
  }
};
