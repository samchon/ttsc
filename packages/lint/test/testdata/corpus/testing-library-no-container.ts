declare const render: any;
declare const screen: any;
declare const fireEvent: any;
declare const waitFor: any;
declare const userEvent: any;
declare const cleanup: any;
declare const act: any;
/**
 * Verifies testing-library/no-container: a method of `container` is rejected.
 *
 * Pins the origin of the name: a `container` pulled out of a `render()` result
 * may be passed on, but a query through it bypasses Testing Library.
 *
 * 1. Import `render` from Testing Library.
 * 2. Destructure `container` from the `render(...)` call and query through it.
 * 3. Assert the matching diagnostic.
 */
// @ts-ignore
import { render } from "@testing-library/react";

declare const node: unknown;

function testCase() {
  const { container } = render(node as never);
  // expect: testing-library/no-container error
  container.querySelector(".save");
  void container;
}

void testCase;
