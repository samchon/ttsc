package linthost

import "testing"

// TestNoLoopFuncAllowsUsingBindings verifies `using` and `await using` share
// the same immutable-capture exemption as const declarations.
//
// TypeScript represents both resource declarations with constant flag bits.
// Each resource is declared before its loop and written inside it. A `let` in
// its place reports, so an exemption that is lost shows here.
//
//  1. Declare a disposable and an async-disposable resource before a loop.
//  2. Capture each one in the loop beside a suppressed reassignment.
//  3. Assert both closures stay exempt.
//  4. Declare the same resource with let and assert that its closure reports.
//
// @evidence contracts/testing.md#behavioral-verification Checker-backed findings must stay empty for captured using and await-using resources in both function kinds, and the let twin reports its closure.
// @evidence contracts/testing.md#independent-expectations Resource declarations are independently immutable binding kinds; suppressed illegal reassignment is intentionally outside this rule rather than evidence the program type-checks.
// @evidence contracts/testing.md#distinguishing-cases Synchronous and asynchronous resources stay exempt beside a write in the loop; the same capture and write of a let binding reports.
// @evidence contracts/testing.md#execution-ownership TestNoLoopFuncAllowsUsingBindings is selected in the shared Go unit population. It calls runNoLoopFunc and assertNoLoopFuncFindings through the owning Engine with a real Program/Checker; all authored in-source cases belong to this entry. No installed consumer, native artifact build or real product host runs.
func TestNoLoopFuncAllowsUsingBindings(t *testing.T) {
  source := `interface SymbolConstructor {
  readonly dispose: unique symbol;
  readonly asyncDispose: unique symbol;
}
interface Disposable { [Symbol.dispose](): void; }
interface AsyncDisposable { [Symbol.asyncDispose](): PromiseLike<void>; }
declare function disposable(): Disposable;
declare function asyncDisposable(): AsyncDisposable;

function synchronous(): void {
  using resource = disposable();
  for (let iteration = 0; iteration < 1; iteration++) {
    const closure = () => resource;
    // @ts-ignore -- the rule follows the constant declaration kind even when another diagnostic rejects this write.
    resource = disposable();
    void closure;
  }
}

async function asynchronous(): Promise<void> {
  await using resource = asyncDisposable();
  for (let iteration = 0; iteration < 1; iteration++) {
    const closure = () => resource;
    // @ts-ignore -- same constant-binding oracle for await using.
    resource = asyncDisposable();
    void closure;
  }
}
void [synchronous, asynchronous];
`
  assertNoLoopFuncFindings(t, runNoLoopFunc(t, source))

  mutable := `declare function create(): object;
let resource = create();
for (let iteration = 0; iteration < 1; iteration++) {
  const closure = () => resource;
  resource = create();
  void closure;
}
`
  assertNoLoopFuncFindings(t, runNoLoopFunc(t, mutable), noLoopFuncFinding{
    line:    4,
    target:  "() => resource",
    message: "Function declared in a loop contains unsafe references to variable(s) 'resource'.",
  })
}
