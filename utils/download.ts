import { fetchViaProxy } from './api';

export type DownloadKind = 'apk' | 'windows' | 'web';

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface ReleaseInfo {
  tag: string;
  name: string;
  html_url: string;
  published_at: string;
  assets: ReleaseAsset[];
  /** 是否为 API 不可用时的离线兜底清单 */
  fallback?: boolean;
}

export interface SpeedTestResult {
  prefix: string;
  label: string;
  latencyMs: number | null;
  /** 是否通过内容校验（无 CORS 的前缀仅做连通性计时） */
  verified: boolean;
}

export const RELEASE_API_URL = 'https://api.github.com/repos/wokaotianshi123/streamhub/releases/latest';
export const RELEASE_PAGE_URL = 'https://github.com/wokaotianshi123/streamhub/releases/latest';

/** 实测可用的 5 个 GitHub 加速下载前缀（统一拼接格式：前缀 + 完整 https://github.com/...） */
export const GITHUB_ACCEL_PREFIXES = [
  { url: 'https://ghproxy.net/', label: 'ghproxy.net' },
  { url: 'https://ghproxy.xyz/', label: 'ghproxy.xyz' },
  { url: 'https://cfkua.wokaotianshi.eu.org/', label: 'cfkua' },
  { url: 'https://ghproxy.vip/', label: 'ghproxy.vip' },
  { url: 'https://ghproxy.link/', label: 'ghproxy.link' }
];

/** GitHub Release API 不可用时的离线兜底（已核验过的 v1.0.6 资产） */
const FALLBACK_RELEASE: ReleaseInfo = {
  tag: 'v1.0.6',
  name: 'StreamHub v1.0.6',
  html_url: 'https://github.com/wokaotianshi123/streamhub/releases/tag/v1.0.6',
  published_at: '2026-12-28T08:53:26Z',
  fallback: true,
  assets: [
    { name: 'StreamHub-android-4.x-1.0.6-release.apk', size: 821048, browser_download_url: 'https://github.com/wokaotianshi123/streamhub/releases/download/v1.0.6/StreamHub-android-4.x-1.0.6-release.apk' },
    { name: 'StreamHub.Setup.1.0.6.exe', size: 135171275, browser_download_url: 'https://github.com/wokaotianshi123/streamhub/releases/download/v1.0.6/StreamHub.Setup.1.0.6.exe' },
    { name: 'StreamHub-web-1.0.6.zip', size: 634506, browser_download_url: 'https://github.com/wokaotianshi123/streamhub/releases/download/v1.0.6/StreamHub-web-1.0.6.zip' },
    { name: 'StreamHub-single-1.0.6.html', size: 302201, browser_download_url: 'https://github.com/wokaotianshi123/streamhub/releases/download/v1.0.6/StreamHub-single-1.0.6.html' },
    { name: 'latest.yml', size: 347, browser_download_url: 'https://github.com/wokaotianshi123/streamhub/releases/download/v1.0.6/latest.yml' }
  ]
};

let cachedRelease: { info: ReleaseInfo; expiresAt: number } | null = null;

