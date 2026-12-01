# Website

`website/` is the ttsc.dev site, built with Nextra. Guides live under `src/content/docs/` and posts under `src/content/blog/`. Package READMEs live in their packages.

Write each guide for one reader and one task, with the options, examples and troubleshooting that task needs. The readers are a consumer, package user, bundler user, runtime user, plugin author or maintainer.

- Place each guide by its task:
  - package use in the package's folder;
  - plugin authoring in `development/`;
  - cross-cutting tasks at the top level.
- Update the folder's `_meta.ts` when adding, renaming or moving a guide.
- Take every code example from code that runs.
