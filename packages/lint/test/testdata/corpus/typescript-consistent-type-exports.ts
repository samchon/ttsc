interface OnlyType {
  value: number;
}

type OnlyAlias = { kind: "alias" };

interface MixedType {
  ok: true;
}

const mixedValue = { ok: true };

// expect: typescript/consistent-type-exports error
export { OnlyType };

// expect: typescript/consistent-type-exports error
export { OnlyType, OnlyAlias };

// `MixedType` belongs into an `export type` of its own.
// expect: typescript/consistent-type-exports error
export { MixedType, mixedValue };

// A value stands behind the name.
export { mixedValue as onlyValue };

// Already `export type { ... }` — never fires.
export type { OnlyType as AliasA };

// Empty re-export marker — no specifiers to classify.
export {};
