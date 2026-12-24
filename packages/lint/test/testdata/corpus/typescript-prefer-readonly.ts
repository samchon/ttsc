class Foo {
  // expect: typescript/prefer-readonly error
  private a = 1;

  // expect: typescript/prefer-readonly error
  #b = 2;

  // Already readonly — never fires.
  private readonly c = 3;

  // Only the constructor assigns it.
  // expect: typescript/prefer-readonly error
  private d: number;

  // Written after construction.
  private f = 6;

  // Not private — outside callers may write to it.
  e = 5;

  constructor() {
    this.d = 4;
  }

  update(): void {
    this.f = 7;
  }
}

JSON.stringify(new Foo());
