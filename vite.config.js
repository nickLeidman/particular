import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';
import glsl from 'vite-plugin-glsl';

const SRC_ROOT = path.resolve('src');
const OUT_ROOT = path.resolve('dist/lib');

function addDtsExtensions(filePath, content) {
  const srcDir = path.dirname(path.resolve(SRC_ROOT, path.relative(OUT_ROOT, filePath)));
  const rewritten = content.replace(/(from\s+['"]|import\(\s*['"])(\.\.?\/[^'"]+)(['"])/g, (match, prefix, specifier, quote) => {
    if (/\.(?:[cm]?js|json)$/.test(specifier)) return match;
    const resolved = path.resolve(srcDir, specifier);
    const suffix = fs.existsSync(path.join(resolved, 'index.ts')) ? '/index.js' : '.js';
    return `${prefix}${specifier}${suffix}${quote}`;
  });
  return { filePath, content: rewritten };
}

export default defineConfig({
  plugins: [
    glsl({ minify: true }),
    dts({
      tsconfigPath: './tsconfig.json',
      exclude: ['src/effects/downsampleBlur/**', 'src/effects/bloom/bloom.tsx', 'src/noise/noise.ts'],
      beforeWriteFile: addDtsExtensions,
    }),
  ],
  build: {
    target: 'es2020',
    lib: {
      entry: 'src/index.ts',
      name: 'particular',
      fileName: 'index',
      formats: ['es'],
    },
    rollupOptions: {
      output: {
        preserveModules: true,
        preserveModulesRoot: 'src',
        entryFileNames: '[name].js',
      },
    },
    outDir: 'dist/lib',
    emptyOutDir: true,
  },
});
