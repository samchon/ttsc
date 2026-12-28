import assert from "node:assert/strict";

import { groupExamples } from "../../../../packages/playground/src/react/internal/groupExamples";
import type { IPlaygroundExample } from "../../../../packages/playground/src/structures/IPlaygroundExample";

/**
 * Verifies the menu lists the groups of examples in the order of the site,
 * whatever they are called.
 *
 * An object lists a key such as "2024" before all others, so a menu that kept
 * its groups in one showed them in an order that the site never gave
 * (samchon/ttsc#3815).
 *
 * 1. Give examples of four groups: one named by a word, one by a number, one by a
 *    member of Object and one left out. The first group returns at the end.
 * 2. Label two of the groups, and compare every group with its heading and its
 *    examples.
 *
 * @evidence contracts/testing.md#behavioral-verification The function that decides the content of the menu gets the examples and labels of a site, and its whole answer is compared.
 * @evidence contracts/testing.md#independent-expectations The groups, headings and examples are written out in the order in which the site gives them.
 * @evidence contracts/testing.md#distinguishing-cases A number after a word separates the order of insertion from that of an object. A group named like a member of Object has neither its examples nor its label from the prototype. A group that returns keeps its first place.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over plain records. No React and no browser runs; the pane unit renders the closed picker.
 */
export const test_playground_menu_keeps_the_order_of_example_groups =
  (): void => {
    const example = (id: string, group?: string): IPlaygroundExample => ({
      id,
      title: id,
      description: "",
      source: "",
      group,
    });
    const examples = [
      example("a", "Basics"),
      example("b", "2024"),
      example("c", "toString"),
      example("d"),
      example("e", "Basics"),
    ];
    assert.deepEqual(
      groupExamples(examples, { Basics: "First steps", 2024: "Last year" }).map(
        ({ key, label, items }) => [key, label, items.map(({ id }) => id)],
      ),
      [
        ["Basics", "First steps", ["a", "e"]],
        ["2024", "Last year", ["b"]],
        ["toString", "toString", ["c"]],
        ["Examples", "Examples", ["d"]],
      ],
    );
  };
