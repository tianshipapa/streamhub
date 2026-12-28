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
  { url: 'https://fastgit.cc/', label: 'fastgit.cc' },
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

export interface DirectDownloadResult {
  ok: boolean;
  channel: 'native-android' | 'native-electron' | 'blob' | 'none';
  message: string;
}

export interface DownloadProgressDetail {
  received: number;
  total: number;
  speed?: number;
}

export const formatSpeed = (bytesPerSec?: number): string => {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
};

/** Electron 原生下载：订阅主进程推送的实时进度与完成/取消事件 */
const downloadViaElectron = (
  url: string,
  filename: string,
  w: any,
  onProgress?: (percent: number, detail?: DownloadProgressDetail) => void,
  signal?: AbortSignal
): Promise<DirectDownloadResult> => new Promise((resolve) => {
  let downloadId: string | null = null;
  let settled = false;
  let unsubscribe: (() => void) | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelTimer: ReturnType<typeof setTimeout> | null = null;
  const earlyEvents: any[] = [];

  const clearTimers = () => {
    if (stallTimer) clearTimeout(stallTimer);
    if (cancelTimer) clearTimeout(cancelTimer);
  };

  const finish = (result: DirectDownloadResult) => {
    if (settled) return;
    settled = true;
    clearTimers();
    if (unsubscribe) { try { unsubscribe(); } catch (e) {} }
    if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
    resolve(result);
  };

  const armStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      finish({ ok: true, channel: 'native-electron', message: '下载正在系统后台继续，可稍后在「下载」目录查看文件。' });
    }, 120000);
  };

  const handleProgressEvent = (data: any) => {
    if (!data || !downloadId || data.downloadId !== downloadId) return;
    const received = Number(data.received || 0);
    const total = Number(data.total || 0);
    const percent = typeof data.percent === 'number'
      ? data.percent
      : (total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0);

    if (data.state === 'completed') {
      if (onProgress) onProgress(100, { received: received || total, total: total || received });
      finish({ ok: true, channel: 'native-electron', message: '下载完成，文件已保存到系统「下载」目录。' });
      return;
    }
    if (data.state === 'cancelled') {
      finish({ ok: false, channel: 'native-electron', message: signal?.aborted ? '已取消直接下载' : '下载已取消或中断。' });
      return;
    }
    if (data.state === 'error' || data.state === 'interrupted') {
      finish({ ok: false, channel: 'native-electron', message: '原生下载出错或连接中断，请改用「用浏览器下载」重试。' });
      return;
    }

    if (onProgress) onProgress(percent, { received, total, speed: data.speed });
    armStallTimer();
  };

  const onAbort = () => {
    if (downloadId && typeof w.__STREAMHUB_ELECTRON_DOWNLOAD_CANCEL__ === 'function') {
      try { w.__STREAMHUB_ELECTRON_DOWNLOAD_CANCEL__(downloadId); } catch (e) {}
    }
    if (!cancelTimer) {
      cancelTimer = setTimeout(() => finish({ ok: false, channel: 'none', message: '已取消直接下载' }), 1500);
    }
  };

  if (typeof w.__STREAMHUB_ELECTRON_DOWNLOAD_SUBSCRIBE__ === 'function') {
    try {
      unsubscribe = w.__STREAMHUB_ELECTRON_DOWNLOAD_SUBSCRIBE__((data: any) => {
        if (settled) return;
        if (!downloadId) earlyEvents.push(data);
        else handleProgressEvent(data);
      });
    } catch (e) { unsubscribe = null; }
  }

  if (signal) {
    if (signal.aborted) { finish({ ok: false, channel: 'none', message: '已取消直接下载' }); return; }
    if (signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
  }

  Promise.resolve(w.__STREAMHUB_ELECTRON_DOWNLOAD__(url, filename))
    .then((res: any) => {
      if (settled) return;
      if (res && typeof res === 'object' && res.downloadId) {
        downloadId = String(res.downloadId);
        const matched = earlyEvents.filter(ev => ev && ev.downloadId === downloadId);
        earlyEvents.length = 0;
        matched.forEach(handleProgressEvent);
        armStallTimer();
        return;
      }
      // 兼容旧版仅返回 boolean 的主进程桥：无法推送进度时退回应用内流式下载
      if (unsubscribe) { try { unsubscribe(); } catch (e) {} }
      unsubscribe = null;
      if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
      if (res === true) {
        finish({ ok: true, channel: 'native-electron', message: '已开始下载，文件将保存到默认下载目录。' });
      } else {
        finish({ ok: false, channel: 'none', message: '__FALLBACK_FETCH__' });
      }
    })
    .catch(() => {
      finish({ ok: false, channel: 'none', message: '__FALLBACK_FETCH__' });
    });
});

