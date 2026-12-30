import { describeError } from "../../compiler/internal/describeError";

/**
 * Say why the playground did not start: the name of the error before its
 * message, as the console of the browser does.
 *
 * The worker sends a record with the same two fields and a stack in place of an
 * `Error`. The stack is not shown.
 *
 * @evidence contracts/common.md#principled-implementation Name and message are read as fields, so an error and the record of one have the same answer.
 * @evidence contracts/common.md#clear-and-simple-design The name is added here alone; every other text about a thrown value comes from describeError.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A value without both texts gets no invented name.
 * @evidence contracts/common.md#meaningful-documentation The native prose gives the form and names the record.
 */
export function describeBootError(error: unknown): string {
  const { name, message } = Object(error) as Record<string, unknown>;
  return typeof name === "string" &&
    name !== "" &&
    typeof message === "string" &&
    message !== ""
    ? `${name}: ${message}`
    : describeError(error);
}
