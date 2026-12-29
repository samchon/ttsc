// Sample source that breaks the rules of lint.config.json beside it.
//
// The unit TestCommandCheckCorpusReportsEachConfiguredViolation compares every
// finding of this source with its line and severity.

var legacy = 1;

function takesAnyArg(
  x: any,
): number {
  return Number(x);
}

function returnsAny(): any {
  return null;
}

function debugMe(): void {
  debugger;
}

function loose(x: number, y: number): boolean {
  return x == y;
}

interface Empty {}

function suspect(arr: number[]): void {
  for (let i = 0; i < arr.length; i++) {
    console.log(arr[i]);
  }
}

function nullably(x: number | null, y: number): boolean {
  return x! === y;
}

// `typescript/no-non-null-assertion` is configured "off" — `x!` below is silent.
function probe(x: number | null): number {
  return x!;
}

// Anchor every export so tsgo doesn't tree-shake the file.
console.log(
  legacy,
  takesAnyArg(0),
  returnsAny(),
  loose(1, 2),
  debugMe,
  suspect,
  nullably,
  probe,
);
const _empty: Empty = {};
void _empty;
