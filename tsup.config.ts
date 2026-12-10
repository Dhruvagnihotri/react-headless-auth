import { defineConfig } from 'tsup';

export default defineConfig({
  // Entry names must match the paths in package.json "exports":
  // ./core -> dist/core/index.*, ./native -> dist/adapters/native.*.
  // Before 1.3.0 the core entry was emitted as dist/core.* and no native
  // entry existed, so both subpath imports failed to resolve.
  entry: {
    index: 'src/index.ts',
    'core/index': 'src/core/index.ts',
    'adapters/native': 'src/adapters/native.ts',
  },
  format: ['cjs', 'esm'],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  treeshake: false,
  external: ['react', 'react-dom'],
  minify: false,
  banner: {
    js: "'use client';",
  },
});
