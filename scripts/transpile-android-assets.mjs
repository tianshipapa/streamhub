#!/usr/bin/env node
// 将随 Vite 复制到 Android assets 的第三方浏览器脚本降级为 ES5 语法，
// 以便 Android 4.4 (Chromium 30 WebView) 能够正常解析执行。
// 仅用于 Android 构建产物，不影响网页版 / Windows 版。
// 用法：node scripts/transpile-android-assets.mjs [wwwDir]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const presetEnv = require('@babel/preset-env');

const wwwDir = resolve(process.cwd(), process.argv[2] || 'android-native/app/src/main/assets/www');
const targets = { chrome: '30', android: '4.4' };
const files = ['js/tailwind.js', 'js/artplayer.js'];

let regeneratorSource = '';
try {
  regeneratorSource = readFileSync(require.resolve('regenerator-runtime/runtime.js'), 'utf8');
} catch (e) {
  console.warn('[android-es5] 未找到 regenerator-runtime，跳过注入');
}

for (const rel of files) {
  const file = join(wwwDir, rel);
  if (!existsSync(file)) {
    console.warn(`[android-es5] 未找到 ${file}，跳过`);
    continue;
  }
  let src = readFileSync(file, 'utf8');
  if (rel.endsWith('tailwind.js')) {
    // tailwind v3 在内部用 BigInt 计算变体位的偏移量（实际数值很小），
    // 替换为普通 number 后即可被 Babel 降级到 ES5。
    src = src.replace(/\b(\d+)n\b/g, '$1').replace(/\bBigInt\(/g, 'Number(');
  }
  const out = babel.transformSync(src, {
    filename: rel,
    sourceType: 'script',
    comments: false,
    compact: true,
    presets: [[presetEnv, { targets, modules: false, bugfixes: true }]],
  });
  if (!out || !out.code) continue;
  const prefix = regeneratorSource
    ? `/* [android-es5] transpiled for Android 4.4 */\n${regeneratorSource}\n`
    : '/* [android-es5] transpiled for Android 4.4 */\n';
  writeFileSync(file, prefix + out.code + '\n', 'utf8');
  console.log(`[android-es5] ${rel}: ${(src.length / 1024).toFixed(0)}KB -> ${((prefix.length + out.code.length) / 1024).toFixed(0)}KB`);
}
console.log('[android-es5] 完成');
