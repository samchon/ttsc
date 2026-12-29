// @ttsc-corpus-options: unicorn/no-unnecessary-polyfills {"targets":"node 8"}
// Node 8 has Object.assign.
// expect: unicorn/no-unnecessary-polyfills error
import assign from "object-assign";

// It has no Array#toSorted.
import "core-js/features/array/to-sorted";

void assign;
