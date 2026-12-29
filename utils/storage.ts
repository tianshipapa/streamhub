
import { Movie, Source, SourceGroup, SourceSortMode, DoubanProxyMode } from '../types';

const HISTORY_KEY = 'streamhub_watch_history';
const FAVORITES_KEY = 'streamhub_favorites';
const CUSTOM_SOURCES_KEY = 'streamhub_custom_sources';
const DISABLED_SOURCES_KEY = 'streamhub_disabled_sources';
const CUSTOM_DOUBAN_TAGS_KEY = 'streamhub_custom_douban_tags';
const LAST_SOURCE_KEY = 'streamhub_last_source_api';
const ACCELERATION_URL_KEY = 'streamhub_acceleration_url';
const ACCELERATION_ENABLED_KEY = 'streamhub_acceleration_enabled';
const DOUBAN_PROXY_KEY = 'streamhub_douban_proxy_url';
const DOUBAN_PROXY_MODE_KEY = 'streamhub_douban_proxy_mode';
const FALLBACK_PROXY_KEY = 'streamhub_douban_fallback_proxy';
const SOURCE_SORT_MODE_KEY = 'streamhub_source_sort_mode';
const SOURCE_LATENCIES_KEY = 'streamhub_source_latencies';
const SOURCE_GROUPS_KEY = 'streamhub_source_groups';
const SKIP_CONFIG_PREFIX = 'streamhub_skip_config_';
export const PRELOAD_NEXT_ENABLED_KEY = 'streamhub_preload_next_enabled';
const MAX_HISTORY_ITEMS = 50;

// 默认不再使用第三方 cfkua 代理，改为本地自适应（同源 /api/proxy / 本机代理 / 公共兜底）
export const DEFAULT_DOUBAN_PROXY = 'auto';
const LEGACY_CFKUA_PROXY = 'https://cfkua.wokaotianshi.eu.org/';
// 仅当本地与主机代理均不可用时的应急兜底，可在设置中修改或清空关闭
export const DEFAULT_FALLBACK_PROXY = 'https://cfkua.wokaotianshi.eu.org/';

// --- Skip Intro/Outro Types ---
export interface SkipConfig {
  intro: number;        // 跳过片头（秒）
  outroOffset: number;  // 距离结尾跳过（秒）
}

// --- Helper to get data ---
const getRawData = (key: string): any[] => {
  try {
    const json = localStorage.getItem(key);
    if (!json) return [];
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
};

// --- History Management ---
export const getHistory = (): Movie[] => getRawData(HISTORY_KEY).filter((item: any) => item && item.id && item.title);

export const getMovieProgress = (id: string): Movie | undefined => {
  const history = getHistory();
  const histMatch = history.find(m => m.id === id);
  if (histMatch && histMatch.currentTime) return histMatch;

  const favorites = getFavorites();
  return favorites.find(m => m.id === id);
};

export const addToHistory = (movie: Movie): void => {
  try {
    const history = getHistory();
    const existingIndex = history.findIndex((item) => item.id === movie.id);
    let newItem = { ...movie };
    if (existingIndex === -1) {
        const favMatch = getFavorites().find(m => m.id === movie.id);
        if (favMatch) {
            newItem.currentTime = movie.currentTime || favMatch.currentTime || 0;
            newItem.currentEpisodeUrl = movie.currentEpisodeUrl || favMatch.currentEpisodeUrl;
            newItem.currentEpisodeName = movie.currentEpisodeName || favMatch.currentEpisodeName;
        }
    } else {
        const existing = history[existingIndex];
        newItem.currentTime = movie.currentTime || existing.currentTime || 0;
        newItem.currentEpisodeUrl = movie.currentEpisodeUrl || existing.currentEpisodeUrl;
        newItem.currentEpisodeName = movie.currentEpisodeName || existing.currentEpisodeName;
        history.splice(existingIndex, 1);
    }
    const newHistory = [newItem, ...history].slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(newHistory));
  } catch (error) {}
};