/**
 * 直接下载（不依赖外部浏览器）：
 * 1) Android WebView 原生 DownloadManager 桥（电视盒子无浏览器时仍可下载）
 * 2) Electron 主进程原生下载桥（带实时进度推送）
 * 3) 应用内 fetch 流式下载（优先直连 URL，失败再走同源 /api/proxy），带实时进度与闲置超时保护
 */
export const triggerDirectDownload = async (
  url: string,
  filename: string,
  onProgress?: (percent: number, detail?: DownloadProgressDetail) => void,
  signal?: AbortSignal
): Promise<DirectDownloadResult> => {
  if (signal?.aborted) return { ok: false, channel: 'none', message: '已取消直接下载' };
  const w = window as any;

  if (w.StreamHubNative && typeof w.StreamHubNative.download === 'function') {
    try {
      w.StreamHubNative.download(url, filename);
      return { ok: true, channel: 'native-android', message: '已交给系统下载管理器，可在「下载」中查看进度。' };
    } catch (e) {
      // 原生桥失败，继续尝试应用内下载
    }
  }

  if (typeof w.__STREAMHUB_ELECTRON_DOWNLOAD__ === 'function') {
    const nativeRes = await downloadViaElectron(url, filename, w, onProgress, signal);
    if (nativeRes.message !== '__FALLBACK_FETCH__') return nativeRes;
    if (signal?.aborted) return { ok: false, channel: 'none', message: '已取消直接下载' };
  }

  const candidates: string[] = [url];
  try {
    // 直连优先；同源代理仅作兜底（本地代理有 8MB 上限，静态站点可能返回 HTML 页面）
    if (/^https?:$/.test(w.location.protocol) && w.location.origin && w.location.origin !== 'null') {
      candidates.push(`/api/proxy?url=${encodeURIComponent(url)}`);
    }
  } catch (e) {}

  const isHtmlFile = /\.html?$/i.test(filename);

  for (const candidate of candidates) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const onAbort = () => controller?.abort();
    if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
    // 闲置超时：只有连续 30 秒没有任何数据到达才中断，避免大文件下载中途被固定 45 秒超时掐断
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller?.abort(), 30000);
    };
    resetIdleTimer();

    try {
      const resp = await fetch(candidate, { signal: controller?.signal, cache: 'no-store' });
      if (signal?.aborted) return { ok: false, channel: 'none', message: '已取消直接下载' };
      if (!resp.ok) continue;

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      // 过滤 HTML 页面（静态托管 SPA 回退）或 JSON 错误响应，避免误存为 .exe/.apk
      if (!isHtmlFile && (contentType.includes('text/html') || contentType.includes('application/json'))) continue;

      const total = Number(resp.headers.get('content-length') || 0);
      let blob: Blob;
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        let lastNotify = 0;
        const startedAt = Date.now();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetIdleTimer();
          if (value) {
            chunks.push(value);
            received += value.length;
            const now = Date.now();
            if (onProgress && (now - lastNotify >= 200 || (total > 0 && received >= total))) {
              lastNotify = now;
              const elapsedSec = Math.max(0.001, (now - startedAt) / 1000);
              const percent = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0;
              onProgress(percent, { received, total, speed: Math.round(received / elapsedSec) });
            }
          }
        }
        blob = new Blob(chunks as any, { type: contentType || 'application/octet-stream' });
      } else if (typeof resp.blob === 'function') {
        blob = await resp.blob();
      } else {
        const buf = await resp.arrayBuffer();
        blob = new Blob([buf], { type: contentType || 'application/octet-stream' });
      }
      if (signal?.aborted) return { ok: false, channel: 'none', message: '已取消直接下载' };
      // 二次兜底：避免小错误页或 HTML 页面被保存成安装包
      if (blob.size < 1024) continue;
      if (!isHtmlFile && (blob.type || '').toLowerCase().includes('text/html')) continue;

      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
      if (onProgress) onProgress(100, { received: blob.size, total: blob.size });
      return { ok: true, channel: 'blob', message: '已开始直接下载，无需打开浏览器。' };
    } catch (e) {
      if (signal?.aborted) return { ok: false, channel: 'none', message: '已取消直接下载' };
      // 该通道不可用（CORS/网络/超时），尝试下一候选
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
    }
  }

  return {
    ok: false,
    channel: 'none',
    message: '当前设备无法直接下载（加速地址限制跨域或网络中断），请改用「用浏览器下载」或复制地址。'
  };
};
