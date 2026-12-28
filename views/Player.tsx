
import React, { useEffect, useState, useRef, useMemo } from 'react';
import { ViewState, Movie, PlayerProps, Source } from '../types';
import { Icon } from '../components/Icon';
import { fetchVideoDetails, fetchViaProxy, parsePlayUrl, searchVideos } from '../utils/api';
import { getMovieProgress, updateHistoryProgress, addToHistory, isFavorite, toggleFavorite, getAccelerationConfig, getSkipConfig, setSkipConfig, getPreloadNextEnabled, PRELOAD_NEXT_ENABLED_KEY, SkipConfig } from '../utils/storage';

declare global {
  interface Window {
    Hls: any;
    Artplayer: any;
  }
}

const HLS_CONFIG = {
    enableWorker: true,
    lowLatencyMode: false,
    startBufferLength: 45, 
    maxBufferLength: 480, 
    maxMaxBufferLength: 1500,
    maxBufferSize: 768 * 1024 * 1024,
    backBufferLength: 180,
    fragLoadingTimeOut: 30000,
    fragLoadingMaxRetry: 10,
    levelLoadingTimeOut: 30000,
    manifestLoadingTimeOut: 30000,
    maxLoadingDelay: 8,
    startFragPrefetch: true,
    maxBufferHole: 1.0,
    highBufferWatchdogPeriod: 3,
    nudgeOffset: 0.1,
    nudgeMaxRetry: 10,
};

const EPISODES_PER_SECTION = 20;

// 分片后台预取与共享缓存（跨播放器实例复用，减少卡顿与重复下载）
const FRAGMENT_CACHE_LIMIT = 256 * 1024 * 1024;
const FRAGMENT_CACHE_TTL = 30 * 60 * 1000;
const FRAGMENT_PREFETCH_AHEAD = 6;
const FRAGMENT_PREFETCH_WORKERS = 3;

// 预开下一集：后台同时预加载后 3 集，每集缓冲约 45 秒
const PRELOAD_EPISODE_COUNT = 3;
const PRELOAD_BUFFER_SECONDS = 45;
const PLAYER_SLOT_COUNT = PRELOAD_EPISODE_COUNT + 1;
const PRELOAD_HLS_CONFIG = {
    ...HLS_CONFIG,
    maxBufferLength: PRELOAD_BUFFER_SECONDS,
    maxMaxBufferLength: PRELOAD_BUFFER_SECONDS + 5,
    backBufferLength: 10,
    startBufferLength: PRELOAD_BUFFER_SECONDS,
};

const loadScript = (src: string): Promise<void> => {
    return new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
        if (existing) {
            if (existing.dataset.loaded === 'true' || (existing as any).readyState === 'loaded') {
                resolve();
                return;
            }
            existing.addEventListener('load', () => resolve(), { once: true });
            existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.onload = () => { script.dataset.loaded = 'true'; resolve(); };
        script.onerror = () => reject(new Error(`Failed to load ${src}`));
        document.head.appendChild(script);
    });
};

// 兼容 file://（Android WebView / 本地双击）与 http(s) 部署的资源地址
const resolveAssetUrl = (path: string): string => {
    try { return new URL(path, document.baseURI).href; } catch (e) { return path; }
};

// 检测当前环境是否支持原生 Fullscreen API（Android WebView 需要原生壳实现 onShowCustomView/onHideCustomView）
const isNativeFullscreenSupported = (): boolean => {
    try {
        const doc: any = document;
        const enabled = doc.fullscreenEnabled || doc.webkitFullscreenEnabled || doc.mozFullScreenEnabled || doc.msFullscreenEnabled;
        if (enabled) return true;
        const video: any = document.createElement('video');
        return Boolean(video.webkitSupportsFullscreen);
    } catch (e) {
        return false;
    }
};

const waitForGlobal = async (key: 'Artplayer' | 'Hls', timeout = 10000): Promise<boolean> => {
    if (window[key]) return true;
    const start = Date.now();
    while (Date.now() - start < timeout) {
        await new Promise(r => setTimeout(r, 100));
        if (window[key]) return true;
    }
    return false;
};

// 系统亮度调节（Screen Brightness API）：仅在可写环境下生效，否则降级为视频滤镜亮度
const MIN_SYSTEM_BRIGHTNESS = 0.05;
const getScreenBrightness = (): number | null => {
    try {
        const v = (window.screen as any)?.brightness;
        return typeof v === 'number' && !isNaN(v) ? v : null;
    } catch (e) { return null; }
};
const setScreenBrightness = (value: number): boolean => {
    try {
        const scr = window.screen as any;
        if (!scr || typeof scr.brightness !== 'number') return false;
        const target = Math.min(1, Math.max(MIN_SYSTEM_BRIGHTNESS, value));
        scr.brightness = target;
        return Math.abs(scr.brightness - target) < 0.02;
    } catch (e) { return false; }
};

// 常见切片广告 CDN 子域与路径关键词（按边界匹配，避免误伤 load/upload 等正常路径）
const AD_HOST_PATTERN = /(?:^|\.)(?:ad(?:s|v|vert|net|server|push|service|x)?\d*|guanggao|gg)\./i;
const AD_PATH_PATTERN = /(?:^|[/\-_.])(?:ads?|adv|advert(?:isement|ising)?|guanggao|gg|promo|commercial|sponsor|adserver)(?:$|[/\-_.])/i;

const toAbsoluteUrl = (p: string, b: string) => { try { return new URL(p, b).href; } catch (e) { return p; } };
const getTagUri = (line: string) => { const m = line.match(/URI="([^"]+)"/); return m ? m[1] : ''; };

interface PlaylistSeg {
    lineIdx: number;
    fp: string;
    tagLines: number[];
    duration: number;
    discontinuity: boolean;
    keyUri: string;
    mapUri: string;
    isAdUrl: boolean;
    offGrid: boolean; // 时长不在 0.01s 网格上（如 1/30s 网格的插播广告）
}

/**
 * 清洗 media playlist：综合「异类主机/目录指纹 + 广告路径关键词 + #EXT-X-DISCONTINUITY 插入短段」识别切片广告。
 * 仅移除广告分片的 URI / #EXTINF / #EXT-X-BYTERANGE 及其专属 KEY/MAP，保留全局头与 DISCONTINUITY 边界，避免破坏正片解码。
 */
const cleanM3u8Content = (originalContent: string, baseUrl: string): { content: string; removedCount: number; log: string } => {
    if (!originalContent || !originalContent.includes('#EXTM3U') || originalContent.includes('#EXT-X-STREAM-INF')) {
        return { content: originalContent, removedCount: 0, log: '未清洗' };
    }
    const lines = originalContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const segs: PlaylistSeg[] = [];
    let pendingTagLines: number[] = [];
    let currentKeyUri = '';
    let currentMapUri = '';
    let endListLine = -1;

    lines.forEach((raw, idx) => {
        if (raw.startsWith('#')) {
            if (raw === '#EXT-X-ENDLIST') { endListLine = idx; return; }
            pendingTagLines.push(idx);
            return;
        }
        const absUrl = toAbsoluteUrl(raw, baseUrl);
        let u: URL | null = null;
        try { u = new URL(absUrl); } catch (e) { pendingTagLines = []; return; }
        const dirParts = u.pathname.split('/'); dirParts.pop();
        const fp = `${u.hostname}|${dirParts.join('/')}`;
        const tags = pendingTagLines.map(i => lines[i]);
        const extinfLine = tags.find(t => t.startsWith('#EXTINF:'));
        const duration = extinfLine ? (parseFloat(extinfLine.slice(8).split(',')[0]) || 0) : 0;
        const keyLine = tags.find(t => t.startsWith('#EXT-X-KEY'));
        const mapLine = tags.find(t => t.startsWith('#EXT-X-MAP'));
        if (keyLine) currentKeyUri = getTagUri(keyLine) ? toAbsoluteUrl(getTagUri(keyLine), baseUrl) : '';
        if (mapLine) currentMapUri = getTagUri(mapLine) ? toAbsoluteUrl(getTagUri(mapLine), baseUrl) : '';
        segs.push({
            lineIdx: idx,
            fp,
            tagLines: pendingTagLines,
            duration,
            discontinuity: tags.some(t => t.startsWith('#EXT-X-DISCONTINUITY')),
            keyUri: currentKeyUri,
            mapUri: currentMapUri,
            isAdUrl: AD_HOST_PATTERN.test(u.hostname) || AD_PATH_PATTERN.test(`${u.pathname}${u.search}`),
            offGrid: duration > 0 && Math.abs(duration * 100 - Math.round(duration * 100)) > 0.01
        });
        pendingTagLines = [];
    });

    if (segs.length === 0) return { content: originalContent, removedCount: 0, log: '未清洗' };

    // 信号 1：异类主机/目录指纹；信号 2：明确广告 URL
    const fpCounts: Record<string, number> = {};
    segs.forEach(s => { fpCounts[s.fp] = (fpCounts[s.fp] || 0) + 1; });
    let dominantFp = '', maxFpCount = 0;
    for (const [fp, c] of Object.entries(fpCounts)) { if (c > maxFpCount) { maxFpCount = c; dominantFp = fp; } }
    const hasDominant = maxFpCount / segs.length >= 0.4;

    const adIds = new Set<number>();
    segs.forEach((s, i) => {
        if (s.isAdUrl || (hasDominant && s.fp !== dominantFp)) adIds.add(i);
    });

    // 信号 3：#EXT-X-DISCONTINUITY 划分出的短插入段
    // 同目录、同命名、同 KEY/MAP 的插播广告，还需结合「时长网格指纹」与「夹心短段结构」识别
    const blocks: number[][] = [];
    segs.forEach((s, i) => {
        if (s.discontinuity || blocks.length === 0) blocks.push([]);
        blocks[blocks.length - 1].push(i);
    });
    if (blocks.length > 1) {
        const totalDuration = segs.reduce((sum, s) => sum + s.duration, 0) || 1;
        const blockDuration = (ids: number[]) => ids.reduce((sum, i) => sum + segs[i].duration, 0);
        const blockFp = (ids: number[]) => {
            const counts: Record<string, number> = {};
            ids.forEach(i => { const fp = segs[i].fp; counts[fp] = (counts[fp] || 0) + 1; });
            return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
        };
        const blockOffGridRatio = (ids: number[]) => ids.length
            ? ids.filter(i => segs[i].offGrid).length / ids.length : 0;
        const mainBlock = blocks.reduce((best, cur) => blockDuration(cur) > blockDuration(best) ? cur : best, blocks[0]);
        const mainFp = blockFp(mainBlock);
        const mainKey = mainBlock.map(i => segs[i].keyUri).find(Boolean) || '';
        const mainMap = mainBlock.map(i => segs[i].mapUri).find(Boolean) || '';
        const mainOffGridRatio = blockOffGridRatio(mainBlock);
        const maxAdDuration = Math.min(120, Math.max(15, totalDuration * 0.25));
        blocks.forEach((ids, bi) => {
            if (ids === mainBlock) return;
            const dur = blockDuration(ids);
            if (dur > maxAdDuration) return;
            const key = ids.map(i => segs[i].keyUri).find(Boolean) || '';
            const map = ids.map(i => segs[i].mapUri).find(Boolean) || '';
            // 信号 4：切片时长网格与正片不同（正片 0.01s 网格、广告 1/30s 网格）
            const gridMismatch = ids.length > 0 && blockOffGridRatio(ids) >= 0.5 && mainOffGridRatio <= 0.1;
            // 信号 5：被两段明显更长的正片夹住的极短插入块（同目录同密钥仍可识别）
            const prevDur = bi > 0 ? blockDuration(blocks[bi - 1]) : 0;
            const nextDur = bi < blocks.length - 1 ? blockDuration(blocks[bi + 1]) : 0;
            const sandwiched = dur > 0 && dur <= Math.min(60, totalDuration * 0.05)
                && prevDur >= Math.max(60, dur * 4)
                && nextDur >= Math.max(60, dur * 4);
            const suspicious = blockFp(ids) !== mainFp
                || ids.some(i => segs[i].isAdUrl)
                || (!!mainKey && !!key && key !== mainKey)
                || (!!mainMap && !!map && map !== mainMap)
                || gridMismatch
                || sandwiched;
            if (suspicious) ids.forEach(i => adIds.add(i));
        });
    }

    // 防御：若疑似广告占比过高，视为异常播放列表，不做清洗以免误删正片
    if (adIds.size === 0 || adIds.size >= segs.length * 0.7) {
        return { content: originalContent, removedCount: 0, log: '未清洗' };
    }

    const removeLines = new Set<number>();
    adIds.forEach(i => {
        const s = segs[i];
        removeLines.add(s.lineIdx);
        s.tagLines.forEach(li => {
            const t = lines[li];
            if (t.startsWith('#EXTINF:') || t.startsWith('#EXT-X-BYTERANGE')
                || t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP')) removeLines.add(li);
        });
    });

    const output: string[] = [];
    lines.forEach((raw, idx) => {
        if (removeLines.has(idx)) return;
        if (idx === endListLine) { output.push('#EXT-X-ENDLIST'); return; }
        if (raw.startsWith('#')) {
            output.push(raw.replace(/URI="([^"]+)"/, (m, p1) => `URI="${toAbsoluteUrl(p1, baseUrl)}"`));
        } else output.push(toAbsoluteUrl(raw, baseUrl));
    });
    return { content: output.join('\n'), removedCount: adIds.size, log: `已移除 ${adIds.size} 个广告分片` };
};

/** 抓取 m3u8 文本：直连优先，CORS/网络失败自动回退项目代理链 */
const fetchPlaylistText = async (url: string): Promise<string> => {
    const directController = new AbortController();
    const directTimer = setTimeout(() => directController.abort(), 6000);
    try {
        const res = await fetch(url, { signal: directController.signal });
        if (res.ok) {
            const text = await res.text();
            if (text.includes('#EXTM3U')) return text;
        }
    } catch (e) {} finally { clearTimeout(directTimer); }

    const proxyController = new AbortController();
    const proxyTimer = setTimeout(() => proxyController.abort(), 10000);
    try {
        const text = await fetchViaProxy(url, proxyController.signal);
        if (text && text.includes('#EXTM3U')) return text;
    } finally { clearTimeout(proxyTimer); }
    throw new Error('无法获取 m3u8 播放列表');
};

const fetchAndCleanM3u8 = async (url: string, depth = 0): Promise<{ content: string; removedCount: number; log: string }> => {
    if (depth > 3) throw new Error('Redirect loop detected');
    const content = await fetchPlaylistText(url);
    const lines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    if (lines.some(l => l.includes('#EXT-X-STREAM-INF'))) {
        let bestUrl = '';
        let maxBandwidth = -1;
        for (let i = 0; i < lines.length; i++) {
            if (!lines[i].includes('#EXT-X-STREAM-INF')) continue;
            const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/);
            const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;
            for (let j = i + 1; j < lines.length; j++) {
                const nextLine = lines[j];
                if (!nextLine.startsWith('#')) {
                    const absUrl = toAbsoluteUrl(nextLine, url);
                    let isAdVariant = false;
                    try {
                        const u = new URL(absUrl);
                        isAdVariant = AD_HOST_PATTERN.test(u.hostname) || AD_PATH_PATTERN.test(`${u.pathname}${u.search}`);
                    } catch (e) {}
                    if (!isAdVariant && bandwidth > maxBandwidth) { maxBandwidth = bandwidth; bestUrl = absUrl; }
                    break;
                }
            }
        }
        if (bestUrl) return fetchAndCleanM3u8(bestUrl, depth + 1);
    }
    const result = cleanM3u8Content(content, url);
    if (result.removedCount > 0) playlistSegments.set(url, extractSegmentUrls(result.content, url));
    return result;
};

