package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestNextjsRulesReadTheRouterAndTheLink verifies the Next.js rules follow the
// router that owns a file and the place a link or a script points to.
//
// The rules once reported `beforeInteractive` in the app router, a stylesheet
// of another host, a link that opens a new tab or calls an API route, and the
// `<img>` of a drawn preview image. They missed `export { Page as default }` and
// an inline script in a self-closing element, and read a project in the folder
// `/app` as an app router.
//
//  1. Give each path-bound rule one source under every router.
//  2. Give each element rule the forms it reports beside the correct ones.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX under an authored path and returns its findings.
// @evidence contracts/testing.md#independent-expectations The Next.js documentation of routers, scripts, fonts and links decides each authored row.
// @evidence contracts/testing.md#distinguishing-cases Each path-bound source runs in a page, the document, an API page and the app router, and each element form has a correct neighbor.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a Next.js installation.
func TestNextjsRulesReadTheRouterAndTheLink(t *testing.T) {
  const page, document, app = "/work/pages/index.tsx", "/work/src/pages/_document.tsx", "/work/app/page.tsx"
  script := "import Script from 'next/script'; "
  fonts := "https://fonts.googleapis.com/css2?family=A"
  for _, row := range []struct {
    rule, file, source string
    want               []string
  }{
    {"nextjs/google-font-display", app, "<link href='" + fonts + "' />; <link href='" + fonts + "&display=auto' />; <link href='" + fonts + "&display=block' />; <link href={'" + fonts + "&display=fallback'} />;", []string{"<link href='" + fonts + "' />", "<link href='" + fonts + "&display=auto' />", "<link href='" + fonts + "&display=block' />", "<link href={'" + fonts + "&display=fallback'} />"}},
    {"nextjs/google-font-display", app, "<link href='" + fonts + "&display=swap' />; <link href='" + fonts + "&display=optional' />; <a href='" + fonts + "' />; <link href='https://a.b/css' />; <link href={font} />; <link />;", nil},
    {"nextjs/google-font-preconnect", app, "<link href='https://fonts.gstatic.com' />; <link rel='preload' href='https://fonts.gstatic.com/a' />; <link rel='PreConnect' href='https://fonts.gstatic.com' />; <a href='https://fonts.gstatic.com' />;", []string{"<link href='https://fonts.gstatic.com' />", "<link rel='preload' href='https://fonts.gstatic.com/a' />"}},

    {"nextjs/inline-script-id", app, script + "<Script>{a}</Script>; <Script>b</Script>; <Script><b /></Script>; <Script dangerouslySetInnerHTML={c}></Script>; <Script dangerouslySetInnerHTML={d} />;", []string{"<Script>", "<Script>", "<Script>", "<Script dangerouslySetInnerHTML={c}>", "<Script dangerouslySetInnerHTML={d} />"}},
    {"nextjs/inline-script-id", app, script + "<Script id='a'>{b}</Script>; <Script id={c} dangerouslySetInnerHTML={d} />; <Script {...e}>{f}</Script>; <Script src='g'> {/* h */} </Script>; <Script src='i' />; <script>{j}</script>;", nil},
    {"nextjs/inline-script-id", app, "import Script from './script'; <Script>{a}</Script>;", nil},
    {"nextjs/inline-script-id", app, "import { default as Script, handleClientScriptLoad as Load } from 'next/script'; <Script>{a}</Script>; <Load>{b}</Load>;", []string{"<Script>"}},
    {"nextjs/inline-script-id", app, "import { 'default' as Script } from 'next/script'; <Script>{a}</Script>;", []string{"<Script>"}},
    {"nextjs/no-script-component-in-head", page, "import { default as Head } from 'next/head'; import { default as Script } from 'next/script'; <Head><Script /></Head>;", []string{"<Script />"}},

    {"nextjs/next-script-for-ga", app, script + "<script src='https://www.googletagmanager.com/gtag/js?id=a' />; <script src='https://www.google-analytics.com/analytics.js' />; <script dangerouslySetInnerHTML={{ __html: 'https://www.googletagmanager.com/gtm.js' }} />; <Script src='https://www.googletagmanager.com/gtag/js' />; <script src='b' />; <script dangerouslySetInnerHTML={c} />; <script dangerouslySetInnerHTML={{ __html() {} }} />;", []string{"<script src='https://www.googletagmanager.com/gtag/js?id=a' />", "<script src='https://www.google-analytics.com/analytics.js' />", "<script dangerouslySetInnerHTML={{ __html: 'https://www.googletagmanager.com/gtm.js' }} />"}},

    {"nextjs/no-assign-module-variable", page, "let module; const { a: module2 } = b; var modules; function module3() {} exports.module = 1; { const module = 2; }", []string{"module", "module"}},

    {"nextjs/no-async-client-component", app, "'use strict'; 'use client'; export default async () => {};", []string{"async () => {}"}},
    {"nextjs/no-async-client-component", app, "'use client'; const Page = async () => {}; export default Page;", []string{"Page"}},
    {"nextjs/no-async-client-component", app, "'use client'; async function Page() {} export default (Page);", []string{"Page"}},
    {"nextjs/no-async-client-component", app, "'use client'; export default (async function () {});", []string{"async function () {}"}},
    {"nextjs/no-async-client-component", app, "'use client'; export async function Page() {} const load = async () => {}; export default load;", nil},
    {"nextjs/no-async-client-component", app, "'use client'; export default async function load() {}", nil},
    {"nextjs/no-async-client-component", app, "import 'a'; 'use client'; export default async function Page() {}", nil},
    {"nextjs/no-async-client-component", app, "'use server'; export default async function Page() {}", nil},
    {"nextjs/no-async-client-component", app, "'use client'; const Page = async () => {}; export { load, Page as default };", []string{"Page"}},
    {"nextjs/no-async-client-component", app, "'use client'; const Page = async () => {}; const View = () => {}; export { Page, View as default };", nil},
    {"nextjs/no-async-client-component", app, "'use client'; const Page = async () => {}; export { Page as default } from './page';", nil},

    {"nextjs/no-before-interactive-script-outside-document", page, script + "<Script strategy='beforeInteractive' />; <Script strategy={'beforeInteractive'} />; <Script strategy='lazyOnload' />; <Script />; <script strategy='beforeInteractive' />;", []string{"<Script strategy='beforeInteractive' />", "<Script strategy={'beforeInteractive'} />"}},
    {"nextjs/no-before-interactive-script-outside-document", document, script + "<Script strategy='beforeInteractive' />;", nil},
    {"nextjs/no-before-interactive-script-outside-document", app, script + "<Script strategy='beforeInteractive' />;", nil},
    {"nextjs/no-before-interactive-script-outside-document", "/work/components/a.tsx", script + "<Script strategy='beforeInteractive' />;", []string{"<Script strategy='beforeInteractive' />"}},

    {"nextjs/no-css-tags", page, "<link rel='stylesheet' href='/a.css' />; <link rel='StyleSheet' href='b.css' />; <link rel='stylesheet' href='https://a.b/c.css' />; <link rel='stylesheet' href='//a.b/c.css' />; <link rel='stylesheet' href={c} />; <link rel='icon' href='/d.ico' />; <a rel='stylesheet' href='/e.css' />;", []string{"<link rel='stylesheet' href='/a.css' />", "<link rel='StyleSheet' href='b.css' />"}},

    {"nextjs/no-document-import-in-page", page, "import Document from 'next/document';", []string{"import Document from 'next/document';"}},
    {"nextjs/no-document-import-in-page", document, "import Document from 'next/document';", nil},
    {"nextjs/no-document-import-in-page", "/work/lib/a.tsx", "import Document from 'next/document';", nil},

    {"nextjs/no-duplicate-head", document, "import { Head as H, Html } from 'next/document'; <Html><H /><H>a</H><Head /><H /></Html>;", []string{"<H>", "<H />"}},
    {"nextjs/no-duplicate-head", document, "import Head from 'next/head'; <><Head /><Head /></>;", nil},
    {"nextjs/no-duplicate-head", page, "import { Head } from 'next/document'; <><Head /><Head /></>;", nil},

    {"nextjs/no-head-element", page, "<head />; <head>a</head>; <Head />; <header />;", []string{"<head />", "<head>"}},
    {"nextjs/no-head-element", app, "<head />;", nil},

    {"nextjs/no-head-import-in-document", document, "import Head from 'next/head'; import { Html } from 'next/document';", []string{"import Head from 'next/head';"}},
    {"nextjs/no-head-import-in-document", page, "import Head from 'next/head';", nil},

    {"nextjs/no-html-link-for-pages", page, "<a href='/a'>b</a>; <a href={'/a?b=c#d'} />; <a href='/' target='_self' />;", []string{"<a href='/a'>", "<a href={'/a?b=c#d'} />", "<a href='/' target='_self' />"}},
    {"nextjs/no-html-link-for-pages", page, "<a href='/a' target='_blank' />; <a href='/a' download />; <a href='/a' download='b' />; <a href='/a.pdf' />; <a href='//a/b' />; <a href='https://a/b' />; <a href='#c' />; <a href={d} />; <Link href='/a' />; <a />;", nil},
    {"nextjs/no-html-link-for-pages", page, "<a href='/api/logout' />; <a href='/api' />; <a href='/api?a=b' />; <a href='/apiary' />; <a href='/docs/api' />;", []string{"<a href='/apiary' />", "<a href='/docs/api' />"}},

    {"nextjs/no-img-element", page, "<img />; <a><img src='b'></img></a>; <picture><source /><img /></picture>; <picture><b><img /></b></picture>; <Image />;", []string{"<img />", "<img src='b'>"}},
    {"nextjs/no-img-element", "/work/app/opengraph-image.tsx", "<img />;", nil},
    {"nextjs/no-img-element", "/work/src/app/blog/twitter-image2.tsx", "<img />;", nil},
    {"nextjs/no-img-element", "/work/app/icon.tsx", "<img />;", nil},
    {"nextjs/no-img-element", "/work/app/apple-icon.js", "<img />;", nil},
    {"nextjs/no-img-element", "/work/components/icon.tsx", "<img />;", []string{"<img />"}},
    {"nextjs/no-img-element", "/work/app/icons.tsx", "<img />;", []string{"<img />"}},

    {"nextjs/no-page-custom-font", page, "<link href='" + fonts + "' />; <link href='https://a.b/css' />; <a href='" + fonts + "' />;", []string{"<link href='" + fonts + "' />"}},
    {"nextjs/no-page-custom-font", document, "<link href='" + fonts + "' />;", nil},
    {"nextjs/no-page-custom-font", app, "<link href='" + fonts + "' />;", nil},

    {"nextjs/no-script-component-in-head", page, script + "import H from 'next/head'; <H><Script /><b><Script>c</Script></b><script /></H>; <Script />; <b><Script /></b>;", []string{"<Script />", "<Script>"}},
    {"nextjs/no-script-component-in-head", document, script + "import { Head } from 'next/document'; <Head><Script /></Head>;", nil},

    {"nextjs/no-styled-jsx-in-document", document, "<style jsx>{a}</style>; <style jsx={true} />; <style>{b}</style>; <b jsx />;", []string{"<style jsx>", "<style jsx={true} />"}},
    {"nextjs/no-styled-jsx-in-document", page, "<style jsx>{a}</style>;", nil},

    {"nextjs/no-sync-scripts", page, "<script src='a' />; <script src='b'></script>; <script src='c' type='module' />;", []string{"<script src='a' />", "<script src='b'>", "<script src='c' type='module' />"}},
    {"nextjs/no-sync-scripts", page, "<script async src='a' />; <script defer src='b' />; <script src='c' {...d} />; <script src={e} />; <script>f</script>; <Script src='g' />;", nil},

    {"nextjs/no-title-in-document-head", document, "import { Head } from 'next/document'; <Head><title>a</title><b><title /></b></Head>; <title />;", []string{"<title>", "<title />"}},
    {"nextjs/no-title-in-document-head", page, "import { Head } from 'next/document'; <Head><title>a</title></Head>;", nil},
    {"nextjs/no-title-in-document-head", document, "import Head from 'next/head'; <Head><title>a</title></Head>;", nil},

    {"nextjs/no-typos", page, "export function getStaticProp() {} export const getStaticPath = 1; export async function getServersideProps() {} export function getStaticProps() {} export const getStaticPaths = 1; export function getServerSideProps() {} export function getstaticprops() {} export function other() {} function getStaticProp2() {} const getStaticPropz = 1;", []string{"getStaticProp", "getStaticPath", "getServersideProps"}},
    {"nextjs/no-typos", "/work/pages/api/a.ts", "export function getStaticProp() {}", nil},
    {"nextjs/no-typos", app, "export function getStaticProp() {}", nil},

    {"nextjs/no-unwanted-polyfillio", page, script + "<script src='https://polyfill.io/v3/a.js' />; <Script src='https://cdn.polyfill.io/a.js' />; <script src='https://polyfill-fastly.io/a.js' />; <script src='https://a.b/polyfill.js' />; <img src='https://polyfill.io/a' />;", []string{"<script src='https://polyfill.io/v3/a.js' />", "<Script src='https://cdn.polyfill.io/a.js' />", "<script src='https://polyfill-fastly.io/a.js' />"}},

    // A page stays a page when the project itself is kept in such a folder.
    {"nextjs/no-head-element", "/srv/app/pages/index.tsx", "<head />;", []string{"<head />"}},
    {"nextjs/no-head-element", "/SRV/App/src/app/page.tsx", "<head />;", nil},
    {"nextjs/no-head-element", "/srv/application/a.tsx", "<head />;", []string{"<head />"}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    engine.SetCurrentDirectory("/srv/app/")
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, row.file, row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s in %s on %q reports %q, want %q", row.rule, row.file, row.source, got, row.want)
    }
  }

  // The project folder ends with a whole segment and ignores its letter case.
  for _, row := range []struct {
    directory, file string
    want            int
  }{
    {"/srv/app/", "/SRV/app/pages/index.tsx", 1},
    {"/srv/a", "/srv/app/page.tsx", 0},
  } {
    engine, err := newRuleSnapshotEngine("nextjs/no-head-element", nil)
    if err != nil {
      t.Fatal(err)
    }
    engine.SetCurrentDirectory(row.directory)
    if got := len(engine.Run([]*shimast.SourceFile{parseTSXFile(t, row.file, "<head />;")}, nil)); got != row.want {
      t.Errorf("no-head-element for %s in the project %s reports %d times, want %d", row.file, row.directory, got, row.want)
    }
  }
}
