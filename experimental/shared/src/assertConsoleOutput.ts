import assert from "node:assert/strict";

/** Asserts that a command printed one expected text and nothing beside it. */
export function assertConsoleOutput(
  command: string,
  stdout: string,
  expected: string,
): void {
  const actual = stdout.trim();
  assert(
    actual === expected,
    `${command} must print ${JSON.stringify(expected)} to stdout, got ${JSON.stringify(actual)}`,
  );
}