export const updateHistoryProgress = (movieId: string, time: number, episodeUrl?: string, episodeName?: string): void => {
  try {
    const history = getHistory();
    const hIndex = history.findIndex(m => m.id === movieId);
    if (hIndex !== -1) {
      history[hIndex].currentTime = time;
      if (episodeUrl) history[hIndex].currentEpisodeUrl = episodeUrl;
      if (episodeName) history[hIndex].currentEpisodeName = episodeName;
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    }
    const favorites = getFavorites();
    const fIndex = favorites.findIndex(m => m.id === movieId);
    if (fIndex !== -1) {
      favorites[fIndex].currentTime = time;
      if (episodeUrl) favorites[fIndex].currentEpisodeUrl = episodeUrl;
      if (episodeName) favorites[fIndex].currentEpisodeName = episodeName;
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
    }
  } catch (error) {}
};

export const removeFromHistory = (movieId: string): void => {
  const history = getHistory();
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.filter(m => m.id !== movieId)));
};

export const clearHistory = (): void => localStorage.removeItem(HISTORY_KEY);

// --- Favorites Management ---
export const getFavorites = (): Movie[] => getRawData(FAVORITES_KEY);

export const isFavorite = (id: string): boolean => {
  const favorites = getFavorites();
  return favorites.some(m => m.id === id);
};

export const toggleFavorite = (movie: Movie): boolean => {
  const favorites = getFavorites();
  const index = favorites.findIndex(m => m.id === movie.id);
  let isAdded = false;
  if (index !== -1) {
    favorites.splice(index, 1);
    isAdded = false;
  } else {
    const historyItem = getHistory().find(m => m.id === movie.id);
    const movieWithProgress = {
        ...movie,
        currentTime: historyItem?.currentTime || movie.currentTime || 0,
        currentEpisodeUrl: historyItem?.currentEpisodeUrl || movie.currentEpisodeUrl,
        currentEpisodeName: historyItem?.currentEpisodeName || movie.currentEpisodeName
    };
    favorites.unshift(movieWithProgress);
    isAdded = true;
  }
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  return isAdded;
};

export const removeFromFavorites = (id: string): void => {
  const favorites = getFavorites();
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites.filter(m => m.id !== id)));
};

export const clearFavorites = (): void => localStorage.removeItem(FAVORITES_KEY);

