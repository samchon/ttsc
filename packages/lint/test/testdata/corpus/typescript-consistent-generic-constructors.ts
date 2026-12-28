// Positive: the type arguments stand in the annotation alone.
// expect: typescript/consistent-generic-constructors error
const a: Map<string, number> = new Map();
class Store {
  // expect: typescript/consistent-generic-constructors error
  names: Set<string> = new Set();
}

// Negative: the constructor has them.
const b = new Map<string, number>();

// Negative: both sides have them.
const c: Map<string, number> = new Map<string, number>();

// Negative: the annotation widens the value to another type.
const d: ReadonlyMap<string, number> = new Map();

JSON.stringify({ a, b, c, d, store: new Store() });
