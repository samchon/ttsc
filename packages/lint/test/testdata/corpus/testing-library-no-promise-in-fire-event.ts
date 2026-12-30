declare const render: any;
declare const screen: any;
declare const fireEvent: any;
declare const waitFor: any;
declare const userEvent: any;
declare const cleanup: any;
declare const act: any;
/**
 * Verifies testing-library/no-promise-in-fire-event: a promise as the element is rejected.
 *
 * Pins the first argument of `fireEvent.*`: a `findBy*` query without an `await`
 * gives a Promise that `fireEvent` cannot use, and an awaited one gives the
 * element.
 *
 * 1. Import `fireEvent` and `screen` from Testing Library.
 * 2. Pass `screen.findByRole(...)` into `fireEvent.click(...)`, then await it first.
 * 3. Assert the diagnostic of the first call alone.
 */
// @ts-ignore
import { fireEvent, screen } from "@testing-library/react";

async function testCase() {
  // expect: testing-library/no-promise-in-fire-event error
  fireEvent.click(screen.findByRole("button"));
  fireEvent.click(await screen.findByRole("button"));
}

void testCase;