interface CachedFragment {
    data: ArrayBuffer;
    size: number;
    ts: number;
}

// 跨实例共享的分片缓存与播放列表索引（切集/回退时直接命中，减少重复下载）
const fragmentCache = new Map<string, CachedFragment>();
let fragmentCacheBytes = 0;
const playlistSegments = new Map<string, string[]>();

const touchCachedFragment = (url: string): CachedFragment | null => {
    const hit = fragmentCache.get(url);
    if (!hit) return null;
    if (Date.now() - hit.ts > FRAGMENT_CACHE_TTL) {
        fragmentCache.delete(url);
        fragmentCacheBytes -= hit.size;
        return null;
    }
    fragmentCache.delete(url);
    hit.ts = Date.now();
    fragmentCache.set(url, hit);
    return hit;
};

const cacheFragment = (url: string, data: ArrayBuffer) => {
    if (!url || !data || data.byteLength === 0 || data.byteLength > FRAGMENT_CACHE_LIMIT / 4) return;
    const existing = fragmentCache.get(url);
    if (existing) fragmentCacheBytes -= existing.size;
    fragmentCache.set(url, { data, size: data.byteLength, ts: Date.now() });
    fragmentCacheBytes += data.byteLength;
    while (fragmentCacheBytes > FRAGMENT_CACHE_LIMIT) {
        const oldest = fragmentCache.keys().next().value;
        if (!oldest) break;
        const item = fragmentCache.get(oldest);
        fragmentCache.delete(oldest);
        if (item) fragmentCacheBytes -= item.size;
    }
};

const extractSegmentUrls = (content: string, baseUrl: string): string[] => {
    const urls: string[] = [];
    content.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const abs = toAbsoluteUrl(trimmed, baseUrl);
        if (/^https?:\/\//i.test(abs)) urls.push(abs);
    });
    return urls;
};

/** Hls.js 播放列表加载器：每次加载 master/子 playlist 都记录分片列表，并在开启去广告时执行清洗 */
const createCleanPlaylistLoader = (isEnabled: () => boolean) => {
    const BaseLoader = (window as any).Hls?.DefaultConfig?.pLoader || (window as any).Hls?.DefaultConfig?.loader;
    if (!BaseLoader) return undefined;
    return class CleanPlaylistLoader extends BaseLoader {
        load(context: any, config: any, callbacks: any) {
            if (context?.responseType !== 'text' || !context?.url || context.url.startsWith('blob:')) {
                return super.load(context, config, callbacks);
            }
            const wrapped = {
                ...callbacks,
                onSuccess: (response: any, stats: any, ctx: any, details: any) => {
                    try {
                        const data = response?.data;
                        const playlistUrl = ctx?.url || context.url;
                        if (typeof data === 'string' && data.includes('#EXTM3U') && !data.includes('#EXT-X-STREAM-INF')) {
                            const cleaned = isEnabled()
                                ? cleanM3u8Content(data, playlistUrl)
                                : { content: data, removedCount: 0, log: '未清洗' };
                            if (cleaned.removedCount > 0) response = { ...response, data: cleaned.content };
                            playlistSegments.set(playlistUrl, extractSegmentUrls(response.data, playlistUrl));
                            if (playlistSegments.size > 20) {
                                const oldest = playlistSegments.keys().next().value;
                                if (oldest) playlistSegments.delete(oldest);
                            }
                        }
                    } catch (e) {}
                    return callbacks.onSuccess(response, stats, ctx, details);
                }
            };
            return super.load(context, config, wrapped);
        }
    };
};

