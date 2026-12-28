// @ttsc-corpus-options: typescript/no-restricted-types {"types":{"Object":"Use a type with members."}}

// expect: typescript/no-restricted-types error
const wrapper: Object = {};

// No type spelling is restricted by default, so the others stay silent.
type Local = string;
const local: Local = "value";

JSON.stringify({ wrapper, local });
