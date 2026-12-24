// Type-aware fixture for typescript/related-getter-setter-pairs.
//
// When a class declares both a `get` and a `set` accessor for the
// same member, the writer (`set`) should accept whatever the reader
// (`get`) returns. The rule fires when it does not — callers would
// otherwise see a value type the setter cannot round-trip. A setter
// that accepts more is fine.

// Positive: getter returns `string`, setter accepts `number`. Reading
// `value` yields a `string` but assigning `string` to `value` is a
// type error — the accessor pair lies about its shape.
class Mismatch {
  private _value = "abc";
  // expect: typescript/related-getter-setter-pairs error
  get value(): string {
    return this._value;
  }
  set value(next: number) {
    this._value = String(next);
  }
}

// Negative: getter return type matches setter parameter type — the
// canonical, type-safe accessor pair.
class Matched {
  private _label = "ok";
  get label(): string {
    return this._label;
  }
  set label(next: string) {
    this._label = next;
  }
}

// Negative: the setter accepts more than the getter returns, so what was
// read can be written back.
class Wider {
  private _at = 0;
  get at(): number {
    return this._at;
  }
  set at(next: number | string) {
    this._at = Number(next);
  }
}

// Negative: only a getter — there is no setter to compare against, so
// the rule has nothing to report.
class GetterOnly {
  get version(): number {
    return 1;
  }
}

JSON.stringify({ Mismatch, Matched, Wider, GetterOnly });
