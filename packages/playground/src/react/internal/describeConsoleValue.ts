/**
 * One piece of a rendered console argument.
 *
 * @evidence contracts/common.md#principled-implementation Text and tone are the complete input a renderer needs, and joining the texts gives the printed value.
 * @evidence contracts/common.md#clear-and-simple-design A flat list replaces a tree of elements, so its size is the rendering cost.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Tones name kinds of values rather than colors or particular output.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the relation between segments and printed text.
 */
export interface IConsoleSegment {
  text: string;

  /** Kind of the piece, which the viewer maps to a color. */
  tone: "text" | "string" | "number" | "boolean" | "muted" | "key" | "error";
}

/** Nested containers below this level print as `[...]`. */
const MAX_DEPTH = 4;

/** A container stops listing members once one argument has this many pieces. */
const MAX_PIECES = 2_000;

/**
 * Describe one console argument as text pieces.
 *
 * Values print as their content: dates as ISO text, maps and sets with their
 * size and members, and an object without enumerable members through its own
 * `toString`. A container inside itself prints `[Circular]`.
 *
 * Depth and total size are both limited, because a small object that refers to
 * itself from several members grows with every level. Members left out print as
 * `... more`. Reading a member can run a getter of the user's code; one that
 * throws prints `[Threw]` and the other members stay visible.
 *
 * @evidence contracts/common.md#principled-implementation Each value kind selects its documented content, the ancestor path identifies real cycles instead of repeated references, and one budget bounds every branch.
 * @evidence contracts/common.md#clear-and-simple-design A pure function owns formatting apart from React, and one block writer serves arrays, maps, sets and objects.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Limits apply to every container and are visible in the output; an unreadable value is named rather than printed as empty.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the content rule, why both limits exist and what a getter can do.
 */
export function describeConsoleValue(value: unknown): IConsoleSegment[] {
  const out: IConsoleSegment[] = [];
  let pieces = 0;
  // Neighbors of one tone become one segment, so the budget counts writes.
  const write = (
    text: string,
    tone: IConsoleSegment["tone"] = "text",
  ): void => {
    ++pieces;
    const last = out.at(-1);
    if (last?.tone === tone) last.text += text;
    else out.push({ text, tone });
  };

  // Members are read one at a time inside the loop, so the budget also stops
  // the reads behind the members that are not printed.
  const block = <T>(
    [open, close]: readonly [string, string],
    members: Iterable<T>,
    describe: (member: T) => void,
  ): void => {
    const padding = open.endsWith("{") ? " " : "";
    let first = true;
    write(open);
    for (const member of members) {
      write(first ? padding : ", ");
      first = false;
      if (pieces >= MAX_PIECES) {
        write("... more", "muted");
        break;
      }
      describe(member);
    }
    write(first ? close : `${padding}${close}`);
  };

  const visit = (target: unknown, ancestors: readonly object[]): void => {
    if (typeof target === "string")
      return write(JSON.stringify(target), "string");
    if (typeof target === "number") return write(String(target), "number");
    if (typeof target === "bigint") return write(`${target}n`, "number");
    if (typeof target === "boolean") return write(String(target), "boolean");
    if (typeof target === "function") return write("[Function]", "muted");
    if (typeof target !== "object" || target === null)
      return write(String(target), "muted");
    if (ancestors.includes(target)) return write("[Circular]", "muted");
    if (ancestors.length > MAX_DEPTH) return write("[...]", "muted");
    const path = [...ancestors, target];

    if (target instanceof Error)
      return write(`${target.name}: ${target.message}`, "error");
    if (target instanceof Date)
      return write(
        Number.isNaN(target.getTime()) ? "Invalid Date" : target.toISOString(),
      );
    if (Array.isArray(target))
      return block(["[", "]"], target, (item) => visit(item, path));
    if (ArrayBuffer.isView(target) && !(target instanceof DataView))
      return block(
        [`${target.constructor.name}(${lengthOf(target)}) [`, "]"],
        target as unknown as Iterable<unknown>,
        (item) => visit(item, path),
      );
    if (target instanceof Set)
      return block([`Set(${target.size}) {`, "}"], target, (item) =>
        visit(item, path),
      );
    if (target instanceof Map)
      return block([`Map(${target.size}) {`, "}"], target, ([key, item]) => {
        visit(key, path);
        write(" => ");
        visit(item, path);
      });

    const keys = Object.keys(target);
    if (keys.length === 0) return write(describeOpaque(target));
    block(["{", "}"], keys, (key) => {
      write(key, "key");
      write(": ");
      let member: unknown;
      try {
        member = (target as Record<string, unknown>)[key];
      } catch {
        return write("[Threw]", "muted");
      }
      visit(member, path);
    });
  };

  try {
    visit(value, []);
  } catch {
    // A revoked proxy, or a user iterator or `toString` that throws.
    write("[Unreadable]", "muted");
  }
  return out;
}

/** Element count of a typed array, which `ArrayBufferView` does not declare. */
function lengthOf(view: ArrayBufferView): number {
  return (view as unknown as { length: number }).length;
}

/**
 * Text of an object without enumerable members. Built-ins such as RegExp, URL
 * and Promise say what they are; a plain or unnamed object is `{}`.
 */
function describeOpaque(target: object): string {
  const prototype: unknown = Object.getPrototypeOf(target);
  if (prototype === null || prototype === Object.prototype) return "{}";
  const text = String(target);
  return text === "[object Object]" ? "{}" : text;
}
