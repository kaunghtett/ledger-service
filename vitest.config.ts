import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC, because Nest's dependency injection needs the decorator metadata that esbuild drops.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: 'test/global-setup.ts',
    testTimeout: 20_000,
    // The files share one database, and some tests lock or check whole tables.
    fileParallelism: false,
  },
});
