declare function log(text: string): void;
declare function take(value: unknown): number;
declare const ready: boolean;

// Positive: a value is expected.
// expect: typescript/no-confusing-void-expression error
const a = log("a");
// expect: typescript/no-confusing-void-expression error
take(log("b"));

// Positive: the operator reads it too.
// expect: typescript/no-confusing-void-expression error
void log("c");

// Positive: a `return` promises a value, and so does a short arrow function.
function wrapped() {
  // expect: typescript/no-confusing-void-expression error
  return log("d");
}
// expect: typescript/no-confusing-void-expression error
const short = () => log("e");

// Negative: a statement, also behind a condition.
log("f");
ready && log("g");
ready ? log("h") : log("i");
log("j"), take(1);

// Negative: the call gives a value.
const b = take(1);
void take(2);

take([a, b, wrapped, short]);
