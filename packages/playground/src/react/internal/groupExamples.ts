import type { IPlaygroundExample } from "../../structures/IPlaygroundExample";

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
): groupExamples.IGroup[] {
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
export namespace groupExamples {
  /**
   * One group of the menu.
   *
   * @evidence contracts/common.md#principled-implementation The key identifies the group, because two groups can have the same label.
   * @evidence contracts/common.md#clear-and-simple-design The record holds what the menu draws and nothing about its state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every member comes from the examples and labels of the site.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes the key from the heading.
   */
  export interface IGroup {
    /** The `group` of its examples, unique in the menu. */
    key: string;

    /** The heading that the menu shows. */
    label: string;

    /** At least one example. */
    items: IPlaygroundExample[];
  }
}
