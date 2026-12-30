// @ttsc-corpus-options: testing-library/consistent-data-testid {"testIdPattern":"^[a-z-]+$"}
/**
 * Verifies testing-library/consistent-data-testid: the test-id strings of JSX attributes must match a configured pattern.
 *
 * 1. Give one element an id that `testIdPattern` accepts and one that it refuses.
 * 2. Read an id from a variable, which the rule does not check.
 * 3. Assert the diagnostic of the refused string alone.
 */
declare const id: string;

export const accepted = <button data-testid="save-button" />;
// expect: testing-library/consistent-data-testid error
export const refused = <button data-testid="Bad Value" />;
export const unread = <button data-testid={id} />;
