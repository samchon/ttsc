declare const source: { x: number };
declare const extras: { y: number };

// Positive: Object.assign with empty literal as the first argument.
// expect: prefer-object-spread error
const merged = Object.assign({}, source);

// Positive: Object.assign({}, a, b) form with multiple sources.
// expect: prefer-object-spread error
const combined = Object.assign({}, source, extras);

// Negative: mutating Object.assign — the spread form does not preserve
// this behavior, so leave it alone.
const mutated = Object.assign(source, extras);

// Positive: Object.assign returns a single literal as it is.
// expect: prefer-object-spread error
const cloned = Object.assign({});

JSON.stringify({ merged, combined, mutated, cloned });
