import { defineConfig } from 'tsdown'

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      'bare-tools-persona': 'src/bare-tools-persona.ts',
      'bare-limited': 'src/bare-limited.ts',
    },
    format: ['esm'],
    dts: true,
    clean: true,
    outDir: 'lib',
    external: [/^@deepseek-ai\//],
  },
  {
    entry: { client: 'src/client/index.tsx' },
    format: ['cjs'],
    platform: 'browser',
    dts: true,
    outDir: 'lib',
    external: [/^@deepseek-ai\//, /^react(?:-dom)?(?:\/.*)?$/],
    banner: { js: 'window.__ModuleLoader__.load({ id: "dsh-persona-hub", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
    footer: { js: 'return module.exports; } });' },
  },
])