// --- Custom Source Management ---
export const getCustomSources = (): Source[] => {
  try {
    const stored = localStorage.getItem(CUSTOM_SOURCES_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch (e) { return []; }
};

export const updateAllCustomSources = (sources: Source[]): void => {
    localStorage.setItem(CUSTOM_SOURCES_KEY, JSON.stringify(sources));
};

export const getDisabledSourceApis = (): string[] => {
  try {
    const stored = localStorage.getItem(DISABLED_SOURCES_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch (e) { return []; }
};

export const updateDisabledSourceApis = (apis: string[]): void => {
  localStorage.setItem(DISABLED_SOURCES_KEY, JSON.stringify(apis));
};

export const addCustomSourceToStorage = (source: Source): Source[] => {
  const current = getCustomSources();
  if (current.some(s => s.api === source.api)) return current;
  const updated = [...current, { ...source, isCustom: true }];
  localStorage.setItem(CUSTOM_SOURCES_KEY, JSON.stringify(updated));
  return updated;
};

export const removeCustomSourceFromStorage = (api: string): Source[] => {
  const current = getCustomSources();
  const updated = current.filter(s => s.api !== api);
  localStorage.setItem(CUSTOM_SOURCES_KEY, JSON.stringify(updated));
  return updated;
};

export const resetSourcesToDefault = (): void => {
  localStorage.removeItem(CUSTOM_SOURCES_KEY);
  localStorage.removeItem(DISABLED_SOURCES_KEY);
  localStorage.removeItem(LAST_SOURCE_KEY);
  localStorage.removeItem(ACCELERATION_URL_KEY);
  localStorage.removeItem(ACCELERATION_ENABLED_KEY);
  localStorage.removeItem(DOUBAN_PROXY_KEY);
  localStorage.removeItem(DOUBAN_PROXY_MODE_KEY);
  localStorage.removeItem(FALLBACK_PROXY_KEY);
  localStorage.removeItem(SOURCE_SORT_MODE_KEY);
  localStorage.removeItem(SOURCE_LATENCIES_KEY);
  localStorage.removeItem(SOURCE_GROUPS_KEY);
};

// --- Acceleration Management ---
export const getAccelerationConfig = (): { url: string, enabled: boolean } => {
    const url = localStorage.getItem(ACCELERATION_URL_KEY) || 'https://cfkua.wokaotianshi.eu.org';
    const enabled = localStorage.getItem(ACCELERATION_ENABLED_KEY) === 'true';
    return { url, enabled };
};

export const setAccelerationConfig = (url: string, enabled: boolean): void => {
    localStorage.setItem(ACCELERATION_URL_KEY, url);
    localStorage.setItem(ACCELERATION_ENABLED_KEY, String(enabled));
};

// --- Douban Proxy Management ---
export const getDoubanProxyMode = (): DoubanProxyMode => {
  try {
    const mode = localStorage.getItem(DOUBAN_PROXY_MODE_KEY);
    if (mode === 'auto' || mode === 'direct' || mode === 'custom') return mode;
    // 兼容旧配置：旧默认 cfkua 视作未显式设置，自动升级为本地自适应；其余旧值保留为自定义代理
    const legacy = localStorage.getItem(DOUBAN_PROXY_KEY);
    if (legacy && legacy.trim() && legacy.trim() !== LEGACY_CFKUA_PROXY) {
      localStorage.setItem(DOUBAN_PROXY_MODE_KEY, 'custom');
      return 'custom';
    }
    return 'auto';
  } catch (e) { return 'auto'; }
};

export const getDoubanProxyUrl = (): string => {
  const mode = getDoubanProxyMode();
  if (mode === 'custom') return localStorage.getItem(DOUBAN_PROXY_KEY) || DEFAULT_DOUBAN_PROXY;
  return mode;
};

export const setDoubanProxyConfig = (mode: DoubanProxyMode, customUrl: string): void => {
  localStorage.setItem(DOUBAN_PROXY_MODE_KEY, mode);
  if (mode === 'custom') localStorage.setItem(DOUBAN_PROXY_KEY, customUrl);
  else localStorage.removeItem(DOUBAN_PROXY_KEY);
};

export const getFallbackProxyUrl = (): string => {
  try {
    const stored = localStorage.getItem(FALLBACK_PROXY_KEY);
    return stored === null ? DEFAULT_FALLBACK_PROXY : stored;
  } catch (e) { return DEFAULT_FALLBACK_PROXY; }
};

export const setFallbackProxyUrl = (url: string): void => {
  localStorage.setItem(FALLBACK_PROXY_KEY, (url || '').trim());
};

// 兼容旧调用入口
export const setDoubanProxyUrl = (url: string): void => {
  const trimmed = (url || '').trim();
  if (!trimmed || trimmed === 'auto' || trimmed === 'direct') {
    setDoubanProxyConfig(trimmed === 'direct' ? 'direct' : 'auto', '');
  } else {
    setDoubanProxyConfig('custom', trimmed);
  }
};

// --- 源排序与延迟缓存 ---
export const getSourceSortMode = (): SourceSortMode => {
  const mode = localStorage.getItem(SOURCE_SORT_MODE_KEY);
  return mode === 'latency-asc' || mode === 'latency-desc' ? mode : 'default';
};

export const setSourceSortMode = (mode: SourceSortMode): void => {
  localStorage.setItem(SOURCE_SORT_MODE_KEY, mode);
};

export const getSourceLatencies = (): Record<string, number> => {
  try {
    const stored = localStorage.getItem(SOURCE_LATENCIES_KEY);
    return stored ? JSON.parse(stored) : {};
  } catch (e) { return {}; }
};

export const setSourceLatencies = (latencies: Record<string, number>): void => {
  localStorage.setItem(SOURCE_LATENCIES_KEY, JSON.stringify(latencies));
};

// --- 源分组管理 ---
// 智能分组只分「影视」与「成人」两类（短剧不再单独成组，归入影视）
export type SourceGroupKind = 'movie' | 'adult';

export const SOURCE_GROUP_KIND_META: { kind: SourceGroupKind; name: string; icon: string; keywords: string[] }[] = [
  {
    kind: 'movie',
    name: '影视',
    icon: 'movie',
    keywords: ['影视', '电影', '电视剧', '剧集', '影院', '片库', '动漫', '综艺', '纪录片', '蓝光', '高清', '4k', '8k', 'hdr', '资源', '线路', '采集', '短剧']
  },
  {
    kind: 'adult',
    name: '成人',
    icon: 'no_adult_content',
    keywords: ['成人', '福利', '情色', '三级', '里番', '无码', '有码', '麻豆', '蜜桃', '果冻', '天美', '乌鸦', 'swag', '18+', '18禁', '限制级', '未删减', '人妻', '女优', '乱伦', '强奸', '多人群交', '萝莉', '美乳', '巨乳', '制服诱惑', '美女主播', '国产自拍', '女同性爱', 'sm调教', 'av解说']
  }
];

// 分类关键词（按源站实际分类名设计）：强成人词权重 2，弱成人词权重 1
const ADULT_STRONG_CATEGORY_KEYWORDS = [
  '无码', '有码', '麻豆', '三级', '制服诱惑', '美女主播', '国产自拍', '熟女人妻', '萝莉',
  '女同性爱', '多人群交', '美乳', '巨乳', '强奸', '乱伦', '女优', '成人', '情色', '福利',
  '里番', '写真', '18禁', '18+', '限制级', '未删减', '丝袜', '性爱', '偷拍', '艳照',
  'sm调教', 'av解说', '人妻', '诱惑', '快感', '春药', '出轨'
];

const ADULT_WEAK_CATEGORY_KEYWORDS = ['伦理', '中文字幕', 'ai换脸', 'ai视频', '擦边', '欧美系列', '网红头条', '网曝黑料', '抖音视频'];

const MOVIE_CATEGORY_KEYWORDS = [
  '电影', '连续剧', '电视剧', '剧集', '综艺', '动漫', '动画', '纪录片', '动作片', '爱情片',
  '喜剧片', '科幻片', '恐怖片', '剧情片', '战争片', '悬疑', '惊悚', '预告片', '演唱会',
  '国产剧', '香港剧', '欧美剧', '韩剧', '日本剧', '台湾剧', '海外剧', '大陆综艺', '日韩综艺',
  '港台综艺', '欧美综艺', '国产动漫', '日本动漫', '欧美动漫', '海外动漫', '短剧', '体育',
  '篮球', '足球', '网球', '斯诺克', 'lpl', '民国', '穿越', '都市', '仙侠', '烧脑', '言情', '总裁'
];

// 源名称兜底优先级：成人 > 影视
const SOURCE_GROUP_CLASSIFY_ORDER: SourceGroupKind[] = ['adult', 'movie'];

let sourceGroupSeed = 0;
const createSourceGroupId = () => `grp_${Date.now().toString(36)}_${(sourceGroupSeed++).toString(36)}`;

const normalizeSourceGroups = (input: any): SourceGroup[] => {
  if (!Array.isArray(input)) return [];
  const seenIds = new Set<string>();
  const groups: SourceGroup[] = [];
  input.forEach((raw: any) => {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) return;
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createSourceGroupId();
    while (seenIds.has(id)) id = createSourceGroupId();
    seenIds.add(id);
    groups.push({
      id,
      name: raw.name.trim(),
      visible: raw.visible !== false,
      apis: Array.isArray(raw.apis)
        ? Array.from(new Set(raw.apis.filter((a: any) => typeof a === 'string' && a)))
        : []
    });
  });
  return groups;
};

export const getSourceGroups = (): SourceGroup[] => {
  try {
    return normalizeSourceGroups(JSON.parse(localStorage.getItem(SOURCE_GROUPS_KEY) || '[]'));
  } catch (e) { return []; }
};

export const updateSourceGroups = (groups: SourceGroup[]): void => {
  localStorage.setItem(SOURCE_GROUPS_KEY, JSON.stringify(normalizeSourceGroups(groups)));
};

/** 仅返回隐藏分组内的 API，用于源切换列表过滤 */
export const getHiddenSourceApis = (groups: SourceGroup[]): Set<string> => {
  const hidden = new Set<string>();
  groups.forEach(g => { if (!g.visible) g.apis.forEach(api => hidden.add(api)); });
  return hidden;
};

export const getSourceGroupIdOf = (groups: SourceGroup[], api: string): string | null => {
  const hit = groups.find(g => g.apis.includes(api));
  return hit ? hit.id : null;
};

export const addSourceGroup = (groups: SourceGroup[], name: string): SourceGroup[] => {
  const trimmed = (name || '').trim();
  if (!trimmed) return groups;
  return [...groups, { id: createSourceGroupId(), name: trimmed, visible: true, apis: [] }];
};

export const applyGroupRename = (groups: SourceGroup[], id: string, name: string): SourceGroup[] => {
  const trimmed = (name || '').trim();
  if (!trimmed) return groups;
  return groups.map(g => (g.id === id ? { ...g, name: trimmed } : g));
};

export const applyGroupDelete = (groups: SourceGroup[], id: string): SourceGroup[] =>
  groups.filter(g => g.id !== id);

export const applyGroupToggleVisible = (groups: SourceGroup[], id: string): SourceGroup[] =>
  groups.map(g => (g.id === id ? { ...g, visible: !g.visible } : g));

export const applyGroupMove = (groups: SourceGroup[], id: string, dir: -1 | 1): SourceGroup[] => {
  const index = groups.findIndex(g => g.id === id);
  const target = index + dir;
  if (index < 0 || target < 0 || target >= groups.length) return groups;
  const next = [...groups];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
};

/** 把一批源归入指定分组；groupId 为空表示移出分组。分组之间互斥，一个源只属于一个组。 */
export const applyGroupAssign = (groups: SourceGroup[], groupId: string, apis: string[]): SourceGroup[] => {
  const moving = Array.from(new Set((apis || []).filter(Boolean)));
  if (moving.length === 0) return groups;
  const movingSet = new Set(moving);
  if (!groupId) {
    return groups.map(g => ({ ...g, apis: g.apis.filter(a => !movingSet.has(a)) }));
  }
  return groups.map(g => {
    if (g.id === groupId) {
      const added = moving.filter(a => !g.apis.includes(a));
      return { ...g, apis: [...g.apis, ...added] };
    }
    return { ...g, apis: g.apis.filter(a => !movingSet.has(a)) };
  });
};

/** 按源名称/接口关键词兜底判断分组类型，未命中返回 null */
export const classifySourceByKeywords = (source: Source): SourceGroupKind | null => {
  const text = `${source.name || ''} ${source.api || ''}`.toLowerCase();
  for (const kind of SOURCE_GROUP_CLASSIFY_ORDER) {
    const meta = SOURCE_GROUP_KIND_META.find(m => m.kind === kind);
    if (meta && meta.keywords.some(k => text.includes(k.toLowerCase()))) return kind;
  }
  return null;
};

/**
 * 按源站分类名判断类型：
 * - 强成人分类（无码专区、麻豆传媒、制服诱惑、三级伦理、美女主播、国产自拍等）每条记 2 分，弱成人分类记 1 分
 * - 影视分类（电影、连续剧、综艺片、动漫、动作片等）记影视命中数
 * - 只有成人分类占比或权重明显占优时才判为成人，避免影视站里偶发的「伦理片」被误判
 * - 分类为空或无法区分时，用源名称/接口关键词兜底
 */
export const classifySourceByCategories = (categoryNames: string[], source: Source): SourceGroupKind | null => {
  const names = (categoryNames || []).map(n => (n || '').trim()).filter(Boolean);
  if (names.length === 0) return classifySourceByKeywords(source);

  let adultWeight = 0;
  let adultHits = 0;
  let movieHits = 0;
  names.forEach(rawName => {
    const name = rawName.toLowerCase();
    if (ADULT_STRONG_CATEGORY_KEYWORDS.some(k => name.includes(k.toLowerCase()))) {
      adultHits++;
      adultWeight += 2;
    } else if (ADULT_WEAK_CATEGORY_KEYWORDS.some(k => name.includes(k.toLowerCase()))) {
      adultHits++;
      adultWeight += 1;
    }
    if (MOVIE_CATEGORY_KEYWORDS.some(k => name.includes(k.toLowerCase()))) movieHits++;
  });

  const adultRatio = adultHits / names.length;
  if (
    (adultWeight >= 4 && adultHits >= 2 && adultWeight >= movieHits) ||
    (adultHits >= 3 && adultRatio >= 0.25 && adultHits >= movieHits * 0.6) ||
    (adultRatio >= 0.4 && adultHits >= 2)
  ) return 'adult';
  if (movieHits > 0) return 'movie';
  return classifySourceByKeywords(source);
};

/** 批量智能分组：按分类关键词把 scopeApis（缺省为全部 sources）归入影视/成人组，未命中的保持未分组 */
export const applySmartClassification = (
  groups: SourceGroup[],
  sources: Source[],
  scopeApis?: string[],
  categoriesByApi?: Record<string, string[]>
): SourceGroup[] => {
  const scope = new Set(scopeApis && scopeApis.length > 0 ? scopeApis : sources.map(s => s.api));
  let next = groups.map(g => ({ ...g, apis: g.apis.filter(a => !scope.has(a)) }));

  const buckets: Record<SourceGroupKind, string[]> = { movie: [], adult: [] };
  sources.forEach(s => {
    if (!scope.has(s.api)) return;
    const categories = categoriesByApi?.[s.api];
    const kind = categories ? classifySourceByCategories(categories, s) : classifySourceByKeywords(s);
    if (kind) buckets[kind].push(s.api);
  });

  SOURCE_GROUP_KIND_META.forEach(meta => {
    const apis = buckets[meta.kind];
    if (apis.length === 0) return;
    const existingIndex = next.findIndex(g => g.name === meta.name);
    if (existingIndex === -1) {
      next = [...next, { id: createSourceGroupId(), name: meta.name, visible: true, apis }];
    } else {
      const g = next[existingIndex];
      next[existingIndex] = { ...g, apis: [...g.apis, ...apis.filter(a => !g.apis.includes(a))] };
    }
  });

  return next;
};

/** 清理分组内已不存在的源（删除/导入后调用） */
export const pruneSourceGroups = (groups: SourceGroup[], validApis: Iterable<string>): SourceGroup[] => {
  const valid = new Set(validApis);
  return groups.map(g => ({ ...g, apis: g.apis.filter(a => valid.has(a)) }));
};

// --- 预开下一集（后台预加载后3集，每集约30秒） ---
export const getPreloadNextEnabled = (): boolean => {
    try {
        // 默认开启：仅当用户显式关闭（存储为 'false'）时才算关闭
        return localStorage.getItem(PRELOAD_NEXT_ENABLED_KEY) !== 'false';
    } catch (e) { return true; }
};

export const setPreloadNextEnabled = (enabled: boolean): void => {
    try {
        localStorage.setItem(PRELOAD_NEXT_ENABLED_KEY, String(enabled));
    } catch (e) {}
};

// --- Skip Config Management ---
export const getSkipConfig = (movieId: string): SkipConfig => {
  try {
    const stored = localStorage.getItem(`${SKIP_CONFIG_PREFIX}${movieId}`);
    return stored ? JSON.parse(stored) : { intro: 0, outroOffset: 0 };
  } catch (e) { return { intro: 0, outroOffset: 0 }; }
};

export const setSkipConfig = (movieId: string, config: SkipConfig): void => {
  localStorage.setItem(`${SKIP_CONFIG_PREFIX}${movieId}`, JSON.stringify(config));
};

// --- Douban Tags ---
export const getCustomDoubanTags = (type: 'movie' | 'tv'): string[] => {
  try {
    const stored = localStorage.getItem(CUSTOM_DOUBAN_TAGS_KEY);
    if (!stored) return [];
    const allTags = JSON.parse(stored);
    return allTags[type] || [];
  } catch (e) { return []; }
};

export const addCustomDoubanTagToStorage = (type: 'movie' | 'tv', tag: string): string[] => {
  const stored = localStorage.getItem(CUSTOM_DOUBAN_TAGS_KEY);
  const allTags = stored ? JSON.parse(stored) : { movie: [], tv: [] };
  if (!allTags[type].includes(tag)) {
    allTags[type].push(tag);
    localStorage.setItem(CUSTOM_DOUBAN_TAGS_KEY, JSON.stringify(allTags));
  }
  return allTags[type];
};

export const removeCustomDoubanTagFromStorage = (type: 'movie' | 'tv', tag: string): string[] => {
  const stored = localStorage.getItem(CUSTOM_DOUBAN_TAGS_KEY);
  if (!stored) return [];
  const allTags = JSON.parse(stored);
  allTags[type] = (allTags[type] || []).filter((t: string) => t !== tag);
  localStorage.setItem(CUSTOM_DOUBAN_TAGS_KEY, JSON.stringify(allTags));
  return allTags[type];
};

export const getLastUsedSourceApi = (): string | null => localStorage.getItem(LAST_SOURCE_KEY);
export const setLastUsedSourceApi = (api: string): void => localStorage.setItem(LAST_SOURCE_KEY, api);

// --- 备份与还原逻辑 ---

const getFormattedTimestamp = () => {
    const now = new Date();
    return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
};

export const exportSourcesData = () => {
    const custom = getCustomSources();
    const data = custom.map(s => ({ name: s.name, url: s.api }));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${getFormattedTimestamp()}备份源.json`;
    a.click();
    URL.revokeObjectURL(url);
};

export const importSourcesData = (jsonData: any): Source[] => {
    const current = getCustomSources();
    const newSources: Source[] = [];
    const seenApis = new Set(current.map(s => s.api));

    const fixApiUrl = (url: string): string => {
        let fixed = url.trim();
        if (fixed.match(/\/provide\/vod\/?$/)) {
             return fixed.replace(/\/provide\/vod\/?$/, '/provide/vod/at/xml');
        }
        return fixed;
    };

    const addSource = (name: any, api: any) => {
        if (name && api && typeof name === 'string' && typeof api === 'string') {
            const cleanApi = fixApiUrl(api);
            if (cleanApi && !seenApis.has(cleanApi)) {
                newSources.push({ name: name.trim(), api: cleanApi, isCustom: true });
                seenApis.add(cleanApi);
            }
        }
    };

    if (Array.isArray(jsonData)) {
        jsonData.forEach(item => {
            const api = item.url || item.api;
            addSource(item.name, api);
        });
    } else if (typeof jsonData === 'object' && jsonData !== null) {
        if (jsonData.api_site && typeof jsonData.api_site === 'object') {
             Object.values(jsonData.api_site).forEach((val: any) => {
                 if (val) {
                     addSource(val.name, val.api);
                 }
             });
        }
    }

    if (newSources.length === 0) return current;

    const updated = [...current, ...newSources];
    localStorage.setItem(CUSTOM_SOURCES_KEY, JSON.stringify(updated));
    return updated;
};

export const exportFullBackup = () => {
    const keys = Object.keys(localStorage);
    const skipConfigs: Record<string, any> = {};
    keys.forEach(k => {
      if (k.startsWith(SKIP_CONFIG_PREFIX)) {
        try {
          skipConfigs[k] = JSON.parse(localStorage.getItem(k) || '');
        } catch(e) {}
      }
    });

    const backup = {
        history: getHistory(),
        favorites: getFavorites(),
        customSources: getCustomSources(),
        disabledSources: getDisabledSourceApis(),
        sourceGroups: getSourceGroups(),
        customDoubanTags: {
            movie: getCustomDoubanTags('movie'),
            tv: getCustomDoubanTags('tv')
        },
        acceleration: getAccelerationConfig(),
        doubanProxy: getDoubanProxyUrl(),
        doubanProxyMode: getDoubanProxyMode(),
        fallbackProxy: getFallbackProxyUrl(),
        sourceSortMode: getSourceSortMode(),
        sourceLatencies: getSourceLatencies(),
        preloadNextEnabled: getPreloadNextEnabled(),
        skipConfigs: skipConfigs,
        lastSource: getLastUsedSourceApi(),
        version: '1.4'
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${getFormattedTimestamp()}一键备份源.json`;
    a.click();
    URL.revokeObjectURL(url);
};

export const importFullBackup = (backup: any) => {
    if (!backup || typeof backup !== 'object') return false;
    try {
        if (backup.history) localStorage.setItem(HISTORY_KEY, JSON.stringify(backup.history));
        if (backup.favorites) localStorage.setItem(FAVORITES_KEY, JSON.stringify(backup.favorites));
        if (backup.customSources) localStorage.setItem(CUSTOM_SOURCES_KEY, JSON.stringify(backup.customSources));
        if (backup.disabledSources) localStorage.setItem(DISABLED_SOURCES_KEY, JSON.stringify(backup.disabledSources));
        if (backup.sourceGroups) localStorage.setItem(SOURCE_GROUPS_KEY, JSON.stringify(backup.sourceGroups));
        if (backup.customDoubanTags) localStorage.setItem(CUSTOM_DOUBAN_TAGS_KEY, JSON.stringify(backup.customDoubanTags));
        if (backup.lastSource) localStorage.setItem(LAST_SOURCE_KEY, backup.lastSource);
        if (backup.acceleration) {
            localStorage.setItem(ACCELERATION_URL_KEY, backup.acceleration.url);
            localStorage.setItem(ACCELERATION_ENABLED_KEY, String(backup.acceleration.enabled));
        }
        if (backup.doubanProxyMode) localStorage.setItem(DOUBAN_PROXY_MODE_KEY, backup.doubanProxyMode);
        if (backup.doubanProxy) localStorage.setItem(DOUBAN_PROXY_KEY, backup.doubanProxy);
        if (typeof backup.fallbackProxy === 'string') localStorage.setItem(FALLBACK_PROXY_KEY, backup.fallbackProxy);
        if (backup.sourceSortMode) localStorage.setItem(SOURCE_SORT_MODE_KEY, backup.sourceSortMode);
        if (backup.sourceLatencies) localStorage.setItem(SOURCE_LATENCIES_KEY, JSON.stringify(backup.sourceLatencies));
        if (typeof backup.preloadNextEnabled === 'boolean') {
            localStorage.setItem(PRELOAD_NEXT_ENABLED_KEY, String(backup.preloadNextEnabled));
        }
        if (backup.skipConfigs) {
          Object.entries(backup.skipConfigs).forEach(([k, v]) => {
            localStorage.setItem(k, JSON.stringify(v));
          });
        }
        return true;
    } catch (e) {
        return false;
    }
};
