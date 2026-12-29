import type { IPlaygroundExample } from "../../structures/IPlaygroundExample";
import type { IExampleGroup } from "./IExampleGroup";

/**
 * Collect the examples of the menu by group, with the heading of each group.
 *
 * Groups stand in the order of their first examples, and examples in the order
 * of the site. A group without a label shows its key. An object would list a
 * key such as "2024" before all others (samchon/ttsc#3815), so a Map holds the
 * groups.
 *
 * @evidence contracts/common.md#principled-implementation A Map keeps the order of insertion for every key, and a label counts only as an own property, so a group named like a member of Object stays an ordinary group.
 * @evidence contracts/common.md#clear-and-simple-design One pure function decides the content of the menu, and ExamplePicker only draws it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No key is special except the documented default for an example without a group.
 * @evidence contracts/common.md#meaningful-documentation Native prose states both orders, the fallback of a heading and why an object cannot hold the groups.
 */
export function groupExamples(
  examples: readonly IPlaygroundExample[],
  labels: Readonly<Record<string, string>> = {},
): IExampleGroup[] {
  const groups = new Map<string, IPlaygroundExample[]>();
  for (const example of examples) {
    const key = example.group ?? "Examples";
    const items = groups.get(key);
    if (items === undefined) groups.set(key, [example]);
    else items.push(example);
  }
  return [...groups].map(([key, items]) => ({
    key,
    label: Object.hasOwn(labels, key) ? (labels[key] ?? key) : key,
    items,
  }));
}
