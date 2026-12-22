declare const anyValue: any;

// Positive: `any`-typed expression returned from a function whose
// declared return type is the concrete `number` — the `any` leaks past
// the type boundary.
function asNumber(): number {
  // expect: typescript/no-unsafe-return error
  return anyValue;
}

// Positive: the body of an arrow function without a block is its return
// value.
// expect: typescript/no-unsafe-return error
const asObject = (): { id: number } => anyValue;

// Negative: declared return type is `any` itself — the leak is
// explicitly part of the contract.
function asAny(): any {
  return anyValue;
}

JSON.stringify({ a: asNumber(), b: asObject(), c: asAny() });
