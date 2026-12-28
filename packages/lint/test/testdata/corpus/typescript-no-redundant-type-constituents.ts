type Literals = "a" | "b";
type Anything = any;

// Positive: `any` and `unknown` leave nothing of the others.
// expect: typescript/no-redundant-type-constituents error
type WithAny = string | any;
// expect: typescript/no-redundant-type-constituents error
type WithAlias = Anything & string;
// expect: typescript/no-redundant-type-constituents error
type WithUnknown = string | unknown;

// Positive: `never` disappears from a union, and an intersection becomes it.
// expect: typescript/no-redundant-type-constituents error
type UnionNever = string | never;
// expect: typescript/no-redundant-type-constituents error
type InterNever = string & never;

// Positive: `unknown` disappears from an intersection.
// expect: typescript/no-redundant-type-constituents error
type InterUnknown = string & unknown;

// Positive: a literal adds nothing to its primitive type, nor that type to it.
// expect: typescript/no-redundant-type-constituents error
type UnionLiteral = string | Literals;
// expect: typescript/no-redundant-type-constituents error
type InterLiteral = number & 1;

// Positive: the array takes in the tuple.
// expect: typescript/no-redundant-type-constituents error
type Tuple = string[] | [string];

// Negative: every member counts.
type Ok1 = string | number | null;
type Ok2 = { a: 1 } & { b: 2 };
type Ok3 = string[] | [number];

// Negative: a function tells with `never` that it may throw.
type Ok4 = () => string | never;

// Use every declaration so it survives `isolatedModules` style checks.
declare const samples: [
  WithAny,
  WithAlias,
  WithUnknown,
  UnionNever,
  InterNever,
  InterUnknown,
  UnionLiteral,
  InterLiteral,
  Tuple,
  Ok1,
  Ok2,
  Ok3,
  Ok4,
];
JSON.stringify(samples);
