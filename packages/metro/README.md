# `@ttsc/metro`

![banner of @ttsc/metro](https://ttsc.dev/og.jpg)

[![GitHub license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/samchon/ttsc/blob/master/LICENSE) [![NPM Version](https://img.shields.io/npm/v/@ttsc/metro.svg)](https://www.npmjs.com/package/@ttsc/metro) [![NPM Downloads](https://img.shields.io/npm/dm/@ttsc/metro.svg)](https://www.npmjs.com/package/@ttsc/metro) [![Build Status](https://github.com/samchon/ttsc/workflows/test/badge.svg)](https://github.com/samchon/ttsc/actions?query=workflow%3Atest) [![Guide Documents](https://img.shields.io/badge/Guide-Documents-forestgreen)](https://ttsc.dev/docs) [![Discord Badge](https://img.shields.io/badge/discord-samchon-d91965?style=flat&labelColor=5866f2&logo=discord&logoColor=white&link=https://discord.gg/E94XhzrUCZ)](https://discord.gg/E94XhzrUCZ)

Metro (React Native / Expo) adapter for `ttsc` plugins.

Use it when React Native or Expo builds the project and it needs `ttsc` plugins. Metro strips TypeScript types with Babel and runs no TypeScript transformer. `@ttsc/metro` runs the `ttsc` plugins on each TypeScript file and hands the result to the Babel transformer you already use.

## Setup

Install the adapter with `ttsc` and TypeScript:

```bash
npm install -D ttsc typescript @ttsc/metro
```

Wrap your Metro config with `withTtsc`:

```js
// metro.config.js
const { getDefaultConfig } = require("expo/metro-config");
const { withTtsc } = require("@ttsc/metro");

module.exports = withTtsc(getDefaultConfig(__dirname));
```

Without Expo, take `getDefaultConfig` from `@react-native/metro-config`.

The adapter reads the plugins from the nearest `tsconfig.json`.

The [Metro guide](https://ttsc.dev/docs/setup/metro) covers the options, other Babel transformers, source maps and cache invalidation.

## Sponsors

[![Sponsors](https://raw.githubusercontent.com/samchon/sponsor-images/refs/heads/master/public/circle.svg)](https://github.com/sponsors/samchon)

Thanks for your support.

Your [donation](https://github.com/sponsors/samchon) encourages `ttsc` development.

## References

Inspired by [`@elliots/metro-transformer-typical`](https://github.com/elliots/typical/tree/main/packages/metro-transformer).
