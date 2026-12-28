import type { IPlaygroundExample } from "../../structures/IPlaygroundExample";

/**
 * One group of the menu.
 *
 * @evidence contracts/common.md#principled-implementation The key identifies the group, because two groups can have the same label.
 * @evidence contracts/common.md#clear-and-simple-design The record holds what the menu draws and nothing about its state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every member comes from the examples and labels of the site.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes the key from the heading.
 */
export interface IExampleGroup {
  /** The `group` of its examples, unique in the menu. */
  key: string;

  /** The heading that the menu shows. */
  label: string;

  /** At least one example. */
  items: IPlaygroundExample[];
}
