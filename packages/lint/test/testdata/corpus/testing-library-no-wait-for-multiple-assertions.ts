/**
 * Verifies testing-library/no-wait-for-multiple-assertions: a second assertion on one value inside `waitFor` is rejected.
 *
 * Pins the statements of a `waitFor` callback: a second assertion on the same
 * value hides its failure behind the timeout, while one on another value may
 * wait along.
 *
 * 1. Import `screen` and `waitFor` from Testing Library.
 * 2. Assert one query twice and another query once inside one `waitFor` callback.
 * 3. Assert the matching diagnostic.
 */
// @ts-ignore
import { screen, waitFor } from "@testing-library/react";

declare const expect: (value: unknown) => { toBeTruthy(): void };

async function testCase() {
  await waitFor(() => {
    expect(screen.queryByText("A")).toBeTruthy();
    expect(screen.queryByText("B")).toBeTruthy();
    // expect: testing-library/no-wait-for-multiple-assertions error
    expect(screen.queryByText("A")).toBeTruthy();
  });
}

void testCase;
