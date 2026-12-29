package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestStorybookRulesReadTheMetaAndItsStories verifies the Storybook rules find
// the meta, the stories and the play context in every form a file can write.
//
// A play function passes its context from inside a step, whose function has no
// parameter, and Storybook derives the name `Step 2` from the export `Step2`.
// The rules once reported the first, missed the second and took the names of
// `export type { … }` for stories.
//
//  1. Give each rule the forms it reports beside the correct ones.
//  2. Write the meta behind a name, parentheses and type assertions.
//  3. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations Storybook's Component Story Format, with its examples of derived names, decides each authored row.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside one that differs in a name, a wrapper or the function around it.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a Storybook installation.
func TestStorybookRulesReadTheMetaAndItsStories(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"context-in-play-function", "const A = { play: async (context) => { await B.play(context); await B.play!({ ...context, a: 1 }); await B.play((context)); } };", nil},
    // The type documentation states these two: the context stays the same value
    // inside a step and under another name, and upstream reports both.
    {"context-in-play-function", "const A = { play: async (context) => { await step('a', async () => { await B.play(context); }); } };", nil},
    {"context-in-play-function", "const A = { play: async ({ context }) => B.play(context) }; const C = { play: async ({ canvas, ...rest }) => B.play(rest) }; const D = { play: ({ context: story }) => B.play(story) };", nil},
    {"context-in-play-function", "const A = { play: async (context) => { B.play(); B.play(other); B.play({ context }); B.play({ ...other }); } };", []string{"B.play()", "B.play(other)", "B.play({ context })", "B.play({ ...other })"}},
    // A name that no enclosing function binds to the context is not the context.
    {"context-in-play-function", "const A = { play: ({ context: story }) => B.play(context) }; const C = { play: ({ canvas }) => B.play(canvas) }; B.play(context); B.run();", []string{"B.play(context)", "B.play(canvas)", "B.play(context)"}},

    {"no-redundant-story-name", "export const Step2 = { name: 'Step 2' }; export const HTMLPage = { name: `HTML Page` }; export const someName1234 = { name: 'Some Name 1234' }; export const some_custom_NAME = { storyName: 'Some Custom NAME' }; export const AButton = { name: ('A Button'), args: 1 }; export const Step2b = { name: 'Step 2 B' };", []string{"name: 'Step 2'", "name: `HTML Page`", "name: 'Some Name 1234'", "storyName: 'Some Custom NAME'", "name: ('A Button'),", "name: 'Step 2 B'"}},
    {"no-redundant-story-name", "export const Step2 = { name: 'Step2' }; export const HTMLPage = { name: 'HTMLPage' }; export const One = { name: 'Two' }; export const Three = { title: 'Three' }; const Four = { name: 'Four' }; export const Five = run({ name: 'Five' });", nil},
    // Storybook sets a capital with a small letter behind it apart from whatever stands before.
    {"no-redundant-story-name", "export const $Foo = { name: '$ Foo' }; export const $Bar = { name: '$Bar' }; export const a$Baz = { name: 'A$ Baz' }; export const $qux = { name: '$qux' }; export const AAAaaaAAAaaa = { name: 'AA Aaaa AA Aaaa' };", []string{"name: '$ Foo'", "name: 'A$ Baz'", "name: '$qux'", "name: 'AA Aaaa AA Aaaa'"}},
    {"no-redundant-story-name", "export const One = {}; One.storyName = 'One'; One.name = 'One'; One.storyName = 'Two'; Two.storyName = 'Two'; { One.storyName = 'One'; }", []string{"One.storyName = 'One';"}},

    {"no-redundant-story-name", "export const One = { name: 'One' } satisfies Story; export const Two = { name: 'Other' } satisfies Story;", []string{"name: 'One'"}},

    {"csf-component", "const meta = { title: 'a' }; export default meta satisfies Meta;", []string{"export default meta satisfies Meta;"}},
    {"csf-component", "const meta = { title: 'a' }; export { meta as default };", []string{"export { meta as default };"}},
    // This `meta` belongs to the other module.
    {"csf-component", "const meta = { title: 'a' }; export { meta as default } from './meta';", nil},
    {"csf-component", "export default { title: 'a' };", []string{"export default { title: 'a' };"}},
    {"csf-component", "export default { component };", nil},
    {"csf-component", "const meta = (<Meta>{ title: 'a' }); export default meta;", []string{"export default meta;"}},
    {"csf-component", "export default { title: 'a' } as Meta;", []string{"export default { title: 'a' } as Meta;"}},
    {"csf-component", "export default run({ title: 'a' });", nil},
    {"meta-satisfies-type", "const meta = { a: 1 } as Meta; export default meta;", []string{"{ a: 1 }"}},
    {"meta-satisfies-type", "const meta = ({ a: 1 } satisfies Meta) as Meta; export default meta;", nil},
    {"meta-satisfies-type", "const meta = { a: 1 }; export default meta satisfies Meta;", nil},

    {"meta-inline-properties", "export default { title: 'X' as const, args: {} satisfies Args };", nil},
    {"meta-inline-properties", "export default { title: name as const, args: base satisfies Args };", []string{"title: name as const", "args: base satisfies Args"}},
    {"meta-inline-properties", "export default { title: name, args: base };", []string{"title: name", "args: base"}},
    {"meta-inline-properties", "export default { title, args };", []string{"title", "args"}},
    {"meta-inline-properties", "export default { title: `a`, args: ({ b }), component: C };", nil},

    {"default-exports", "import a from 'a'; export const One = {};", []string{"export const One = {};"}},
    {"default-exports", "const meta = {}; export { meta as default };", nil},
    {"default-exports", "export default function () {}", nil},
    {"default-exports", "import { storiesOf as of } from '@storybook/react'; of('a');", nil},
    {"default-exports", "import { storiesOf } from './stories'; storiesOf('a');", []string{"storiesOf('a');"}},
    {"default-exports", "const meta = preview.meta({}); export const One = meta.story();", nil},

    {"story-exports", "export default {}; export const One = {};", nil},
    {"story-exports", "export default {}; export function One() {}", nil},
    {"story-exports", "const One = {}; export default {}; export { One };", nil},
    {"story-exports", "export default {}; export const _one = {};", nil},
    {"story-exports", "export default {}; export { Two } from './two';", nil},
    // Only the other module tells what these export.
    {"story-exports", "export default {}; export * from './a';", nil},
    {"story-exports", "export default {}; export type * from './a';", []string{"export default {};"}},
    {"story-exports", "export default {}; export const { One } = stories;", nil},
    // A type is no value, so it is no story, which upstream does not tell apart.
    {"story-exports", "export default {}; export const __namedExportsOrder = []; export type { Three };", []string{"export default {};"}},
    {"story-exports", "export default { excludeStories: ['One', /^T/] }; export const One = {}; export const Two = {};", []string{"export default { excludeStories: ['One', /^T/] };"}},

    {"prefer-pascal-case", "export const One1 = {}; export const one = {}; export const One_two = {}; export const _three = {}; const four = {}; export { four, four as Five, type six }; export type { seven };", []string{"one"}},

    {"no-stories-of", "import { storiesOf } from '@storybook/vue3'; import { storiesOf as of } from '@storybook/html'; import { storiesOf as other } from './stories'; import { a as storiesOf2 } from '@storybook/react';", []string{"storiesOf", "storiesOf"}},

    {"use-storybook-expect", "expect(a).toBe(1); b.expect(a);", []string{"expect"}},
    {"use-storybook-expect", "import { expect } from 'storybook/test'; expect(a).toBe(1);", nil},
    {"use-storybook-expect", "import { expect } from 'vitest'; expect(a).toBe(1);", []string{"expect"}},
  } {
    engine, err := newRuleSnapshotEngine("storybook/"+row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/button.stories.ts", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