/** Hls.js 分片加载器：命中共享缓存直接返回，否则 3 线程后台预取后续分片 */
const createPrefetchFragmentLoader = () => {
    const BaseLoader = (window as any).Hls?.DefaultConfig?.loader;
    if (!BaseLoader) return undefined;
    const queue: string[] = [];
    const queued = new Set<string>();
    let active = 0;

    const pump = () => {
        while (active < FRAGMENT_PREFETCH_WORKERS && queue.length > 0) {
            const url = queue.shift();
            if (!url) break;
            if (touchCachedFragment(url)) { queued.delete(url); continue; }
            active++;
            fetch(url, { mode: 'cors', credentials: 'omit' })
                .then(res => res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`)))
                .then(buf => { if (buf.byteLength > 0) cacheFragment(url, buf); })
                .catch(() => {})
                .finally(() => { active--; queued.delete(url); pump(); });
        }
    };

    const schedulePrefetch = (currentUrl: string, sn: number) => {
        let urls: string[] | null = null;
        for (const list of playlistSegments.values()) {
            if (list.includes(currentUrl)) { urls = list; break; }
        }
        if (!urls) return;
        const idx = (typeof sn === 'number' && sn >= 0 && sn < urls.length) ? sn : urls.indexOf(currentUrl);
        if (idx < 0) return;
        for (let k = 1; k <= FRAGMENT_PREFETCH_AHEAD; k++) {
            const u = urls[idx + k];
            if (!u || queued.has(u) || touchCachedFragment(u)) continue;
            queued.add(u);
            queue.push(u);
        }
        pump();
    };

    return class PrefetchFragmentLoader extends BaseLoader {
        load(context: any, config: any, callbacks: any) {
            const url = context?.url;
            const isFrag = context?.responseType === 'arraybuffer' && typeof url === 'string' && !url.startsWith('blob:');
            if (!isFrag) return super.load(context, config, callbacks);

            let aborted = false;
            const originalAbort = this.abort;
            this.abort = () => { aborted = true; return originalAbort ? originalAbort.call(this) : undefined; };

            const cached = touchCachedFragment(url);
            if (cached) {
                // 异步返回，避免同步重入 Hls.js 状态机；stats 用合理耗时避免 ABR 误判带宽
                Promise.resolve().then(() => {
                    if (aborted) return;
                    const stats: any = this.stats || {};
                    stats.loading = stats.loading || {};
                    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const est = Math.max(25, Math.round(cached.size / 4000));
                    stats.loading.start = now - est;
                    stats.loading.first = now - Math.round(est * 0.6);
                    stats.loading.end = now;
                    stats.loaded = cached.size;
                    stats.total = cached.size;
                    stats.aborted = false;
                    callbacks.onSuccess({ url, data: cached.data, code: 200 }, stats, context, null);
                });
                schedulePrefetch(url, context?.frag?.sn);
                return;
            }

            const wrapped = {
                ...callbacks,
                onSuccess: (response: any, stats: any, ctx: any, details: any) => {
                    const data = response?.data;
                    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
                        const buf = data instanceof ArrayBuffer
                            ? data
                            : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
                        if (buf.byteLength > 0) cacheFragment(url, buf);
                    }
                    schedulePrefetch(url, context?.frag?.sn);
                    return callbacks.onSuccess(response, stats, ctx, details);
                }
            };
            return super.load(context, config, wrapped);
        }
    };
};

const getButtonHtml = (label: string, time: number, isActive: boolean, color: string) => {
    const bg = isActive ? `rgba(${color}, 0.8)` : 'rgba(0,0,0,0.5)';
    const border = isActive ? `rgba(${color}, 1)` : 'rgba(255,255,255,0.2)';
    const text = isActive ? `${label} ${Math.floor(time)}s` : label;
    return `<span style="font-size: 11px; padding: 2px 10px; cursor: pointer; background: ${bg}; border-radius: 4px; border: 1px solid ${border}; color: white; display: inline-block; min-width: 45px; text-align: center; transition: all 0.2s;">${text}</span>`;
};

const generateEpisodeLayerHtml = (list: {name: string, url: string}[], current: string, sectionIndex: number) => {
    if (!list || list.length === 0) return '<div style="color:#aaa;text-align:center;padding:20px;">暂无选集</div>';
    
    const totalSections = Math.ceil(list.length / EPISODES_PER_SECTION);
    const safeSectionIndex = Math.max(0, Math.min(sectionIndex, totalSections - 1));
    const startIdx = safeSectionIndex * EPISODES_PER_SECTION;
    const endIdx = Math.min((safeSectionIndex + 1) * EPISODES_PER_SECTION, list.length);
    const currentList = list.slice(startIdx, endIdx);

    let tabsHtml = '';
    if (totalSections > 1) {
         tabsHtml = `<div class="art-ep-tabs custom-scrollbar">
            ${Array.from({length: totalSections}).map((_, idx) => {
                const isActive = idx === safeSectionIndex;
                const start = idx * EPISODES_PER_SECTION + 1;
                const end = Math.min((idx + 1) * EPISODES_PER_SECTION, list.length);
                return `<div class="art-ep-tab ${isActive ? 'active' : ''}" data-index="${idx}">${start}-${end}</div>`;
            }).join('')}
        </div>`;
    }

    return `
        ${tabsHtml}
        <div class="art-ep-list custom-scrollbar">
            ${currentList.map(ep => `
                <div class="art-ep-item ${ep.url === current ? 'active' : ''}" data-url="${ep.url}" title="${ep.name}">
                    ${ep.name}
                </div>
            `).join('')}
        </div>
    `;
};

interface AltSourceStatus {
    source: Source;
    status: 'idle' | 'searching' | 'success' | 'empty' | 'error';
    latency?: number;
    movie?: Movie;
}

// 播放器槽位：1 个活动播放器 + 3 个后台预加载播放器
interface PlayerSlot {
    containerIdx: number;
    url: string;
    art: any;
    layerEl: HTMLElement | null;
    blobUrl: string | null;
    preload: boolean;
}

const ControlButton: React.FC<{ 
    icon: string; 
    text: string; 
    onClick: () => void; 
    active?: boolean; 
    className?: string;
    onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
    buttonRef?: (el: HTMLButtonElement | null) => void;
}> = ({ icon, text, onClick, active, className = '', onKeyDown, buttonRef }) => (
    <button 
        ref={buttonRef}
        onClick={onClick}
        onKeyDown={onKeyDown}
        className={`flex flex-col items-center justify-center p-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all border focus:ring-2 focus:ring-blue-400 focus:outline-none w-full h-full ${active ? 'bg-blue-600 border-blue-600 text-white shadow-md' : 'bg-white dark:bg-slate-700 border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-600'} ${className}`}
        tabIndex={0}
    >
        <Icon name={icon} className="text-xl sm:text-base mb-0.5" />
        <span className="whitespace-nowrap scale-[0.85] sm:scale-100 origin-center">{text}</span>
    </button>
);

type UpscaleLevel = 'off' | 'low';

const Player: React.FC<PlayerProps> = ({ setView, movieId, currentSource, sources, onSelectMovie, initialMovie }) => {
  const [details, setDetails] = useState<Movie | null>(null);
  const [playList, setPlayList] = useState<{name: string, url: string}[]>([]);
  const [currentUrl, setCurrentUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [cleanStatus, setCleanStatus] = useState<string>('');
  const [isFavorited, setIsFavorited] = useState(false);
  const accConfig = useMemo(() => getAccelerationConfig(), []);
  const [isTempAccelerationEnabled, setIsTempAccelerationEnabled] = useState(false);
  
  const [currentSectionIndex, setCurrentSectionIndex] = useState(0);
  const [showShareModal, setShowShareModal] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [showSourceSelector, setShowSourceSelector] = useState(false);
  const [altSources, setAltSources] = useState<AltSourceStatus[]>([]);
  const [hasStartedSearch, setHasStartedSearch] = useState(false);
  const [isDescExpanded, setIsDescExpanded] = useState(false);
  const [enableAdBlock, setEnableAdBlock] = useState(true);
  const enableAdBlockRef = useRef(enableAdBlock);
  useEffect(() => { enableAdBlockRef.current = enableAdBlock; }, [enableAdBlock]);

  // 亮度属于临时调整：退出播放器 / 页面隐藏 / 关闭页面时恢复原始系统亮度
  useEffect(() => {
      const restore = () => {
          if (originalSystemBrightnessRef.current !== null) {
              setScreenBrightness(originalSystemBrightnessRef.current);
              originalSystemBrightnessRef.current = null;
          }
      };
      const onVisibility = () => { if (document.visibilityState === 'hidden') restore(); };
      window.addEventListener('pagehide', restore);
      window.addEventListener('beforeunload', restore);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
          restore();
          window.removeEventListener('pagehide', restore);
          window.removeEventListener('beforeunload', restore);
          document.removeEventListener('visibilitychange', onVisibility);
      };
  }, []);
  const [upscaleLevel, setUpscaleLevel] = useState<UpscaleLevel>('off');
  const [showCastModal, setShowCastModal] = useState(false);
  const [castSearching, setCastSearching] = useState(false);
  const [showWVCInstallModal, setShowWVCInstallModal] = useState(false);

  // 预开下一集开关（读取本地设置，支持其他标签页修改后通过 storage 事件同步）
  const [preloadEnabled, setPreloadEnabled] = useState(() => getPreloadNextEnabled());
  const preloadEnabledRef = useRef(preloadEnabled);
  useEffect(() => { preloadEnabledRef.current = preloadEnabled; }, [preloadEnabled]);
  useEffect(() => {
      const onStorage = (e: StorageEvent) => {
          if (e.key === PRELOAD_NEXT_ENABLED_KEY || e.key === null) setPreloadEnabled(getPreloadNextEnabled());
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 播放器容器池（固定 4 个：活动 1 个 + 后台预加载 3 个）
  const containerRefs = useRef<(HTMLDivElement | null)[]>(new Array(PLAYER_SLOT_COUNT).fill(null));
  const slotsRef = useRef<Record<number, PlayerSlot>>({});
  const activeContainerIdxRef = useRef(0);
  const [activeContainerIdx, setActiveContainerIdx] = useState(0);
  const activeLoadedUrlRef = useRef('');
  const pendingPreloadRef = useRef<Record<number, string>>({});
  const preloadGenerationRef = useRef(0);
  const loadDetailsRunningRef = useRef(false);
  
  const artRef = useRef<any>(null);
  const historyTimeRef = useRef<number>(0);
  const hasAppliedHistorySeek = useRef<boolean>(false);
  const isFullscreenRef = useRef<boolean>(false);
  const isWebFullscreenRef = useRef<boolean>(false);
  const playbackRateRef = useRef<number>(1);
  const brightnessRef = useRef<number>(1);
  const originalSystemBrightnessRef = useRef<number | null>(null);
  const swipeRef = useRef({
      startX: 0,
      startY: 0,
      startVal: 0,
      axisChecked: false,
      type: null as 'brightness' | 'volume' | null
  });
  
  const playListRef = useRef<{name: string, url: string}[]>([]);
  const currentUrlRef = useRef<string>('');
  const skipConfigRef = useRef<SkipConfig>({ intro: 0, outroOffset: 0 });
  const episodeLayerRef = useRef<HTMLElement | null>(null);

  const controlButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const favoriteButtonRef = useRef<HTMLButtonElement>(null);
  const accButtonRef = useRef<HTMLButtonElement>(null);
  const sourceListRef = useRef<HTMLDivElement>(null);
  const sectionTabsRef = useRef<HTMLDivElement | null>(null);
  const sectionButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    playListRef.current = playList;
  }, [playList]);

  useEffect(() => {
    currentUrlRef.current = currentUrl;
  }, [currentUrl]);

  useEffect(() => {
    const updateLayer = () => {
         const html = generateEpisodeLayerHtml(playList, currentUrl, currentSectionIndex);
         if (episodeLayerRef.current) {
             episodeLayerRef.current.innerHTML = html;
         } else if (artRef.current && artRef.current.template) {
             const el = artRef.current.template.$container.querySelector('.art-ep-layer-box');
             if (el) el.innerHTML = html;
         }
    };
    updateLayer();
  }, [playList, currentUrl, currentSectionIndex]);

  const episodeSections = useMemo(() => {
    if (playList.length <= EPISODES_PER_SECTION) return [];
    const sections = [];
    for (let i = 0; i < playList.length; i += EPISODES_PER_SECTION) {
        const start = i + 1;
        const end = Math.min(i + EPISODES_PER_SECTION, playList.length);
        sections.push({ label: `${start}-${end}`, startIdx: i, endIdx: end });
    }
    return sections;
  }, [playList]);

  const effectiveAccEnabled = useMemo(() => accConfig.enabled || isTempAccelerationEnabled, [accConfig.enabled, isTempAccelerationEnabled]);

  useEffect(() => {
    if (playList.length > EPISODES_PER_SECTION && currentUrl) {
        const idx = playList.findIndex(ep => ep.url === currentUrl);
        if (idx !== -1) {
            const section = Math.floor(idx / EPISODES_PER_SECTION);
            setCurrentSectionIndex(section);
        }
    }
  }, [currentUrl, playList]);

  // 选中分段变化时自动滚到可见区域，保证长列表后面的分段也能被移动选中
  useEffect(() => {
    const btn = sectionButtonsRef.current[currentSectionIndex];
    if (btn && btn.scrollIntoView) {
        btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [currentSectionIndex, episodeSections.length]);

  // 鼠标纵向滚轮映射到分段条横向滚动，方便鼠标端快速浏览后面的分段
  useEffect(() => {
    const el = sectionTabsRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
        if (el.scrollWidth <= el.clientWidth) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.preventDefault();
            el.scrollLeft += e.deltaY;
        }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [episodeSections.length]);

  const safeShowNotice = (msg: string) => {
    if (artRef.current?.notice) {
        try { artRef.current.notice.show = msg; } catch (e) {}
    }
  };

  useEffect(() => {
    const loadDetails = async () => {
      if (!currentSource.api) return;
      loadDetailsRunningRef.current = true;
      setLoading(true);
      // 详情重载会重挂载播放器容器：先销毁旧槽位，避免实例挂在已卸载的 DOM 上
      destroyAllSlots();
      activeContainerIdxRef.current = 0;
      setActiveContainerIdx(0);
      setPlayList([]);
      setCurrentUrl('');
      hasAppliedHistorySeek.current = false; 
      setIsFavorited(isFavorite(movieId));
      skipConfigRef.current = getSkipConfig(movieId);
      setAltSources([]);
      setHasStartedSearch(false);
      setUpscaleLevel('off'); // 重置画质增强为关闭

      const historyItem = getMovieProgress(movieId);
      historyTimeRef.current = (historyItem?.currentTime && historyItem.currentTime > 5) ? historyItem.currentTime : 0;

      const data = await fetchVideoDetails(currentSource.api, movieId);
      const effective = data || (initialMovie && initialMovie.id === movieId ? initialMovie : null);
      if (effective) {
        setDetails(effective);
        const parsedEpisodes = parsePlayUrl(effective.vod_play_url || '');
        setPlayList(parsedEpisodes);
        
        if (historyItem?.currentEpisodeUrl) {
            const found = parsedEpisodes.find(ep => ep.url === historyItem.currentEpisodeUrl);
            if (found) setCurrentUrl(found.url);
            else if (parsedEpisodes.length > 0) {
                setCurrentUrl(parsedEpisodes[0].url);
                historyTimeRef.current = 0; 
            }
        } else if (parsedEpisodes.length > 0) {
            setCurrentUrl(parsedEpisodes[0].url);
        }
      }
      loadDetailsRunningRef.current = false;
      setLoading(false);
    };
    if (movieId) loadDetails();
  }, [movieId, currentSource.api, initialMovie]);

  const startAltSearch = () => {
      if (!details) return;
      setHasStartedSearch(true);
      const others = sources.filter(s => s.api !== currentSource.api);
      setAltSources(others.map(s => ({ source: s, status: 'searching' })));

      others.forEach(async (source) => {
        const start = Date.now();
        try {
            const res = await searchVideos(source.api, details.title);
            const latency = Date.now() - start;
            const match = res.find(m => m.title === details.title) || res.find(m => m.title.includes(details.title));
            
            setAltSources(prev => prev.map(item => {
                if (item.source.api === source.api) {
                    return {
                        ...item,
                        status: match ? 'success' : 'empty',
                        latency,
                        movie: match ? { ...match, sourceApi: source.api, sourceName: source.name } : undefined
                    };
                }
                return item;
            }));
        } catch (e) {
             setAltSources(prev => prev.map(item => {
                if (item.source.api === source.api) {
                    return { ...item, status: 'error', latency: Date.now() - start };
                }
                return item;
            }));
        }
    });
  };

  const handleCheckSources = () => {
      setShowSourceSelector(true);
      startAltSearch();
  };

  const sortedAltSources = useMemo(() => {
    const filtered = altSources.filter(s => s.status !== 'empty');
    return [...filtered].sort((a, b) => {
        if (a.status === 'success' && b.status !== 'success') return -1;
        if (a.status !== 'success' && b.status === 'success') return 1;
        if (a.status === 'searching' && b.status !== 'searching') return -1;
        if (a.status !== 'searching' && b.status === 'searching') return 1;
        if (a.status === 'success' && b.status === 'success') {
            return (a.latency || 0) - (b.latency || 0);
        }
        return 0;
    });
  }, [altSources]);

  const handleAltSourceClick = (alt: AltSourceStatus) => {
    if (alt.movie) {
        const movieWithSource = { ...alt.movie, sourceApi: alt.source.api, sourceName: alt.source.name };
        addToHistory(movieWithSource);
        onSelectMovie(movieWithSource);
        setShowSourceSelector(false);
    }
  };

  const handleFavoriteToggle = () => {
    if (details) {
        const res = toggleFavorite({ ...details, sourceApi: currentSource.api, sourceName: currentSource.name });
        setIsFavorited(res);
        safeShowNotice(res ? '✅ 已添加到收藏夹' : '⚠️ 已从收藏夹移除');
    }
  };

  const toggleTempAcceleration = () => {
      if (accConfig.enabled) { safeShowNotice('全局加速已开启'); return; }
      setIsTempAccelerationEnabled(!isTempAccelerationEnabled);
      safeShowNotice(!isTempAccelerationEnabled ? '已临时开启加速播放' : '已关闭临时加速');
  };

  const handleShare = () => {
      setShowShareModal(true);
      setIsCopied(false);
  };

  const getShareText = () => currentUrl || '';

  const copyShareText = async () => {
    const text = getShareText();
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const textArea = document.createElement("textarea");
        textArea.value = text;
        textArea.style.position = "fixed";
        textArea.style.left = "-9999px";
        document.body.appendChild(textArea);
        textArea.focus(); textArea.select();
        document.execCommand('copy');
        textArea.remove();
      }
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
      safeShowNotice('分享内容已复制');
    } catch (err) {}
  };

  const handleNextEpisode = () => {
    const list = playListRef.current;
    const current = currentUrlRef.current;
    const currentIndex = list.findIndex(ep => ep.url === current);
    if (currentIndex !== -1 && currentIndex < list.length - 1) {
        const nextEp = list[currentIndex + 1];
        const preloaded = !!preloadEnabledRef.current && Object.keys(slotsRef.current).some(k => {
            const s = slotsRef.current[Number(k)];
            return s && s.preload && s.url === nextEp.url;
        });
        if (preloaded) {
            // 命中后台已预加载的下一集：立即切换，无需等待
            safeShowNotice(`无缝切换: ${nextEp.name}`);
            historyTimeRef.current = 0;
            hasAppliedHistorySeek.current = true;
            setCurrentUrl(nextEp.url);
            return;
        }
        safeShowNotice(`即将播放: ${nextEp.name}`);
        setTimeout(() => { 
            historyTimeRef.current = 0; 
            hasAppliedHistorySeek.current = true; 
            setCurrentUrl(nextEp.url); 
        }, 500);
    } else {
        safeShowNotice('已是最后一集');
    }
  };

  const handlePrevEpisode = () => {
    const list = playListRef.current;
    const current = currentUrlRef.current;
    const currentIndex = list.findIndex(ep => ep.url === current);
    if (currentIndex > 0) {
        const prevEp = list[currentIndex - 1];
        safeShowNotice(`即将播放: ${prevEp.name}`);
        setTimeout(() => { 
            historyTimeRef.current = 0; 
            hasAppliedHistorySeek.current = true; 
            setCurrentUrl(prevEp.url); 
        }, 500);
    } else {
        safeShowNotice('已是第一集');
    }
  };

  const toggleAdBlock = () => {
      const newState = !enableAdBlock;
      setEnableAdBlock(newState);
      safeShowNotice(newState ? '已开启去广告 (尝试重载)' : '已关闭去广告 (加载原画)');
  };

  const handleSetIntro = () => {
      if(!artRef.current) return;
      const time = artRef.current.currentTime;
      const currentIntro = skipConfigRef.current.intro;
      const newIntro = currentIntro > 0 ? 0 : time;
      const config = { ...skipConfigRef.current, intro: newIntro };
      skipConfigRef.current = config;
      setSkipConfig(movieId, config);
      artRef.current.controls.update({
          name: 'skip-intro',
          html: getButtonHtml('片头', newIntro, newIntro > 0, '33, 150, 243')
      });
      safeShowNotice(newIntro > 0 ? `片头跳过点: ${Math.floor(newIntro)}s` : `已取消片头跳过`);
  };

  const handleSetOutro = () => {
      if(!artRef.current) return;
      const time = artRef.current.currentTime;
      const duration = artRef.current.duration || 0;
      if (duration <= 0) return;
      const offset = duration - time;
      const currentOutro = skipConfigRef.current.outroOffset;
      const newOutro = currentOutro > 0 ? 0 : offset;
      const config = { ...skipConfigRef.current, outroOffset: newOutro };
      skipConfigRef.current = config;
      setSkipConfig(movieId, config);
      artRef.current.controls.update({
          name: 'skip-outro',
          html: getButtonHtml('片尾', newOutro, newOutro > 0, '255, 152, 0')
      });
      safeShowNotice(newOutro > 0 ? `片尾跳过点已设为距结尾: ${Math.floor(newOutro)}s` : `已取消片尾跳过`);
  };

  const handleCycleSpeed = () => {
      if(!artRef.current) return;
      const rates = [1.0, 1.25, 1.5, 2.0];
      const current = artRef.current.playbackRate;
      const nextIdx = rates.findIndex(r => r > current);
      const next = nextIdx === -1 ? rates[0] : rates[nextIdx];
      artRef.current.playbackRate = next;
      safeShowNotice(`倍速: ${next}x`);
  };

  const handleToggleFullscreen = () => {
      const art = artRef.current;
      if (!art) return;
      // 原生 Fullscreen API 不可用时（部分 Android WebView/H5 壳）退化为网页全屏，避免弹出“不支持全屏”
      if (isNativeFullscreenSupported()) {
          art.fullscreen = !art.fullscreen;
      } else {
          art.fullscreenWeb = !art.fullscreenWeb;
      }
  };
  
  const cycleUpscale = () => {
      const nextLevel = upscaleLevel === 'off' ? 'low' : 'off';
      setUpscaleLevel(nextLevel);

      if (artRef.current && artRef.current.video) {
          // 清除所有可能存在的等级类名
          artRef.current.video.classList.remove('anime4k-low', 'anime4k-medium', 'anime4k-high');
          
          if (nextLevel === 'low') {
              artRef.current.video.classList.add('anime4k-low');
          }
          
          safeShowNotice(nextLevel === 'low' ? '画质增强' : '关闭');
      }
  };

  const getUpscaleLabel = () => {
      return upscaleLevel === 'low' ? '画质增强' : '画质';
  };

  const handleCast = () => {
      setShowCastModal(true);
      setCastSearching(true);
      // 模拟搜索延迟
      setTimeout(() => setCastSearching(false), 1500);
  };

  const handleAirPlay = () => {
      if (artRef.current && artRef.current.video && artRef.current.video.webkitShowPlaybackTargetPicker) {
          artRef.current.video.webkitShowPlaybackTargetPicker();
      } else {
          safeShowNotice('您的设备不支持原生 AirPlay，请尝试 Web Video Caster');
      }
      setShowCastModal(false);
  };

  const launchWVC = () => {
      if (!currentUrl) return;
      const title = details?.title || '视频';
      const poster = details?.image || '';
      // Web Video Caster URL Scheme
      const wvcUrl = `wvc-x-callback://open?url=${encodeURIComponent(currentUrl)}&title=${encodeURIComponent(title)}&poster=${encodeURIComponent(poster)}&secure_uri=true`;
      
      // 尝试唤起
      const start = Date.now();
      window.location.href = wvcUrl;
      
      // 检测是否唤起成功 (仅针对 Android/PC，iOS 通常会弹窗提示)
      // 如果 2秒内页面没有隐藏 (即没有跳转到 APP)，则认为唤起失败
      setTimeout(() => {
          // @ts-ignore
          if (document.hidden || document.webkitHidden) return;
          
          // 唤起失败，显示下载提示模态框
          setShowWVCInstallModal(true);
      }, 2000);

      safeShowNotice('正在唤起 Web Video Caster...');
      setShowCastModal(false);
  };

  const handleCopyWVCUrl = async () => {
      const downloadUrl = 'https://chenhua.lanzouu.com/izfyF3ixvlhe';
      try {
          if (navigator.clipboard && window.isSecureContext) {
              await navigator.clipboard.writeText(downloadUrl);
          } else {
              const textArea = document.createElement("textarea");
              textArea.value = downloadUrl;
              textArea.style.position = "fixed";
              textArea.style.left = "-9999px";
              document.body.appendChild(textArea);
              textArea.focus();
              textArea.select();
              document.execCommand('copy');
              textArea.remove();
          }
          safeShowNotice('已复制链接，请在浏览器里粘贴使用。');
          setShowWVCInstallModal(false);
      } catch (err) {
          console.error('Copy failed', err);
          safeShowNotice('复制失败，请手动复制');
      }
  };

  const handleVideoReady = (art: any) => {
    if (historyTimeRef.current > 5 && !hasAppliedHistorySeek.current) {
        art.currentTime = historyTimeRef.current;
        hasAppliedHistorySeek.current = true;
        if (art.notice) art.notice.show = `已自动恢复播放进度`;
    } else {
        const config = skipConfigRef.current;
        if (config.intro > 1) {
            art.currentTime = config.intro;
            if (art.notice) art.notice.show = `已自动跳过片头`;
        }
    }
    if (isWebFullscreenRef.current) art.fullscreenWeb = true;
    if (isFullscreenRef.current) art.fullscreen = true;
    
    // 应用当前画质增强状态
    art.video.classList.remove('anime4k-low', 'anime4k-medium', 'anime4k-high');
    if (upscaleLevel !== 'off') {
        art.video.classList.add(`anime4k-${upscaleLevel}`);
    }

    // 同一播放器实例可能多次触发 ready，手势只绑定一次
    if ((art as any).__swipeGestureBound) return;
    (art as any).__swipeGestureBound = true;

    const container: HTMLElement = art.template.$container;
    const getEnhanceFilter = () => {
        const cls = ['anime4k-low', 'anime4k-medium', 'anime4k-high']
            .find(c => art.video?.classList?.contains(c));
        return cls ? `url(#${cls})` : '';
    };

    const applyBrightness = (value: number) => {
        const clamped = Math.min(Math.max(value, 0), 1);
        const current = getScreenBrightness();
        if (originalSystemBrightnessRef.current === null && current !== null) {
            originalSystemBrightnessRef.current = current;
        }
        let systemApplied = false;
        if (current !== null) {
            const target = MIN_SYSTEM_BRIGHTNESS + clamped * (1 - MIN_SYSTEM_BRIGHTNESS);
            systemApplied = setScreenBrightness(target);
        }
        const enhance = getEnhanceFilter();
        if (systemApplied) {
            // 系统亮度生效时不再叠加视频滤镜，避免重复变暗
            if (art.video) art.video.style.filter = enhance;
        } else if (art.video) {
            // 系统亮度不可写（如桌面浏览器）时降级为视频画面亮度
            const visual = Math.max(0.25, clamped);
            art.video.style.filter = `${enhance} brightness(${visual})`.trim();
            brightnessRef.current = clamped;
            return visual;
        }
        brightnessRef.current = clamped;
        return clamped;
    };

    const isInteractiveTarget = (target: EventTarget | null) => {
        const el = target as HTMLElement | null;
        return !!el?.closest?.('.art-controls, .art-ep-layer-box, .art-setting, .art-menu, .art-contextmenu, button, input');
    };

    const beginSwipe = (clientX: number, clientY: number, target: EventTarget | null) => {
        if (isInteractiveTarget(target)) return;
        const { width, height } = container.getBoundingClientRect();
        const EDGE_MARGIN = 50;
        if (clientY > height - EDGE_MARGIN || clientY < EDGE_MARGIN) return;
        swipeRef.current.startX = clientX;
        swipeRef.current.startY = clientY;
        swipeRef.current.axisChecked = false;
        if (clientX < width / 2) {
            swipeRef.current.type = 'brightness';
            const current = getScreenBrightness();
            swipeRef.current.startVal = current !== null
                ? Math.min(1, Math.max(0, (current - MIN_SYSTEM_BRIGHTNESS) / (1 - MIN_SYSTEM_BRIGHTNESS)))
                : brightnessRef.current;
        } else {
            swipeRef.current.type = 'volume';
            swipeRef.current.startVal = art.muted ? 0 : art.volume;
        }
    };

    const moveSwipe = (clientX: number, clientY: number, prevent?: () => void) => {
        const sw = swipeRef.current;
        if (!sw.type) return;
        const { height } = container.getBoundingClientRect();
        const deltaY = sw.startY - clientY;
        const deltaX = sw.startX - clientX;
        if (!sw.axisChecked) {
            // 横向滑动交给播放器内置进度手势，避免亮度/音量提示抢占进度条
            if (Math.abs(deltaX) > Math.abs(deltaY)) { sw.type = null; return; }
            if (Math.abs(deltaY) < 6) return;
            sw.axisChecked = true;
        }
        const newVal = Math.min(Math.max(sw.startVal + deltaY / (height / 2), 0), 1);
        if (sw.type === 'brightness') {
            const applied = applyBrightness(newVal);
            if (art.notice) art.notice.show = `亮度: ${Math.round(applied * 100)}%`;
        } else {
            if (art.muted) art.muted = false;
            art.volume = newVal;
            if (art.notice) art.notice.show = `音量: ${Math.round(newVal * 100)}%`;
        }
        prevent?.();
    };

    const endSwipe = () => {
        swipeRef.current.type = null;
        swipeRef.current.axisChecked = false;
    };

    // 触摸滑动：全屏与非全屏均可，左半屏亮度、右半屏音量
    art.events.proxy(container, 'touchstart', (e: TouchEvent) => {
        if (e.touches.length !== 1) return;
        beginSwipe(e.touches[0].clientX, e.touches[0].clientY, e.target);
    });
    art.events.proxy(container, 'touchmove', (e: TouchEvent) => {
        if (!swipeRef.current.type || e.touches.length !== 1) return;
        const before = swipeRef.current.type;
        moveSwipe(e.touches[0].clientX, e.touches[0].clientY);
        if (swipeRef.current.type === before) e.preventDefault();
    });
    art.events.proxy(container, 'touchend', endSwipe);
    art.events.proxy(container, 'touchcancel', endSwipe);

    // 鼠标上下拖拽：PC / 电视端鼠标同样可调节
    art.events.proxy(container, 'mousedown', (e: MouseEvent) => {
        if (e.button !== 0) return;
        beginSwipe(e.clientX, e.clientY, e.target);
    });
    art.events.proxy(document, 'mousemove', (e: MouseEvent) => {
        if (!swipeRef.current.type) return;
        moveSwipe(e.clientX, e.clientY, () => e.preventDefault());
    });
    art.events.proxy(document, 'mouseup', endSwipe);
  };

  const handleControlKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let handled = false;
    switch(e.key) {
        case 'ArrowRight':
            if (index % 5 < 4) {
                controlButtonsRef.current[index + 1]?.focus();
                handled = true;
            } else {
                const activeEp = document.querySelector('.art-ep-item.active') as HTMLElement;
                const firstEp = document.querySelector('.art-ep-item') as HTMLElement;
                if (activeEp || firstEp) {
                    (activeEp || firstEp).focus();
                    handled = true;
                }
            }
            break;
        case 'ArrowLeft':
            if (index % 5 > 0) {
                 controlButtonsRef.current[index - 1]?.focus();
                 handled = true;
            }
            break;
        case 'ArrowDown':
            if (index < 5) {
                controlButtonsRef.current[index + 5]?.focus();
                handled = true;
            } else {
                const shareBtn = shareButtonRef.current;
                if(shareBtn) shareBtn.focus();
                handled = true;
            }
            break;
        case 'ArrowUp':
            if (index >= 5) {
                controlButtonsRef.current[index - 5]?.focus();
                handled = true;
            } else {
                 const backBtn = document.querySelector('header button[title="返回上一页"]') as HTMLElement || 
                                 document.querySelector('header .group') as HTMLElement; 
                 if (backBtn) {
                     backBtn.focus();
                     handled = true;
                 }
            }
            break;
    }

    if (handled) {
        e.preventDefault();
        e.stopPropagation();
    }
  };

  const handleShareKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
        e.preventDefault();
        controlButtonsRef.current[5]?.focus(); 
    } else if (e.key === 'ArrowRight') {
         e.preventDefault();
         favoriteButtonRef.current?.focus();
    }
  };

  const handleFavoriteKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
         e.preventDefault();
         controlButtonsRef.current[6]?.focus(); 
    } else if (e.key === 'ArrowLeft') {
         e.preventDefault();
         shareButtonRef.current?.focus();
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const activeEp = document.querySelector('.art-ep-item.active') as HTMLElement;
        const firstEp = document.querySelector('.art-ep-item') as HTMLElement;
        (activeEp || firstEp)?.focus();
    }
  };

  const focusCurrentSection = () => {
      if (episodeSections.length > 0) {
          const btn = sectionButtonsRef.current[currentSectionIndex] || sectionButtonsRef.current[0];
          if (btn) {
              btn.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
              btn.focus();
              return true;
          }
      }
      return false;
  };

  const handleAccButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (focusCurrentSection()) return;
        const firstEp = document.querySelector('.bg-white .art-ep-list .art-ep-item') as HTMLElement;
        if (firstEp) firstEp.focus();
    } else if (e.key === 'ArrowLeft') {
         e.preventDefault();
         const backBtn = document.querySelector('header button[title="返回上一页"]') as HTMLElement;
         if (backBtn) backBtn.focus();
    }
  };

  const handleSectionTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const nextIdx = idx + (e.key === 'ArrowRight' ? 1 : -1);
          if (nextIdx >= 0 && nextIdx < episodeSections.length) {
              setCurrentSectionIndex(nextIdx);
              const btn = sectionButtonsRef.current[nextIdx];
              if (btn) {
                  btn.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
                  btn.focus();
              }
          }
      } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          accButtonRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          const firstEp = document.querySelector('.bg-white .art-ep-list .art-ep-item') as HTMLElement;
          if (firstEp) firstEp.focus();
      }
  };

  const handleEpisodeItemKeyDown = (e: React.KeyboardEvent, index: number) => {
      if (e.key === 'ArrowUp') {
          if (index < 5) {
               e.preventDefault();
               if (!focusCurrentSection()) accButtonRef.current?.focus();
          }
      }
  };

  useEffect(() => {
    if (showSourceSelector && sortedAltSources.length > 0) {
        const active = document.activeElement;
        if (sourceListRef.current && !sourceListRef.current.contains(active)) {
             setTimeout(() => {
                 const firstBtn = sourceListRef.current?.querySelector('button:not([disabled])') as HTMLElement;
                 if (firstBtn) firstBtn.focus();
                 else {
                     const closeBtn = document.querySelector('.fixed .p-4 button') as HTMLElement;
                     if (closeBtn) closeBtn.focus();
                 }
             }, 100);
        }
    }
  }, [showSourceSelector, sortedAltSources]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
        if (!artRef.current) return;
        
        const isFullscreen = artRef.current.fullscreen || artRef.current.fullscreenWeb;
        
        if (e.key === 'Enter') {
             if (isFullscreen) {
                 const isControlsVisible = artRef.current.template.$player.classList.contains('art-hover');
                 
                 if (!isControlsVisible) {
                     e.preventDefault();
                     e.stopPropagation();
                     artRef.current.template.$player.classList.add('art-hover');
                     artRef.current.emit('mousemove');
                     return;
                 }
                 
                 const tagName = document.activeElement?.tagName?.toLowerCase();
                 if (tagName !== 'button' && tagName !== 'input' && tagName !== 'textarea') {
                     e.preventDefault();
                     artRef.current.toggle();
                 }
             }
             return;
        }

        const tagName = document.activeElement?.tagName?.toLowerCase();
        if (tagName === 'input' || tagName === 'textarea' || tagName === 'button') return;

        if (e.key === 'ArrowRight') {
            e.preventDefault();
            artRef.current.currentTime = Math.min(artRef.current.currentTime + 10, artRef.current.duration);
            safeShowNotice(`快进: ${Math.floor(artRef.current.currentTime)}s`);
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            artRef.current.currentTime = Math.max(artRef.current.currentTime - 10, 0);
            safeShowNotice(`快退: ${Math.floor(artRef.current.currentTime)}s`);
        } else if (e.key === ' ') {
            e.preventDefault();
            artRef.current.toggle();
        }
    };
    
    window.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, true);
  }, []);

  // ---------- 播放器实例与预加载槽位管理 ----------
  const destroySlot = (idx: number) => {
      const slot = slotsRef.current[idx];
      if (!slot) return;
      try { slot.art?.pause?.(); } catch (e) {}
      try { slot.art?.destroy?.(false); } catch (e) {}
      if (slot.blobUrl) {
          try { URL.revokeObjectURL(slot.blobUrl); } catch (e) {}
      }
      delete slotsRef.current[idx];
      if (artRef.current === slot.art) artRef.current = null;
      if (episodeLayerRef.current === slot.layerEl) episodeLayerRef.current = null;
  };

  const destroyAllSlots = () => {
      preloadGenerationRef.current++;
      pendingPreloadRef.current = {};
      Object.keys(slotsRef.current).forEach(k => destroySlot(Number(k)));
      slotsRef.current = {};
      artRef.current = null;
      episodeLayerRef.current = null;
      activeLoadedUrlRef.current = '';
      activeContainerIdxRef.current = 0;
  };

  const createArtInstance = (container: HTMLDivElement, url: string, isPreload: boolean) => {
      const ArtplayerConstructor = (window as any).Artplayer;
      const holder: { art: any; layerEl: HTMLElement | null; flags: { preload: boolean } } = {
          art: null,
          layerEl: null,
          flags: { preload: isPreload }
      };
      const art = new ArtplayerConstructor({
          container,
          url,
          type: 'm3u8',
          volume: 0.7,
          muted: isPreload,
          poster: details?.image, 
          autoplay: false,
          theme: '#2196F3',
          lang: 'zh-cn',
          lock: true,
          fastForward: true,
          screenshot: false,
          playbackRate: true,
          aspectRatio: true,
          fullscreen: isNativeFullscreenSupported(),
          fullscreenWeb: true,
          miniProgressBar: true,
          mutex: true,
          backdrop: true,
          playsInline: true,
          autoSize: false,
          autoMini: false,
          setting: true,
          pip: false,
          airplay: false,
          icons: {
              loading: `<div class="art-buffering-animation"><div class="ring-glow"></div><div class="ring-outer"></div><div class="ring-inner"></div><div class="icon-center"><i class="material-icons-round" style="font-size: 26px; color: #3b82f6;">smart_display</i></div></div>`,
          },
          customType: {
              m3u8: function (video: HTMLVideoElement, mediaUrl: string, artInstance: any) {
                  const preloadMode = holder.flags.preload;
                  if (window.Hls && window.Hls.isSupported()) {
                      const cleanLoader = createCleanPlaylistLoader(() => enableAdBlockRef.current);
                      const prefetchLoader = createPrefetchFragmentLoader();
                      const hls = new window.Hls({
                          ...(preloadMode ? PRELOAD_HLS_CONFIG : HLS_CONFIG),
                          ...(cleanLoader ? { pLoader: cleanLoader } : {}),
                          ...(prefetchLoader ? { fLoader: prefetchLoader } : {})
                      });
                      hls.loadSource(mediaUrl);
                      hls.attachMedia(video);
                      artInstance.hls = hls;
                      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                          if (!holder.flags.preload || artRef.current === artInstance) {
                              if (playbackRateRef.current !== 1) artInstance.playbackRate = playbackRateRef.current;
                              artInstance.play().catch(() => {});
                          }
                      });
                      if (preloadMode) {
                          // 预加载实例：缓冲达到约 30 秒后停止继续下载，避免浪费流量
                          hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
                              try {
                                  if (!holder.flags.preload) return;
                                  const buffered = artInstance.video && artInstance.video.buffered;
                                  if (buffered && buffered.length > 0 && buffered.end(buffered.length - 1) >= PRELOAD_BUFFER_SECONDS - 0.5) {
                                      hls.stopLoad();
                                      artInstance.__preloadStopped = true;
                                  }
                              } catch (e) {}
                          });
                      }
                  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                      video.src = mediaUrl;
                  }
              }
          },
          layers: [
              {
                  name: 'episode-layer',
                  html: generateEpisodeLayerHtml(playListRef.current, currentUrlRef.current, currentSectionIndex),
                  class: 'art-ep-layer-box',
                  style: {
                      display: 'none',
                      position: 'absolute',
                      top: '0',
                      right: '0',
                      bottom: '60px', 
                      width: '300px',
                      maxWidth: '80%',
                      backgroundColor: 'rgba(20, 20, 20, 0.95)',
                      backdropFilter: 'blur(10px)',
                      zIndex: 200, 
                      flexDirection: 'column',
                      padding: '20px',
                      overflow: 'hidden',
                      transform: 'translateX(0)',
                      borderLeft: '1px solid rgba(255,255,255,0.1)'
                  },
                  mounted: function($el: HTMLElement) {
                      holder.layerEl = $el;
                      if (artRef.current === holder.art) episodeLayerRef.current = $el;
                      $el.addEventListener('click', (e) => {
                          const target = e.target as HTMLElement;
                          const item = target.closest('.art-ep-item');
                          const tab = target.closest('.art-ep-tab');
                          if (target === $el) {
                               $el.style.display = 'none';
                               return;
                          }
                          if (tab) {
                              const idx = Number((tab as HTMLElement).dataset.index);
                              if (!isNaN(idx)) setCurrentSectionIndex(idx);
                              return;
                          }
                          if (item) {
                               const url = (item as HTMLElement).dataset.url;
                               if (url && url !== currentUrlRef.current) {
                                    historyTimeRef.current = 0;
                                    hasAppliedHistorySeek.current = true;
                                    setCurrentUrl(url);
                                    $el.style.display = 'none';
                               }
                          }
                      });
                  }
              }
          ],
          controls: [
              {
                  name: 'skip-intro',
                  position: 'right',
                  html: getButtonHtml('片头', skipConfigRef.current.intro, skipConfigRef.current.intro > 0, '33, 150, 243'),
                  tooltip: '设置/取消 片头跳过点',
                  click: function () {
                      const art = artRef.current;
                      if (!art) return;
                      const time = art.currentTime;
                      const currentIntro = skipConfigRef.current.intro;
                      const newIntro = currentIntro > 0 ? 0 : time;
                      const config = { ...skipConfigRef.current, intro: newIntro };
                      skipConfigRef.current = config;
                      setSkipConfig(movieId, config);
                      art.controls.update({
                          name: 'skip-intro',
                          html: getButtonHtml('片头', newIntro, newIntro > 0, '33, 150, 243')
                      });
                      if (art.notice) art.notice.show = newIntro > 0 ? `片头跳过点已设为: ${Math.floor(newIntro)}s` : `已取消片头跳过`;
                  },
              },
              {
                  name: 'skip-outro',
                  position: 'right',
                  html: getButtonHtml('片尾', skipConfigRef.current.outroOffset, skipConfigRef.current.outroOffset > 0, '255, 152, 0'),
                  tooltip: '设置/取消 片尾跳过点',
                  click: function () {
                      const art = artRef.current;
                      if (!art) return;
                      const time = art.currentTime;
                      const duration = art.duration || 0;
                      if (duration <= 0) return;
                      const offset = duration - time;
                      const currentOutro = skipConfigRef.current.outroOffset;
                      const newOutro = currentOutro > 0 ? 0 : offset;
                      const config = { ...skipConfigRef.current, outroOffset: newOutro };
                      skipConfigRef.current = config;
                      setSkipConfig(movieId, config);
                      art.controls.update({
                          name: 'skip-outro',
                          html: getButtonHtml('片尾', newOutro, newOutro > 0, '255, 152, 0')
                      });
                      if (art.notice) art.notice.show = newOutro > 0 ? `片尾跳过点已设为距结尾: ${Math.floor(newOutro)}s` : `已取消片尾跳过`;
                  },
              },
              {
                  name: 'show-episodes',
                  position: 'right',
                  html: `<div style="display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:13px;padding:4px 8px;border-radius:4px;background:rgba(255,255,255,0.15);color:white;transition:all 0.2s;">选集</div>`,
                  tooltip: '选集列表',
                  click: function () {
                      const art = artRef.current;
                      let layer = episodeLayerRef.current;
                      if (!layer && art && art.template) layer = art.template.$container.querySelector('.art-ep-layer-box');
                      if (layer) layer.style.display = (layer.style.display === 'none' || !layer.style.display) ? 'flex' : 'none';
                  }
              }
          ],
      });
      holder.art = art;
      art.__flags = holder.flags;
      if (!isPreload) artRef.current = art;
      art.on('ready', () => {
          if (artRef.current === art) handleVideoReady(art);
      });
      art.on('fullscreen', (state: boolean) => { if (artRef.current === art) isFullscreenRef.current = state; });
      art.on('fullscreenWeb', (state: boolean) => { if (artRef.current === art) isWebFullscreenRef.current = state; });
      art.on('video:ratechange', () => { if (artRef.current === art) playbackRateRef.current = art.playbackRate; });
      art.on('video:timeupdate', () => {
          if (artRef.current !== art) return;
          const time = art.currentTime;
          const duration = art.duration;
          if (time > 5) {
              const url = currentUrlRef.current;
              const ep = playListRef.current.find(item => item.url === url);
              updateHistoryProgress(movieId, time, url, ep?.name);
          }
          const config = skipConfigRef.current;
          if (config.outroOffset > 0 && duration > 0 && (duration - time) <= config.outroOffset) {
              if (Math.abs(duration - time) > 1.5) {
                   art.currentTime = duration;
                   if (art.notice) art.notice.show = `自动跳过片尾`;
              }
          }
      });
      art.on('video:ended', () => {
          if (artRef.current === art) handleNextEpisode();
      });
      return holder;
  };

  // 后台启动一个预加载槽位（缓冲约 30 秒）
  const startPreloadSlot = async (containerIdx: number, url: string) => {
      const gen = preloadGenerationRef.current;
      pendingPreloadRef.current[containerIdx] = url;
      try {
          let artReady = await waitForGlobal('Artplayer', 5000);
          let hlsReady = await waitForGlobal('Hls', 5000);
          if (!artReady) { await loadScript(resolveAssetUrl('./js/artplayer.js')); artReady = await waitForGlobal('Artplayer', 10000); }
          if (!hlsReady) { await loadScript(resolveAssetUrl('./js/hls.min.js')); hlsReady = await waitForGlobal('Hls', 10000); }
          if (gen !== preloadGenerationRef.current || !preloadEnabledRef.current) return;

          const container = containerRefs.current[containerIdx];
          if (!container || containerIdx === activeContainerIdxRef.current || slotsRef.current[containerIdx]) return;
          if (pendingPreloadRef.current[containerIdx] !== url) return;

          let finalUrl = url;
          if (effectiveAccEnabled && accConfig.url) {
              const prefix = accConfig.url.endsWith('/') ? accConfig.url.slice(0, -1) : accConfig.url;
              finalUrl = `${prefix}/${url}`;
          }
          let blobUrl: string | null = null;
          if (enableAdBlock && url.includes('.m3u8')) {
              try {
                  const result = await fetchAndCleanM3u8(finalUrl);
                  if (gen !== preloadGenerationRef.current || !preloadEnabledRef.current) return;
                  if (result.removedCount > 0) {
                      blobUrl = URL.createObjectURL(new Blob([result.content], { type: 'application/vnd.apple.mpegurl' }));
                      finalUrl = blobUrl;
                  }
              } catch (e) {}
          }
          if (gen !== preloadGenerationRef.current || !preloadEnabledRef.current) {
              if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }
              return;
          }
          if (containerIdx === activeContainerIdxRef.current || slotsRef.current[containerIdx]) {
              if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }
              return;
          }
          const holder = createArtInstance(container, finalUrl, true);
          slotsRef.current[containerIdx] = {
              containerIdx,
              url,
              art: holder.art,
              layerEl: holder.layerEl,
              blobUrl,
              preload: true,
          };
      } catch (e) {
          console.warn('[preload] 预加载失败:', e);
      } finally {
          if (pendingPreloadRef.current[containerIdx] === url) delete pendingPreloadRef.current[containerIdx];
      }
  };

  // 将预加载槽位无缝切换为当前活动播放器
  const activatePreloadedSlot = (targetIdx: number, url: string) => {
      const newSlot = slotsRef.current[targetIdx];
      if (!newSlot || !newSlot.art) return false;
      const oldIdx = activeContainerIdxRef.current;
      if (oldIdx !== targetIdx) {
          destroySlot(oldIdx);
      }
      activeContainerIdxRef.current = targetIdx;
      activeLoadedUrlRef.current = url;
      artRef.current = newSlot.art;
      episodeLayerRef.current = newSlot.layerEl;
      newSlot.preload = false;
      try { if (newSlot.art.__flags) newSlot.art.__flags.preload = false; } catch (e) {}
      setActiveContainerIdx(targetIdx);

      const art = newSlot.art;
      try {
          const wasStopped = !!art.__preloadStopped;
          art.__preloadStopped = false;
          art.muted = false;
          art.volume = 0.7;
          if (art.video) { art.video.muted = false; art.video.volume = 0.7; }
          if (playbackRateRef.current !== 1) art.playbackRate = playbackRateRef.current;
          if (wasStopped && art.hls) { try { art.hls.startLoad(); } catch (e) {} }
          const playPromise = art.play();
          if (playPromise && playPromise.catch) playPromise.catch(() => {});
      } catch (e) {}
      handleVideoReady(art);
      if (episodeLayerRef.current) {
          episodeLayerRef.current.innerHTML = generateEpisodeLayerHtml(playListRef.current, url, currentSectionIndex);
      }
      return true;
  };

  useEffect(() => {
    // 切换影片或卸载时销毁所有播放器槽位
    destroyAllSlots();
    setActiveContainerIdx(0);
    return () => {
        destroyAllSlots();
    };
  }, [movieId]);

  // 后台预加载后 3 集，每集约 30 秒
  useEffect(() => {
    preloadGenerationRef.current++;
    pendingPreloadRef.current = {};

    if (!preloadEnabled) {
        Object.keys(slotsRef.current).forEach(k => {
            const idx = Number(k);
            if (slotsRef.current[idx]?.preload) destroySlot(idx);
        });
        return;
    }
    if (!details || playList.length === 0 || !currentUrl) return;

    const currentIndex = playList.findIndex(ep => ep.url === currentUrl);
    if (currentIndex === -1) return;

    const nextEpisodes = playList.slice(currentIndex + 1, currentIndex + 1 + PRELOAD_EPISODE_COUNT);
    const wanted = new Set(nextEpisodes.map(e => e.url));

    // 清理已经不在“后 3 集”窗口内的预加载播放器
    // 注意：保留 url === currentUrl 的槽位，等待随后的 playVideo 效果把它激活为当前播放器
    Object.keys(slotsRef.current).forEach(k => {
        const idx = Number(k);
        const slot = slotsRef.current[idx];
        if (slot && slot.preload && !wanted.has(slot.url) && slot.url !== currentUrl) {
            destroySlot(idx);
        }
    });

    const activeIdx = activeContainerIdxRef.current;
    nextEpisodes.forEach(ep => {
        const exists = Object.keys(slotsRef.current).some(k => {
            const idx = Number(k);
            const s = slotsRef.current[idx];
            return s && s.url === ep.url && (s.preload || idx === activeIdx);
        });
        if (exists) return;
        const isLoading = Object.keys(pendingPreloadRef.current).some(k => pendingPreloadRef.current[Number(k)] === ep.url);
        if (isLoading) return;
        const freeIdx = Array.from({ length: PLAYER_SLOT_COUNT }, (_, i) => i).find(
            i => i !== activeIdx && !slotsRef.current[i] && !pendingPreloadRef.current[i]
        );
        if (freeIdx === undefined) return;
        startPreloadSlot(freeIdx, ep.url);
    });
  }, [preloadEnabled, currentUrl, playList, activeContainerIdx, details, movieId, effectiveAccEnabled, enableAdBlock]);

  useEffect(() => {
    if (!loading && details) {
        const timer = setTimeout(() => {
             if (document.activeElement && document.activeElement !== document.body) return;
             
             const fullscreenBtn = controlButtonsRef.current[4];
             if (fullscreenBtn) {
                 fullscreenBtn.focus();
             }
        }, 100);
        return () => clearTimeout(timer);
    }
  }, [loading, details]);

  useEffect(() => {
    if (loadDetailsRunningRef.current) return;
    if (!currentUrl) return;
    const activeIdx = activeContainerIdxRef.current;
    if (!containerRefs.current[activeIdx]) return;
    let cleanTimeoutId: any = null;
    let isMounted = true;

    const playVideo = async () => {
        setCleanStatus('');

        // 当前集已加载/已由预加载槽激活
        if (activeLoadedUrlRef.current === currentUrl && artRef.current) {
            if (episodeLayerRef.current) {
                episodeLayerRef.current.innerHTML = generateEpisodeLayerHtml(playListRef.current, currentUrlRef.current, currentSectionIndex);
            }
            return;
        }

        // 命中后台预加载槽位：直接无缝切换到已缓冲好的播放器
        if (preloadEnabledRef.current) {
            const hitIdx = Object.keys(slotsRef.current).map(Number).find(i => {
                const s = slotsRef.current[i];
                return s && s.preload && s.url === currentUrl && i !== activeContainerIdxRef.current;
            });
            if (hitIdx !== undefined) {
                activatePreloadedSlot(hitIdx, currentUrl);
                return;
            }
        }

        // 常规加载：复用活动播放器或创建新播放器
        const activeSlotBefore = slotsRef.current[activeContainerIdxRef.current];
        if (activeSlotBefore?.blobUrl) {
            try { URL.revokeObjectURL(activeSlotBefore.blobUrl); } catch (e) {}
            activeSlotBefore.blobUrl = null;
        }

        let finalUrl = currentUrl;
        if (effectiveAccEnabled && accConfig.url) {
            const prefix = accConfig.url.endsWith('/') ? accConfig.url.slice(0, -1) : accConfig.url;
            finalUrl = `${prefix}/${currentUrl}`;
        }

        let createdBlobUrl: string | null = null;
        if (enableAdBlock && currentUrl.includes('.m3u8')) {
            try {
                setCleanStatus('流处理中...');
                const result = await fetchAndCleanM3u8(finalUrl);
                if (isMounted && result.removedCount > 0) {
                    const blob = new Blob([result.content], { type: 'application/vnd.apple.mpegurl' });
                    finalUrl = URL.createObjectURL(blob);
                    createdBlobUrl = finalUrl;
                    setCleanStatus(`✅ 已去除广告`);
                    cleanTimeoutId = setTimeout(() => { if (isMounted) setCleanStatus(''); }, 5000);
                } else if (isMounted) setCleanStatus('');
            } catch (e) { if (isMounted) setCleanStatus(''); }
        }

        if (!isMounted) {
            if (createdBlobUrl) { try { URL.revokeObjectURL(createdBlobUrl); } catch (e) {} }
            return;
        }
        if (activeLoadedUrlRef.current === currentUrl && artRef.current) {
            if (createdBlobUrl) { try { URL.revokeObjectURL(createdBlobUrl); } catch (e) {} }
            return;
        }

        try {
            let artReady = await waitForGlobal('Artplayer', 5000);
            let hlsReady = await waitForGlobal('Hls', 5000);
            if (!artReady) { await loadScript(resolveAssetUrl('./js/artplayer.js')); artReady = await waitForGlobal('Artplayer', 10000); }
            if (!hlsReady) { await loadScript(resolveAssetUrl('./js/hls.min.js')); hlsReady = await waitForGlobal('Hls', 10000); }

            if (!isMounted) {
                if (createdBlobUrl) { try { URL.revokeObjectURL(createdBlobUrl); } catch (e) {} }
                return;
            }
            if (!window.Artplayer) throw new Error("Artplayer load failed");

            if (artRef.current) {
                const curSlot = slotsRef.current[activeContainerIdxRef.current];
                if (curSlot) {
                    curSlot.blobUrl = createdBlobUrl;
                    curSlot.url = currentUrl;
                }
                await artRef.current.switchUrl(finalUrl);
                activeLoadedUrlRef.current = currentUrl;
                if (episodeLayerRef.current) {
                    episodeLayerRef.current.innerHTML = generateEpisodeLayerHtml(playListRef.current, currentUrl, currentSectionIndex);
                }
                handleVideoReady(artRef.current);
            } else {
                const container = containerRefs.current[activeContainerIdxRef.current];
                if (!container) throw new Error("Player container missing");
                const holder = createArtInstance(container, finalUrl, false);
                activeLoadedUrlRef.current = currentUrl;
                episodeLayerRef.current = holder.layerEl;
                slotsRef.current[activeContainerIdxRef.current] = {
                    containerIdx: activeContainerIdxRef.current,
                    url: currentUrl,
                    art: holder.art,
                    layerEl: holder.layerEl,
                    blobUrl: createdBlobUrl,
                    preload: false,
                };
            }
        } catch (e) { 
            console.error(e);
            setCleanStatus('播放器加载失败'); 
        }
    };
    playVideo();
    return () => {
        isMounted = false;
        if (cleanTimeoutId) clearTimeout(cleanTimeoutId);
    };
  }, [currentUrl, movieId, effectiveAccEnabled, enableAdBlock]);

  if (loading) {
      return (
        <div className="flex flex-col justify-center items-center h-[60vh] sm:h-[70vh] animate-fadeIn space-y-2">
            <div className="text-gray-400 text-sm animate-pulse flex items-center space-x-2">
                <Icon name="sync" className="animate-spin text-base" />
                正在加载资源...
            </div>
        </div>
      );
  }
  
  if (!details) return <div className="text-center py-20 text-red-500 font-bold">内容加载失败</div>;

  return (
    <div className="animate-fadeIn w-full flex flex-col">
       {/* 注入多级 SVG 滤镜定义 */}
       <svg width="0" height="0" style={{position: 'absolute', pointerEvents: 'none', opacity: 0}}>
         <defs>
           {/* 弱：平衡去噪 + 适度锐化 */}
           <filter id="anime4k-low" x="-20%" y="-20%" width="140%" height="140%">
             <feGaussianBlur in="SourceGraphic" stdDeviation="0.4" result="denoised"/>
             <feGaussianBlur in="denoised" stdDeviation="1.5" result="unsharp_mask"/>
             <feComposite in="denoised" in2="unsharp_mask" operator="arithmetic" k2="2.0" k3="-1.0" result="sharpened"/>
           </filter>
           
           {/* 中：强力去噪 + 明显锐化 */}
           <filter id="anime4k-medium" x="-20%" y="-20%" width="140%" height="140%">
             <feGaussianBlur in="SourceGraphic" stdDeviation="0.7" result="denoised"/>
             <feGaussianBlur in="denoised" stdDeviation="2.5" result="unsharp_mask"/>
             <feComposite in="denoised" in2="unsharp_mask" operator="arithmetic" k2="2.8" k3="-1.8" result="sharpened"/>
           </filter>
           
           {/* 强：深度去噪 + 激进锐化 */}
           <filter id="anime4k-high" x="-20%" y="-20%" width="140%" height="140%">
             <feGaussianBlur in="SourceGraphic" stdDeviation="1.0" result="denoised"/>
             <feGaussianBlur in="denoised" stdDeviation="4.0" result="unsharp_mask"/>
             <feComposite in="denoised" in2="unsharp_mask" operator="arithmetic" k2="3.8" k3="-2.8" result="sharpened"/>
           </filter>
         </defs>
       </svg>

       <style>{`
        .custom-scrollbar::-webkit-scrollbar { width: 4px; height: 4px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.2); border-radius: 4px; }
        .dark .custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.15); }

        /* 网页全屏兜底：旧版 Android WebView 不支持 inset 简写，改用 top/left/right/bottom 铺满视口 */
        .art-fullscreen-web {
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            width: 100% !important;
            height: 100% !important;
            z-index: 9999 !important;
        }
        
        .art-control-volume { display: none !important; }

        /* Anime4K 多级滤镜效果 */
        .anime4k-low {
            filter: url(#anime4k-low) !important;
            transition: filter 0.3s ease;
        }
        .anime4k-medium {
            filter: url(#anime4k-medium) !important;
            transition: filter 0.3s ease;
        }
        .anime4k-high {
            filter: url(#anime4k-high) !important;
            transition: filter 0.3s ease;
        }

        .art-loading-custom, .art-buffering-animation {
            position: relative;
            width: 80px;
            height: 80px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        /* ... existing styles ... */
        .ring-glow {
            position: absolute;
            top: 0; left: 0; right: 0; bottom: 0;
            background-color: rgba(59, 130, 246, 0.2);
            border-radius: 50%;
            filter: blur(12px);
            animation: ring-pulse 2s ease-in-out infinite;
        }
        .ring-outer {
            position: absolute;
            top: 0; left: 0; right: 0; bottom: 0;
            border: 2px solid transparent;
            border-top-color: rgba(59, 130, 246, 0.3);
            border-bottom-color: rgba(59, 130, 246, 0.3);
            border-radius: 50%;
            animation: art-spin 3s linear infinite;
        }
        .ring-inner {
            position: absolute;
            top: 8px; left: 8px; right: 8px; bottom: 8px;
            border: 2px solid transparent;
            border-left-color: #3b82f6;
            border-radius: 50%;
            animation: art-spin 1s ease-in-out infinite;
        }
        .icon-center {
            position: relative;
            z-index: 10;
            width: 44px;
            height: 44px;
            background-color: rgba(15, 23, 42, 0.9);
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            box-shadow: 0 4px 15px rgba(0, 0, 0, 0.3);
            border: 1px solid rgba(255, 255, 255, 0.1);
        }
        @keyframes art-spin { to { transform: rotate(360deg); } }
        @keyframes ring-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.6; transform: scale(1.1); } }
        
        .ep-section-scroll { scrollbar-width: thin; scrollbar-color: #94a3b8 transparent; }
        .ep-section-scroll::-webkit-scrollbar { height: 6px; }
        .ep-section-scroll::-webkit-scrollbar-track { background: rgba(148, 163, 184, 0.15); border-radius: 999px; }
        .ep-section-scroll::-webkit-scrollbar-thumb { background: #94a3b8; border-radius: 999px; }
        .ep-section-scroll::-webkit-scrollbar-thumb:hover { background: #64748b; }
        .dark .ep-section-scroll { scrollbar-color: #64748b transparent; }
        .dark .ep-section-scroll::-webkit-scrollbar-thumb { background: #64748b; }

        .art-ep-layer-box { display: flex !important; flex-direction: column; }
        .art-ep-tabs { display: flex; overflow-x: auto; padding-bottom: 6px; margin-bottom: 8px; flex-shrink: 0; white-space: nowrap; scroll-behavior: smooth; }
        .art-ep-tabs::-webkit-scrollbar { height: 6px; }
        .art-ep-tabs::-webkit-scrollbar-track { background: rgba(255,255,255,0.1); border-radius: 999px; }
        .art-ep-tabs::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.45); border-radius: 999px; }
        .art-ep-tab { cursor: pointer; padding: 2px 8px; border-radius: 4px; font-size: 12px; background: rgba(255,255,255,0.1); color: #aaa; transition: all 0.2s; margin-right: 6px; }
        .art-ep-tab.active { background: #2196F3; color: white; }
        .art-ep-list { display: flex; flex-wrap: wrap; overflow-y: auto; flex: 1; min-height: 0; padding-right: 4px; align-content: start; }
        
        .art-ep-item { 
            cursor: pointer; 
            padding: 8px 2px; 
            background: #f1f5f9; 
            color: #334155; 
            border-radius: 6px; 
            text-align: center; 
            font-size: 12px; 
            transition: all 0.2s; 
            width: calc(20% - 5px); 
            margin-bottom: 5px; 
            margin-right: 5px; 
            overflow: hidden; 
            text-overflow: ellipsis; 
            white-space: nowrap;
            border: 1px solid #e2e8f0;
        }
        
        .dark .art-ep-item, .art-ep-layer-box .art-ep-item {
            background: rgba(255,255,255,0.1); 
            color: #e2e8f0; 
            border: 1px solid transparent;
        }

        .art-ep-item.active, .dark .art-ep-item.active { 
            background: #2563eb; 
            color: white; 
            border-color: #2563eb;
        }

        @media (max-width: 640px) { 
            .art-ep-item { 
                width: calc(25% - 5px); 
            } 
        }
        
        @media (max-width: 500px) { 
            .art-ep-layer-box { width: 60% !important; padding: 10px !important; } 
        }
      `}</style>

      {/* 分享弹窗 */}
      {showShareModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
          <div className="absolute top-0 right-0 bottom-0 left-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowShareModal(false)}></div>
          <div className="relative bg-white dark:bg-slate-800 rounded-3xl p-6 w-full max-w-md shadow-2xl border border-gray-200 dark:border-gray-700 animate-fadeIn">
            <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-4 flex items-center space-x-2"><Icon name="share" className="text-blue-500" /><span>分享内容</span></h3>
            <textarea 
                readOnly 
                className="w-full h-32 bg-gray-100 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-xl p-3 text-xs font-mono mb-4 focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                value={getShareText()}
            />
            <button onClick={copyShareText} className={`w-full flex items-center justify-center space-x-2 py-3 rounded-xl font-bold transition-all ${isCopied ? 'bg-green-600 text-white' : 'bg-blue-600 text-white hover:bg-blue-700'}`}>
                <Icon name={isCopied ? "check_circle" : "content_copy"} /><span>{isCopied ? '已复制到剪贴板' : '一键复制'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 投屏模态框 */}
      {showCastModal && (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center sm:px-4">
          <div className="absolute top-0 right-0 bottom-0 left-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowCastModal(false)}></div>
          <div className="relative bg-white dark:bg-slate-800 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-6 shadow-2xl border-t sm:border border-gray-200 dark:border-gray-700 animate-fadeIn">
            <div className="flex justify-between items-center mb-6">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center space-x-2">
                    <Icon name="cast" className="text-blue-500" /><span>选择投屏设备</span>
                </h3>
                <button onClick={() => setShowCastModal(false)} className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors">
                    <Icon name="close" className="text-gray-500" />
                </button>
            </div>
            
            <div className="space-y-4 min-h-[200px]">
                {castSearching ? (
                    <div className="flex flex-col items-center justify-center py-10 space-y-4">
                        <div className="relative">
                            <div className="w-12 h-12 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin"></div>
                            <Icon name="radar" className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 text-blue-500 text-lg" />
                        </div>
                        <p className="text-sm text-gray-500 dark:text-gray-400 animate-pulse">正在搜索局域网设备 (DLNA/AirPlay)...</p>
                    </div>
                ) : (
                    <div className="space-y-3 animate-fadeIn">
                        <div className="text-xs text-gray-400 px-1">选择投屏方式</div>
                        
                        {/* Web Video Caster - DLNA/Chromecast 神器 */}
                        <button 
                            onClick={launchWVC}
                            className="w-full flex items-center justify-between p-4 rounded-xl bg-orange-50 dark:bg-orange-900/10 hover:bg-orange-100 dark:hover:bg-orange-900/20 border border-orange-100 dark:border-orange-800/30 transition-all group"
                        >
                            <div className="flex items-center space-x-4">
                                <div className="w-10 h-10 rounded-full bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center text-orange-600 dark:text-orange-400">
                                    <Icon name="rss_feed" />
                                </div>
                                <div className="text-left">
                                    <div className="font-bold text-gray-900 dark:text-white group-hover:text-orange-600 dark:group-hover:text-orange-400">Web Video Caster</div>
                                    <div className="text-xs text-gray-500 dark:text-gray-400">推荐 - 完美支持 DLNA / TV / 盒子</div>
                                </div>
                            </div>
                            <Icon name="chevron_right" className="text-gray-400 group-hover:text-orange-500" />
                        </button>

                        {/* AirPlay - Apple 专用 */}
                        <button 
                            onClick={handleAirPlay}
                            className="w-full flex items-center justify-between p-4 rounded-xl bg-gray-50 dark:bg-slate-700/50 hover:bg-blue-50 dark:hover:bg-blue-900/20 border border-gray-100 dark:border-gray-700 hover:border-blue-200 dark:hover:border-blue-800 transition-all group"
                        >
                            <div className="flex items-center space-x-4">
                                <div className="w-10 h-10 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-gray-600 dark:text-gray-300">
                                    <Icon name="airplay" />
                                </div>
                                <div className="text-left">
                                    <div className="font-bold text-gray-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400">AirPlay 投屏</div>
                                    <div className="text-xs text-gray-500 dark:text-gray-400">适用于 iPhone / iPad / Mac / Apple TV</div>
                                </div>
                            </div>
                            <Icon name="chevron_right" className="text-gray-400 group-hover:text-blue-500" />
                        </button>
                        
                        <div className="mt-4 p-3 rounded-lg bg-blue-50 dark:bg-blue-900/10 border border-blue-100 dark:border-blue-800/30">
                            <h4 className="text-[10px] font-bold text-blue-700 dark:text-blue-400 mb-1 flex items-center">
                                <Icon name="info" className="text-xs mr-1" /> 投屏指南
                            </h4>
                            <p className="text-[10px] text-blue-600/80 dark:text-blue-400/80 leading-relaxed">
                                1. 投屏前请确保手机和电视连接同一 WiFi。<br/>
                                2. 安卓设备请优先使用 Web Video Caster。<br/>
                                3. 苹果设备请使用 AirPlay 选项。
                            </p>
                        </div>
                    </div>
                )}
            </div>
          </div>
        </div>
      )}

      {/* WVC 安装提示模态框 */}
      {showWVCInstallModal && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center px-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowWVCInstallModal(false)}></div>
          <div className="relative bg-white dark:bg-slate-800 w-full max-w-sm rounded-2xl p-6 shadow-2xl border border-gray-200 dark:border-gray-700 animate-fadeIn">
            <div className="text-center space-y-4">
                <div className="w-12 h-12 bg-orange-100 dark:bg-orange-900/30 rounded-full flex items-center justify-center mx-auto text-orange-600 dark:text-orange-400">
                    <Icon name="priority_high" className="text-2xl" />
                </div>
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">未检测到 Web Video Caster</h3>
                <div className="text-sm text-gray-600 dark:text-gray-300 space-y-2">
                    <p>手机浏览器请使用电脑UA模式下载。</p>
                    <p className="font-mono text-xs bg-gray-100 dark:bg-slate-900 p-2 rounded break-all select-all">
                        https://chenhua.lanzouu.com/izfyF3ixvlhe
                    </p>
                </div>
                <div className="flex space-x-3 pt-2">
                    <button 
                        onClick={() => setShowWVCInstallModal(false)}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-200 dark:hover:bg-slate-600 transition-colors"
                    >
                        取消
                    </button>
                    <button 
                        onClick={handleCopyWVCUrl}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors shadow-lg shadow-blue-500/30"
                    >
                        复制链接
                    </button>
                </div>
            </div>
          </div>
        </div>
      )}

      {/* 首屏容器：包含播放器和控制栏，铺满屏幕剩余高度 */}
      <div className="flex flex-col h-[calc(100vh-4rem)] w-full bg-black relative">
          
          {/* 视频容器 (自适应高度) */}
          <div className="flex-1 relative w-full overflow-hidden">
             {Array.from({ length: PLAYER_SLOT_COUNT }, (_, idx) => (
                <div
                    key={idx}
                    ref={(el) => { containerRefs.current[idx] = el; }}
                    className="absolute inset-0 w-full h-full"
                    style={{
                        visibility: idx === activeContainerIdx ? 'visible' : 'hidden',
                        pointerEvents: idx === activeContainerIdx ? 'auto' : 'none',
                        zIndex: idx === activeContainerIdx ? 2 : 1,
                    }}
                />
             ))}
             {cleanStatus && <div className="absolute top-4 left-4 z-50 pointer-events-none"><div className="bg-black/70 text-green-400 px-3 py-1.5 rounded-lg text-[10px] backdrop-blur-md flex items-center space-x-2"><span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span><span>{cleanStatus}</span></div></div>}
          </div>

          {/* 播放控制栏 (固定在底部) */}
          <div className="flex-shrink-0 bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-gray-700 z-10 relative">
              <div className="max-w-7xl mx-auto px-2 py-2 sm:px-4 sm:py-3 w-full">
                  <div className="grid grid-cols-5 gap-2 sm:gap-3">
                    <ControlButton icon="skip_previous" text="上一集" onClick={handlePrevEpisode} buttonRef={(el) => controlButtonsRef.current[0] = el} onKeyDown={(e) => handleControlKeyDown(e, 0)} />
                    <ControlButton icon="skip_next" text="下一集" onClick={handleNextEpisode} buttonRef={(el) => controlButtonsRef.current[1] = el} onKeyDown={(e) => handleControlKeyDown(e, 1)} />
                    <ControlButton icon="wifi_tethering" text="切源" onClick={handleCheckSources} buttonRef={(el) => controlButtonsRef.current[2] = el} onKeyDown={(e) => handleControlKeyDown(e, 2)} />
                    <ControlButton icon="speed" text="倍速" onClick={handleCycleSpeed} buttonRef={(el) => controlButtonsRef.current[3] = el} onKeyDown={(e) => handleControlKeyDown(e, 3)} />
                    <ControlButton icon="fullscreen" text="全屏" onClick={handleToggleFullscreen} buttonRef={(el) => controlButtonsRef.current[4] = el} onKeyDown={(e) => handleControlKeyDown(e, 4)} />
                    
                    <ControlButton icon="start" text="片头" onClick={handleSetIntro} buttonRef={(el) => controlButtonsRef.current[5] = el} onKeyDown={(e) => handleControlKeyDown(e, 5)} />
                    <ControlButton icon="last_page" text="片尾" onClick={handleSetOutro} buttonRef={(el) => controlButtonsRef.current[6] = el} onKeyDown={(e) => handleControlKeyDown(e, 6)} />
                    
                    {/* 支持三级调节的画质增强按钮 */}
                    <ControlButton 
                        icon="auto_fix_high" 
                        text={getUpscaleLabel()} 
                        onClick={cycleUpscale} 
                        active={upscaleLevel !== 'off'}
                        buttonRef={(el) => controlButtonsRef.current[7] = el} 
                        onKeyDown={(e) => handleControlKeyDown(e, 7)} 
                    />
                    <ControlButton 
                        icon="cast" 
                        text="投屏" 
                        onClick={handleCast} 
                        buttonRef={(el) => controlButtonsRef.current[8] = el} 
                        onKeyDown={(e) => handleControlKeyDown(e, 8)} 
                    />
                    
                    <ControlButton icon="cleaning_services" text="去广告" onClick={toggleAdBlock} active={enableAdBlock} buttonRef={(el) => controlButtonsRef.current[9] = el} onKeyDown={(e) => handleControlKeyDown(e, 9)} />
                  </div>
              </div>
          </div>
      </div>

      {/* 下方滚动内容区域 */}
      <div className="w-full max-w-7xl mx-auto px-4 py-6 space-y-8">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {/* 选集列表 (Moved to top) */}
            <div className="bg-white dark:bg-slate-800 rounded-xl p-5 border border-gray-100 dark:border-gray-700 flex flex-col shadow-sm h-[500px] max-h-[80vh]">
                <div className="flex items-center justify-between mb-4 flex-shrink-0">
                    <h3 className="font-bold text-sm text-gray-900 dark:text-white flex items-center space-x-2">
                        <Icon name="playlist_play" className="text-blue-500 text-lg" /> <span>选集列表</span>
                    </h3>
                    <button 
                        ref={accButtonRef}
                        onKeyDown={handleAccButtonKeyDown}
                        onClick={toggleTempAcceleration} 
                        className={`flex items-center space-x-1.5 px-3 py-1 rounded-full text-[10px] font-black transition-all border outline-none focus:ring-2 focus:ring-blue-400 ${effectiveAccEnabled ? 'bg-green-600 border-green-600 text-white' : 'bg-gray-100 dark:bg-slate-700 text-gray-500 border-gray-200 dark:border-gray-600'}`}
                    >
                        <Icon name="bolt" className="text-xs" />
                        <span>{effectiveAccEnabled ? '加速已开启' : '点击加速'}</span>
                    </button>
                </div>
                <p className="text-[9px] text-gray-400 mb-4 flex-shrink-0">{playList.length} 个视频内容</p>
                {episodeSections.length > 0 && (
                    <div 
                        ref={sectionTabsRef}
                        title="左右滚动或使用方向键 ← → 切换分段"
                        className="flex space-x-2 overflow-x-auto pb-3 mb-3 ep-section-scroll flex-shrink-0"
                    >
                        {episodeSections.map((sec, idx) => (
                            <button 
                                key={idx} 
                                ref={(el) => { sectionButtonsRef.current[idx] = el; }}
                                onClick={() => setCurrentSectionIndex(idx)} 
                                onKeyDown={(e) => handleSectionTabKeyDown(e, idx)}
                                className={`flex-shrink-0 px-3 py-1 rounded-full text-[10px] font-bold transition-all border outline-none focus:ring-2 focus:ring-blue-400 ${currentSectionIndex === idx ? 'bg-blue-600 border-blue-600 text-white' : 'bg-gray-50 dark:bg-slate-900 border-gray-200 dark:border-gray-700 text-gray-500'}`}
                            >
                                {sec.label}
                            </button>
                        ))}
                    </div>
                )}
                <div className="art-ep-list custom-scrollbar">
                    {playList.slice(episodeSections.length > 0 ? episodeSections[currentSectionIndex].startIdx : 0, episodeSections.length > 0 ? episodeSections[currentSectionIndex].endIdx : playList.length).map((ep, index) => (
                        <button 
                            key={index} 
                            onClick={() => { if (currentUrl === ep.url) return; historyTimeRef.current = 0; hasAppliedHistorySeek.current = true; setCurrentUrl(ep.url); }} 
                            onKeyDown={(e) => handleEpisodeItemKeyDown(e, index)}
                            className={`art-ep-item outline-none focus:ring-2 focus:ring-blue-400 ${currentUrl === ep.url ? 'active' : ''}`}
                        >
                            {ep.name}
                        </button>
                    ))}
                </div>
            </div>

            <div className="md:col-span-2 space-y-6">
                 {/* 标题区域 */}
                 <div className="flex flex-col sm:flex-row sm:items-end justify-between space-y-4 sm:space-y-0">
                    <div className="flex-1">
                        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">{details.title}</h1>
                        <div className="flex flex-wrap text-xs text-gray-500 dark:text-gray-400 items-center space-x-3">
                            <span className="bg-blue-600 text-white px-2 py-0.5 rounded font-bold">{details.genre}</span>
                            <span>{details.year}</span><span>{details.badge}</span>
                            <span className="text-blue-500 bg-blue-50 dark:bg-blue-900/20 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800">当前源: {currentSource.name}</span>
                        </div>
                    </div>
                    <div className="flex space-x-2">
                        <button 
                            ref={shareButtonRef}
                            onClick={handleShare} 
                            onKeyDown={handleShareKeyDown}
                            className="flex items-center space-x-1.5 px-4 py-2 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-200 rounded-lg text-sm transition-colors border border-transparent font-medium focus:ring-2 focus:ring-blue-400 focus:outline-none"
                        >
                            <Icon name="share" className="text-lg" /><span>分享</span>
                        </button>
                        <button 
                            ref={favoriteButtonRef}
                            onClick={handleFavoriteToggle} 
                            onKeyDown={handleFavoriteKeyDown}
                            className={`flex items-center space-x-1.5 px-4 py-2 rounded-lg text-sm transition-all border font-bold shadow-sm focus:ring-2 focus:ring-blue-400 focus:outline-none ${isFavorited ? 'bg-pink-50 dark:bg-pink-900/20 text-pink-600 border-pink-200 dark:border-pink-800' : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-200 border-transparent hover:bg-gray-200 dark:hover:bg-slate-700'}`}
                        >
                            <Icon name={isFavorited ? "bookmark" : "bookmark_border"} className="text-lg" />
                            <span>{isFavorited ? '已收藏' : '收藏'}</span>
                        </button>
                    </div>
                 </div>
                 
                 {/* 简介卡片 */}
                 <div className="bg-white dark:bg-slate-800 p-6 rounded-xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <h3 className="font-semibold text-sm text-gray-900 dark:text-white mb-3 flex items-center space-x-2"><Icon name="description" className="text-blue-500 text-lg" /> <span>剧情简介</span></h3>
                    <div 
                        onClick={() => setIsDescExpanded(!isDescExpanded)}
                        className={`text-xs leading-relaxed text-gray-500 dark:text-gray-400 cursor-pointer transition-all ${isDescExpanded ? '' : 'line-clamp-3'}`}
                    >
                        {details.vod_content ? details.vod_content.replace(/<[^>]*>?/gm, '') : '暂无详细介绍'}
                    </div>
                    <div className="text-center mt-2">
                        <button onClick={() => setIsDescExpanded(!isDescExpanded)} className="text-blue-500 text-[10px] hover:underline flex items-center justify-center w-full">
                            <Icon name={isDescExpanded ? "expand_less" : "expand_more"} />
                        </button>
                    </div>
                 </div>
            </div>
        </div>
      </div>

      {/* 切源模态框 (懒加载) */}
      {showSourceSelector && (
          <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={() => setShowSourceSelector(false)}>
              <div className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col shadow-2xl" onClick={e => e.stopPropagation()}>
                  <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
                      <h3 className="font-bold text-lg dark:text-white">全网切源 - {details?.title}</h3>
                      <button onClick={() => setShowSourceSelector(false)} className="outline-none focus:ring-2 focus:ring-blue-400 rounded p-1"><Icon name="close" /></button>
                  </div>
                  <div ref={sourceListRef} className="p-4 overflow-y-auto custom-scrollbar flex-1">
                      {!hasStartedSearch ? (
                          <div className="flex flex-col items-center justify-center py-10 space-y-4">
                              <Icon name="search" className="text-4xl text-gray-300" />
                              <p className="text-sm text-gray-500 text-center px-8">正在启动全网搜索...</p>
                          </div>
                      ) : (
                          <div className="space-y-2">
                             {sortedAltSources.map((alt, idx) => (
                                <button key={idx} onClick={() => handleAltSourceClick(alt)} disabled={alt.status === 'searching'} className={`w-full flex items-center justify-between p-3.5 rounded-xl border transition-all text-left outline-none focus:ring-2 focus:ring-blue-400 ${alt.source.api === currentSource.api ? 'bg-blue-50/50 dark:bg-blue-900/20 border-blue-500' : 'bg-white dark:bg-slate-900 border-gray-100 dark:border-gray-800 hover:border-blue-400'}`}>
                                    <div className="flex items-center space-x-3">
                                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold text-xs ${alt.status === 'success' ? 'bg-green-500' : alt.status === 'searching' ? 'bg-blue-400' : 'bg-gray-300 dark:bg-slate-700'}`}>
                                            {alt.status === 'searching' ? <Icon name="sync" className="animate-spin text-lg" /> : alt.status === 'success' ? 'OK' : '无'}
                                        </div>
                                        <div>
                                            <div className="text-sm font-bold dark:text-white">{alt.source.name}</div>
                                            <div className="text-[10px] text-gray-400">
                                                {alt.status === 'searching' && '检索中...'}
                                                {alt.status === 'success' && alt.movie && (alt.movie.badge || '匹配成功')}
                                                {alt.status === 'empty' && '未找到资源'}
                                                {alt.status === 'error' && '连接超时'}
                                            </div>
                                        </div>
                                    </div>
                                    {alt.latency && (
                                        <div className={`text-[10px] font-mono font-bold ${alt.latency < 500 ? 'text-green-500' : alt.latency < 2000 ? 'text-yellow-500' : 'text-red-500'}`}>
                                            {alt.latency}ms
                                        </div>
                                    )}
                                </button>
                             ))}
                          </div>
                      )}
                  </div>
              </div>
          </div>
      )}
    </div>
  );
};

export default Player;
