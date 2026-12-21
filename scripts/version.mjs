#!/usr/bin/env node
/**
 * 版本号工具：
 *   node scripts/version.mjs resolve   # 计算本次构建版本号（CI 中写入 $GITHUB_OUTPUT）
 *   node scripts/version.mjs apply 1.2.3   # 把版本号写入 package.json 与 Android build.gradle
 *
 * 规则：
 *   - 推送 tag v*：直接使用 tag 上的版本号，并触发 Release。
 *   - 手动触发（workflow_dispatch）：可用 INPUT_VERSION 指定版本；否则在“最新 v* 标签”基础上
 *     按 INPUT_BUMP（patch/minor/major/none）递增。仓库还没有任何 v* 标签时，首次使用
 *     package.json 中的当前版本（1.0.0），不额外递增。
 *   - push 到 main / PR：仅用当前版本构建产物，不递增、不发布 Release。
 *   - Android versionCode = major * 10000 + minor * 100 + patch（保证单调递增）。
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const GRADLE_PATH = path.join(ROOT, 'android-native', 'app', 'build.gradle');

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function fail(message) {
  console.error(`[version] ${message}`);
  process.exit(1);
}

function parseSemver(value) {
  const m = SEMVER_RE.exec(String(value ?? '').trim().replace(/^v/i, ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function formatSemver(v) {
  return `${v.major}.${v.minor}.${v.patch}`;
}

function compareSemver(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function latestTagVersion() {
  let output = '';
  try {
    output = execFileSync('git', ['tag', '--list', 'v*'], { cwd: ROOT, encoding: 'utf8' });
  } catch {
    return null;
  }
  const versions = output
    .split(/\r?\n/)
    .map((line) => parseSemver(line.trim()))
    .filter(Boolean)
    .sort(compareSemver);
  return versions.length ? versions[versions.length - 1] : null;
}

function bumpVersion(base, type) {
  switch (type) {
    case 'major':
      return { major: base.major + 1, minor: 0, patch: 0 };
    case 'minor':
      return { major: base.major, minor: base.minor + 1, patch: 0 };
    case 'patch':
      return { major: base.major, minor: base.minor, patch: base.patch + 1 };
    case 'none':
      return { ...base };
    default:
      fail(`不支持的递增方式: ${type}（可选 patch / minor / major / none）`);
  }
}

function toVersionCode(v) {
  return v.major * 10000 + v.minor * 100 + v.patch;
}

function resolve() {
  const eventName = process.env.EVENT_NAME || '';
  const ref = process.env.REF || '';
  const inputBump = (process.env.INPUT_BUMP || 'patch').trim().toLowerCase();
  const inputVersion = (process.env.INPUT_VERSION || '').trim();
  const inputRelease = (process.env.INPUT_RELEASE || '').trim().toLowerCase();

  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
  const pkgVersion = parseSemver(pkg.version) || { major: 1, minor: 0, patch: 0 };
  const latest = latestTagVersion();

  let version;
  let release = false;
  let source;

  if (ref.startsWith('refs/tags/v')) {
    version = parseSemver(ref.slice('refs/tags/v'.length));
    if (!version) fail(`无法解析 tag 版本号: ${ref}`);
    release = true;
    source = 'tag';
  } else if (eventName === 'workflow_dispatch') {
    if (inputVersion) {
      version = parseSemver(inputVersion);
      if (!version) fail(`指定的版本号不合法: ${inputVersion}（需为 x.y.z 形式）`);
      source = 'input';
    } else if (latest) {
      version = bumpVersion(latest, inputBump);
      source = `bump:${inputBump}`;
    } else {
      // 仓库尚无任何 v* 标签：首个版本直接使用 package.json 当前版本（1.0.0）
      version = { ...pkgVersion };
      source = 'first-release';
    }
    release = inputRelease === 'true' || inputRelease === '1';
  } else {
    // push main / pull_request：仅构建当前版本，不递增、不发布
    version = latest || pkgVersion;
    source = 'current';
  }

  const versionName = formatSemver(version);
  const versionCode = toVersionCode(version);
  const tag = `v${versionName}`;
  const outputs = {
    version: versionName,
    version_code: String(versionCode),
    tag,
    release: release ? 'true' : 'false',
  };

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n') + '\n',
    );
  }

  console.log(
    `[version] ${versionName} (${tag}), versionCode=${versionCode}, source=${source}, release=${outputs.release}`,
  );
}

function apply(versionArg) {
  const version = parseSemver(versionArg);
  if (!version) fail(`用法: node scripts/version.mjs apply <x.y.z>（收到: ${versionArg ?? ''}）`);
  const versionName = formatSemver(version);
  const versionCode = toVersionCode(version);

  const pkgText = readFileSync(PKG_PATH, 'utf8');
  const pkgNext = pkgText.replace(/("version"\s*:\s*")[^"]*(")/, `$1${versionName}$2`);
  if (pkgNext === pkgText && JSON.parse(pkgText).version !== versionName) {
    fail('package.json 中未找到可替换的 version 字段');
  }
  writeFileSync(PKG_PATH, pkgNext, 'utf8');

  const gradleText = readFileSync(GRADLE_PATH, 'utf8');
  let gradleNext = gradleText.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradleNext = gradleNext.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
  if (gradleNext === gradleText) fail('build.gradle 中未找到 versionCode / versionName 字段');
  writeFileSync(GRADLE_PATH, gradleNext, 'utf8');

  console.log(`[version] 已写入 package.json 与 android-native/app/build.gradle: ${versionName} (${versionCode})`);
}

const [command, arg] = process.argv.slice(2);
if (command === 'resolve') {
  resolve();
} else if (command === 'apply') {
  apply(arg);
} else {
  fail('用法: node scripts/version.mjs <resolve|apply> [version]');
}
