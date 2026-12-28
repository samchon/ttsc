declare const text: string;
declare const map: Map<string, number>;
declare const promise: Promise<{ a: 1 }>;
declare function take(...values: unknown[]): void;
class Point {
  x = 1;
}

// Positive: a string falls apart into code points.
// expect: typescript/no-misused-spread error
const letters = [...text];
// expect: typescript/no-misused-spread error
take(...text);

// Positive: these copy nothing, or lose what they are.
// expect: typescript/no-misused-spread error
const fromMap = { ...map };
// expect: typescript/no-misused-spread error
const fromPromise = { ...promise };
// expect: typescript/no-misused-spread error
const fromFunction = { ...take };
// expect: typescript/no-misused-spread error
const fromArray = { ...[1, 2, 3] };
// expect: typescript/no-misused-spread error
const fromSet = { ...new Set([1]) };
// expect: typescript/no-misused-spread error
const fromInstance = { ...new Point() };
// expect: typescript/no-misused-spread error
const fromClass = { ...Point };

// Negative: a list takes any other iterable, and an object a plain object.
const list = [...[1, 2, 3], ...new Set([1]), ...map];
const object = { ...{ a: 1 }, ...Object.fromEntries(map) };

take(letters, fromMap, fromPromise, fromFunction, fromArray, fromSet);
take(fromInstance, fromClass, list, object);
