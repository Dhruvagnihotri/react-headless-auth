import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

/**
 * One build for all entries, with code splitting, so `.`, `./core` and
 * `./native` share one copy of each class: `AuthClient` imported from `.`
 * and from `./core` is the same constructor (instanceof works across them),
 * and per-module state exists once.
 *
 * 'use client' must appear on the React entry only. Before 1.3.0 a global
 * banner put it on every entry, so `./core` could not be imported from a
 * React Server Component or a route handler. The directive now lives in
 * src/index.ts itself; esbuild keeps it at the top of the ESM entry, and
 * the post-build step below moves it into the CJS entry's directive
 * prologue (the CJS transform otherwise emits helpers before it, which
 * turns it into a plain string expression). Shared chunks carry no
 * directive.
 */
const CLIENT_ENTRIES = ['dist/index.js', 'dist/index.mjs'];

function hoistUseClient(file: string): void {
  const code = readFileSync(file, 'utf8');
  const newline = code.indexOf('\n');
  const firstLine = newline === -1 ? code : code.slice(0, newline);
  const rest = newline === -1 ? '' : code.slice(newline);
  // Only the first line is touched (the CJS helpers and the directive
  // both land there), so a 'use client' inside a doc comment elsewhere is
  // never altered, and source maps stay aligned for every other line.
  const directive = /(["'])use client\1;?/;
  if (!directive.test(firstLine)) {
    throw new Error(`[tsup] expected a 'use client' directive on the first line of ${file}`);
  }
  writeFileSync(file, `"use client";${firstLine.replace(directive, '')}${rest}`);
}

export default defineConfig({
  // Entry names must match the paths in package.json "exports":
  // ./core -> dist/core/index.*, ./native -> dist/adapters/native.*.
  entry: {
    index: 'src/index.ts',
    'core/index': 'src/core/index.ts',
    'adapters/native': 'src/adapters/native.ts',
  },
  format: ['cjs', 'esm'],
  dts: true,
  splitting: true,
  sourcemap: true,
  clean: true,
  treeshake: false,
  external: ['react', 'react-dom'],
  minify: false,
  async onSuccess() {
    for (const file of CLIENT_ENTRIES) hoistUseClient(file);
  },
});