export const formatBytes = (bytes: number): string => {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** 从最新 Release 解析下载资产，带 10 分钟缓存与离线兜底 */
export const fetchLatestRelease = async (force = false, signal?: AbortSignal): Promise<ReleaseInfo> => {
  if (!force && cachedRelease && cachedRelease.expiresAt > Date.now()) {
    return cachedRelease.info;
  }
  try {
    const text = await fetchViaProxy(RELEASE_API_URL, signal);
    const json = JSON.parse(text);
    if (!json || !Array.isArray(json.assets)) throw new Error('Invalid release payload');
    const info: ReleaseInfo = {
      tag: json.tag_name || 'latest',
      name: json.name || json.tag_name || 'StreamHub Latest',
      html_url: json.html_url || RELEASE_PAGE_URL,
      published_at: json.published_at || '',
      assets: json.assets
        .filter((a: any) => a && a.name && a.browser_download_url)
        .map((a: any) => ({ name: a.name, size: a.size || 0, browser_download_url: a.browser_download_url }))
    };
    if (info.assets.length === 0) throw new Error('No release assets');
    cachedRelease = { info, expiresAt: Date.now() + 10 * 60 * 1000 };
    return info;
  } catch (e) {
    if (signal?.aborted) throw e;
    return FALLBACK_RELEASE;
  }
};

/** 按类型选择对应资产 */
export const pickReleaseAsset = (release: ReleaseInfo, kind: DownloadKind): ReleaseAsset | null => {
  const assets = release.assets || [];
  if (kind === 'apk') return assets.find(a => /\.apk$/i.test(a.name)) || null;
  if (kind === 'windows') return assets.find(a => /\.(exe|msi)$/i.test(a.name)) || null;
  // 本地 Web 版：优先含 web 字样的 zip，其次任意 zip，最后单文件 html
  return assets.find(a => /\.zip$/i.test(a.name) && /web/i.test(a.name))
    || assets.find(a => /\.zip$/i.test(a.name))
    || assets.find(a => /\.html$/i.test(a.name) && !/latest/i.test(a.name))
    || null;
};

/** 选一个小文件作为加速前缀测速探针，避免探测时下载大安装包 */
export const pickProbeUrl = (release: ReleaseInfo, asset: ReleaseAsset): string => {
  const small = release.assets.find(a => /^latest\.yml$/i.test(a.name) || /\.yml$/i.test(a.name));
  return small ? small.browser_download_url : asset.browser_download_url;
};

/** 拼接加速下载地址 */
export const buildAccelDownloadUrl = (prefix: string, targetUrl: string): string =>
  `${prefix.replace(/\/+$/, '')}/${targetUrl}`;

/**
 * 轮流测试 5 个加速前缀，选出适合当前网络最快的一个。
 * 优先以 CORS 模式读取 latest.yml 校验真实内容；无 CORS 的加速站回退 no-cors 连通性计时。
 */
export const testAccelPrefixes = async (
  probeUrl: string,
  onProgress: (results: SpeedTestResult[]) => void,
  signal?: AbortSignal
): Promise<SpeedTestResult[]> => {
  const results: SpeedTestResult[] = [];
  for (const item of GITHUB_ACCEL_PREFIXES) {
    if (signal?.aborted) break;
    const url = buildAccelDownloadUrl(item.url, probeUrl);
    const started = Date.now();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const onAbort = () => controller?.abort();
    if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller?.abort(), 3500);

    let latencyMs: number | null = null;
    let verified = false;
    try {
      // 1) 尝试读取内容确认前缀确实返回目标文件
      const res = await fetch(url, { mode: 'cors', cache: 'no-store', signal: controller?.signal });
      if (res.ok) {
        const text = await res.text();
        if (text && (text.includes('version:') || text.length > 50)) {
          latencyMs = Date.now() - started;
          verified = true;
        }
      }
    } catch (e) {
      // 多数加速站不开放 CORS，但浏览器直接下载不受 CORS 限制，继续做连通性测速
      if (!signal?.aborted) {
        try {
          await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: controller?.signal });
          latencyMs = Date.now() - started;
          verified = false;
        } catch (e2) {
          // 该前缀不可用
        }
      }
    } finally {
      clearTimeout(timer);
      if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
    }

    results.push({ prefix: item.url, label: item.label, latencyMs, verified });
    onProgress([...results]);
  }
  return results;
};

/** 从测速结果中挑选最快可用前缀；全部不可用时返回 null（可回退 GitHub 原地址） */
export const pickFastestPrefix = (results: SpeedTestResult[]): SpeedTestResult | null => {
  const usable = results.filter(r => typeof r.latencyMs === 'number' && r.latencyMs !== null);
  if (usable.length === 0) return null;
  return [...usable].sort((a, b) => (a.latencyMs || 0) - (b.latencyMs || 0))[0];
};
