package linthost

import "testing"

// TestFormatWhitespaceSpacesEveryKeyword verifies the blanks beside the keywords
// of every construct and in front of the brace behind its head.
//
// The rule named single statements and one word in each, so `switch(x){`,
// `try{` and `return(x)` stayed as written, and each further keyword needed a
// repair of its own (samchon/ttsc#4033).
//
//  1. Write constructs with no blank or several beside their keywords.
//  2. Write names that are spelled like keywords, and gaps with a comment or a
//     line break.
//  3. Run the rule alone and require the authored text, or no finding.
//  4. Format statements of one line with every rule, twice.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file. The last rows go through the passes of the format command.
// @evidence contracts/testing.md#independent-expectations The texts are authored by hand from the spacing of Prettier. The shared corpus compares some of them with Prettier itself.
// @evidence contracts/testing.md#distinguishing-cases Keywords that touch what follows, as in `constructor(`, `yield*` and `return;`, stand among those that need a blank. Members and methods with the name of a keyword keep their text.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and formats it in this process, without a disk, checker or child process.
func TestFormatWhitespaceSpacesEveryKeyword(t *testing.T) {
  assertFormatRuleCases(t, "format/whitespace", []formatRuleCase{
    {
      name: "switch",
      src:  "switch(x){\n  case  1 :{\n    run();\n    break ;\n  }\n  default :\n    run();\n}\n",
      want: "switch (x) {\n  case 1: {\n    run();\n    break;\n  }\n  default:\n    run();\n}\n",
    },
    {
      name: "try",
      src:  "try{\n  run();\n} catch(e){\n  throw  e;\n} finally{\n  run();\n}\ntry{\n  run();\n} catch{\n  run();\n}\n",
      want: "try {\n  run();\n} catch (e) {\n  throw e;\n} finally {\n  run();\n}\ntry {\n  run();\n} catch {\n  run();\n}\n",
    },
    {
      name: "loops",
      src:  "for  (const a  of  b)run();\nfor(;;);\nfor(const a in  b) ;\nasync function f() {\n  for await(const a of b) run();\n}\n",
      want: "for (const a of b) run();\nfor (;;);\nfor (const a in b);\nasync function f() {\n  for await (const a of b) run();\n}\n",
    },
    {
      name: "jumps",
      src:  "a :while (b) {\n  continue  a;\n}\nfunction f() {\n  return ;\n}\nfunction g() {\n  return(a, b);\n}\n",
      want: "a: while (b) {\n  continue a;\n}\nfunction f() {\n  return;\n}\nfunction g() {\n  return (a, b);\n}\n",
    },
    {
      name: "operators",
      src:  "const a = typeof(b + c);\nconst d = void  0;\nconst e = new(f())();\nconst g = h  as  I;\nconst j = h  satisfies  K;\ndelete(a.b);\n",
      want: "const a = typeof (b + c);\nconst d = void 0;\nconst e = new (f())();\nconst g = h as I;\nconst j = h satisfies K;\ndelete (a.b);\n",
    },
    {
      name: "functions",
      src:  "function f (a){}\nconst g = function(a){};\nconst h = function  i() {};\nconst j = async(a) => a;\nconst k = { async  *l(){}, get  m(){}, * n(){} };\nfunction *o() {\n  yield  a;\n  yield *b;\n}\nconst p = function*(){};\n",
      want: "function f(a) {}\nconst g = function (a) {};\nconst h = function i() {};\nconst j = async (a) => a;\nconst k = { async *l() {}, get m() {}, *n() {} };\nfunction* o() {\n  yield a;\n  yield* b;\n}\nconst p = function* () {};\n",
    },
    {
      name: "classes and members",
      src:  "export  abstract  class A  extends  B{\n  static{}\n  private  readonly  c = 1;\n  constructor (){\n    super();\n  }\n  static async  *d(){}\n}\nconst e = class{};\n",
      want: "export abstract class A extends B {\n  static {}\n  private readonly c = 1;\n  constructor() {\n    super();\n  }\n  static async *d() {}\n}\nconst e = class {};\n",
    },
    {
      name: "classes without a name",
      src:  "const a = class <T>{};\nexport default class  <T> extends B<T>{}\n",
      want: "const a = class<T> {};\nexport default class<T> extends B<T> {}\n",
    },
    {name: "type parameters behind a keyword", src: "const a = class<T> {};\nconst b = function <T>(c: T) {};\ntype D = new <T>(e: T) => F;\n"},
    {
      name: "other declarations",
      src:  "let  a;\nconst{ b } = c;\ninterface D{}\nconst  enum E{}\nnamespace F.G{}\ndeclare  module  \"h\"{}\ntype  I = 1;\n",
      want: "let a;\nconst { b } = c;\ninterface D {}\nconst enum E {}\nnamespace F.G {}\ndeclare module \"h\" {}\ntype I = 1;\n",
    },
    {
      name: "modules",
      src:  "import{ a }from\"a\";\nimport  type  { B  as  C } from  \"b\";\nimport *as d from \"d\";\nimport e=f.g;\nexport{ a };\nexport*from \"h\";\nexport *as i from \"i\" with{ type: \"json\" };\nexport default{};\n",
      want: "import { a } from \"a\";\nimport type { B as C } from \"b\";\nimport * as d from \"d\";\nimport e = f.g;\nexport { a };\nexport * from \"h\";\nexport * as i from \"i\" with { type: \"json\" };\nexport default {};\n",
    },
    {
      name: "types",
      src:  "type A = keyof(B | C);\ntype D<E> = E  extends  infer  F?F:never;\ntype G = { readonly  [H  in  I  as  J]: H };\ntype K = new(l: 1) => M;\nfunction n(o: P): o  is  Q {}\ndeclare const r: unique  symbol;\n",
      want: "type A = keyof (B | C);\ntype D<E> = E extends infer F ? F : never;\ntype G = { readonly [H in I as J]: H };\ntype K = new (l: 1) => M;\nfunction n(o: P): o is Q {}\ndeclare const r: unique symbol;\n",
    },

    {name: "names spelled like keywords", src: "const a = { static: 1, get: 2, case: 3, async() {} };\nclass B {\n  static;\n  get;\n  return() {}\n}\na.default;\nimport(\"c\");\n"},
    {name: "comments and breaks", src: "switch /* a */(b) {\n}\nswitch\n(b) {\n}\nexport\nconst c = 1;\n@d\nclass E {}\n"},
    {name: "signs of a mapped type", src: "type A = { -readonly [B in C]-?: D };\ntype E = { +readonly [B in C]+?: D };\n"},
    {name: "text of literals", src: "const a = `typeof  b`;\nconst c = \"return  d\";\n"},
    {name: "cast in a comment", ext: ".js", src: "function f(a) {\n  return /** @type {string} */ (a);\n}\n"},
  })
  assertFormatCases(t, map[string]any{}, []formatCase{
    {
      name: "try of one line",
      src:  "try{a()}catch(e){b()}finally{c()}\n",
      want: "try {\n  a();\n} catch (e) {\n  b();\n} finally {\n  c();\n}\n",
    },
    {
      name: "switch of one line",
      src:  "switch(x){case 1 :a();break;default :b()}\n",
      want: "switch (x) {\n  case 1:\n    a();\n    break;\n  default:\n    b();\n}\n",
    },
  })
}
