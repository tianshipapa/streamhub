import { DoubanProxyMode } from '../types';
import { getDoubanProxyMode, getDoubanProxyUrl, getFallbackProxyUrl } from './storage';

export type ProxyKind = 'same-origin' | 'local-server' | 'fallback-public' | 'custom-query' | 'custom-append' | 'direct';

export interface ProxyResolution {
  kind: ProxyKind;
  label: string;
  /** 检测到的代理基址（直连时为空） */
  base: string;
  buildUrl: (target: string) => string;
}

const HEALTH_TIMEOUT_MS = 900;
const CACHE_TTL_MS = 15000;
const LOCAL_PROXY_CANDIDATES = [
  'http://127.0.0.1:3000',
  'http://localhost:3000',
  'http://127.0.0.1:5173'
];

// 同一轮会话内短暂缓存自动探测结果，避免每张图片都发健康检查
let cachedAutoResult: { resolution: ProxyResolution; expiresAt: number } | null = null;

const probeHealth = async (base: string): Promise<boolean> => {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => { if (controller) controller.abort(); }, HEALTH_TIMEOUT_MS);
    const res = await fetch(`${base.replace(/\/+$/, '')}/api/health`, {
      signal: controller ? controller.signal : undefined
    });
    clearTimeout(timer);
    if (!res.ok) return false;
    const text = await res.text();
    // 只接受支持二进制透传的 v2 代理，避免旧版 text() 代理损坏图片
    return text.includes('"ok":true') && (text.includes('"binary":true') || text.includes('"version":2'));
  } catch (e) {
    return false;
  }
};

const makeQueryProxy = (base: string, kind: ProxyKind, label: string): ProxyResolution => {
  const clean = base.replace(/\/+$/, '');
  let prefix;
  if (clean.includes('/api/proxy?url=') || clean.includes('/api/douban?url=')) {
    prefix = clean;
  } else if (/\/api\/(proxy|douban)\/?$/.test(clean)) {
    prefix = `${clean.replace(/\/$/, '')}?url=`;
  } else {
    prefix = `${clean}/api/proxy?url=`;
  }
  return {
    kind,
    label,
    base: clean,
    buildUrl: (target: string) => {
      if (!target) return '';
      if (target.startsWith(prefix)) return target;
      return `${prefix}${encodeURIComponent(target)}`;
    }
  };
};

const makeAppendProxy = (url: string, kind: ProxyKind = 'custom-append', label = '自定义前置代理'): ProxyResolution => {
  const clean = url.replace(/\/+$/, '');
  return {
    kind,
    label,
    base: clean,
    buildUrl: (target: string) => {
      if (!target || target.startsWith(`${clean}/`)) return target;
      return `${clean}/${target}`;
    }
  };
};

const DIRECT_PROXY: ProxyResolution = {
  kind: 'direct',
  label: '直连（无 Referer，豆瓣图片可能 418）',
  base: '',
  buildUrl: (target: string) => target
};

export const buildProxyFromUrl = (url: string, kind: ProxyKind, label: string): ProxyResolution => {
  const clean = (url || '').trim();
  if (!clean) return DIRECT_PROXY;
  // 兼容 ?url= / ?quest= / /api/proxy 形式的查询式代理，其余按前缀式拼接
  if (/[?&](url|quest)=/i.test(clean) || /\/api\/(proxy|douban)\b/i.test(clean)) {
    return makeQueryProxy(clean, kind, label);
  }
  return makeAppendProxy(clean, kind, label);
};

const buildCustomProxy = (customUrl: string): ProxyResolution => {
  const clean = (customUrl || '').trim();
  return buildProxyFromUrl(clean, 'custom-query', clean.startsWith('/') ? '同源自定义代理' : '自定义代理');
};

const detectAutoProxy = async (): Promise<ProxyResolution> => {
  // 1) Electron 主进程注入的内置代理（随机端口，最可靠）
  const injected = typeof window !== 'undefined' ? (window as any).__STREAMHUB_LOCAL_PROXY__ : '';
  if (injected && typeof injected === 'string' && injected.trim()) {
    return makeQueryProxy(injected.trim(), 'local-server', 'Electron 内置本地代理');
  }

  // 2) 网页部署（网络主机 / 局域网主机 / Vercel / Cloudflare Pages）：优先同源 /api/proxy
  if (typeof window !== 'undefined' && window.location && /^https?:$/.test(window.location.protocol)) {
    const origin = window.location.origin;
    if (await probeHealth(origin)) {
      return makeQueryProxy(origin, 'same-origin', '当前主机同源代理');
    }
  }

  // 3) 本地打开（file:// 单文件 / 局域网 http 静态服务）：探测本机/局域网运行的本地代理服务
  //    https 页面下探测 http://127.0.0.1 会被浏览器按混合内容拦截，直接跳过节省等待
  const isHttpsPage = typeof window !== 'undefined' && window.location?.protocol === 'https:';
  if (!isHttpsPage) {
    for (const candidate of LOCAL_PROXY_CANDIDATES) {
      if (await probeHealth(candidate)) {
        return makeQueryProxy(candidate, 'local-server', `本地代理服务 ${candidate}`);
      }
    }
  }

  // 4) 本地与同源代理均不可用时的公共兜底代理（可在设置中修改或清空关闭）
  const fallback = getFallbackProxyUrl().trim();
  if (fallback) {
    return buildProxyFromUrl(fallback, 'fallback-public', '公共兜底代理（本地/主机代理不可用）');
  }

  // 5) 未配置兜底时直连（豆瓣图片无 Referer 会返回 418）
  return DIRECT_PROXY;
};

/**
 * 解析当前生效的豆瓣代理。默认模式为 auto（本地自适应），不再默认 cfkua。
 */
export const resolveDoubanProxy = async (force = false): Promise<ProxyResolution> => {
  const mode: DoubanProxyMode = getDoubanProxyMode();
  if (mode === 'direct') return DIRECT_PROXY;
  if (mode === 'custom') return buildCustomProxy(getDoubanProxyUrl());

  if (force || !cachedAutoResult || cachedAutoResult.expiresAt < Date.now()) {
    cachedAutoResult = {
      resolution: await detectAutoProxy(),
      expiresAt: Date.now() + CACHE_TTL_MS
    };
  }
  return cachedAutoResult.resolution;
};

export const clearDoubanProxyCache = () => { cachedAutoResult = null; };
