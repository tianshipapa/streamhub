
import React, { useEffect, useState, useLayoutEffect, useRef, useMemo } from 'react';
import { Movie, HomeProps, Source, SourceGroup, SourceSortMode, DoubanProxyMode } from '../types';
import MovieCard from '../components/MovieCard';
import DoubanModule from './DoubanList'; // Import the new smart module
import { Icon } from '../components/Icon';
import { fetchVideoList, fetchViaProxy, fetchSourceCategories } from '../utils/api';
import { 
  getHistory, 
  addToHistory, 
  clearHistory, 
  removeFromHistory,
  getFavorites, 
  clearFavorites,
  removeFromFavorites,
  exportSourcesData,
  importSourcesData,
  exportFullBackup,
  importFullBackup,
  buildSourcesBackupJson,
  buildFullBackupJson,
  getDisabledSourceApis,
  getAccelerationConfig,
  setAccelerationConfig,
  getDoubanProxyUrl,
  getDoubanProxyMode,
  setDoubanProxyConfig,
  getFallbackProxyUrl,
  setFallbackProxyUrl,
  getPreloadNextEnabled,
  setPreloadNextEnabled,
  getSourceSortMode,
  setSourceSortMode,
  getSourceLatencies,
  setSourceLatencies,
  getHiddenSourceApis,
  addSourceGroup,
  applyGroupRename,
  applyGroupDelete,
  applyGroupToggleVisible,
  applyGroupMove,
  applyGroupAssign,
  applySmartClassification,
  pruneSourceGroups,
  SOURCE_GROUP_KIND_META
} from '../utils/storage';
import { resolveDoubanProxy, clearDoubanProxyCache, ProxyResolution } from '../utils/proxy';
import { useGlobalDpad, useFocusPersistence, focusByKey, focusBySelector } from '../utils/focusNavigation';
import { readFileAsText, parseBackupText, copyTextToClipboard, readTextFromClipboard } from '../utils/backupIO';

const REMOTE_SOURCE_PRESETS = [
    { name: '在线源', url: 'https://a.wokaotianshi.eu.org/jgcj/zcying.json' },
    { name: '精简源(代理)', url: 'https://lunatvz.wofuck.dpdns.org/?format=1&source=jingjian&prefix=https://cfkua.wokaotianshi.eu.org/' },
    { name: '备用采集源', url: 'https://a.wokaotianshi.eu.org/jgcj/zyvying.json' }
];

// 源站测速并发路数（同时最多 3 个探测任务并行，避免逐个等待超时）
const SOURCE_CHECK_CONCURRENCY = 3;
// 智能分组并发加载源分类的路数（同样 3 路）
const SOURCE_CLASSIFY_CONCURRENCY = 3;

interface MaintenanceStats {
    duplicates: number;
    dead: number;
    total: number;
    cleanedList: Source[];
    deadApis: string[];
    duplicateApis: string[];
    /** 本次实际参与测速的 API 集合；仅选中部分源测速时用于限制清理范围 */
    scopeApis?: string[];
}

interface ExtendedHomeProps extends HomeProps {
  allSources: Source[]; 
}

const SOURCE_SORT_OPTIONS: { value: SourceSortMode; label: string; icon: string }[] = [
  { value: 'default', label: '默认顺序', icon: 'view_list' },
  { value: 'latency-asc', label: '延迟低→高', icon: 'arrow_upward' },
  { value: 'latency-desc', label: '延迟高→低', icon: 'arrow_downward' }
];

const DOUBAN_PROXY_MODE_OPTIONS: { value: DoubanProxyMode; label: string; icon: string }[] = [
  { value: 'auto', label: '本地自适应', icon: 'lan' },
  { value: 'direct', label: '直连', icon: 'http' },
  { value: 'custom', label: '自定义代理', icon: 'link' }
];

// 智能分组固定组名，用于回显归类结果
const SOURCE_GROUP_KIND_NAMES = SOURCE_GROUP_KIND_META.map(m => m.name);

const SortControl: React.FC<{
  value: SourceSortMode;
  onChange: (mode: SourceSortMode) => void;
  compact?: boolean;
}> = ({ value, onChange, compact }) => (
  <div className="flex items-center gap-1 bg-gray-100 dark:bg-slate-900/70 p-1 rounded-lg flex-wrap">
    {SOURCE_SORT_OPTIONS.map(opt => (
      <button
        key={opt.value}
        onClick={() => onChange(opt.value)}
        title={opt.value === 'default' ? '恢复为源列表切换项默认顺序' : opt.label}
        className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all outline-none focus:ring-2 focus:ring-blue-500 ${value === opt.value ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'}`}
      >
        <Icon name={opt.icon} className="text-[13px]" />
        {!compact && <span>{opt.label}</span>}
      </button>
    ))}
  </div>
);

const MobileNavButton = ({ 
  active, 
  onClick, 
  icon, 
  label,
  colorClass,
  buttonRef
}: { 
  active: boolean; 
  onClick: () => void; 
  icon: string; 
  label: string;
  colorClass: string;
  buttonRef?: React.RefObject<HTMLButtonElement>;
}) => (
  <button 
      ref={buttonRef}
      onClick={onClick}
      className={`flex flex-col items-center justify-center py-2.5 rounded-xl transition-all duration-300 border border-transparent ${active ? `${colorClass} shadow-sm border-gray-100 dark:border-gray-700` : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-700'}`}
  >
      <Icon name={icon} className="text-xl mb-0.5" />
      <span className="text-[10px] font-bold">{label}</span>
  </button>
);

const Home: React.FC<ExtendedHomeProps> = ({ 
  setView, 
  onSelectMovie, 
  currentSource, 
  sources, 
  allSources, 
  onSourceChange,
  onAddCustomSource,
  onRemoveCustomSource,
  onUpdateCustomSources,
  onUpdateDisabledSources,
  onResetSources,
  sourceGroups,
  onUpdateSourceGroups,
  onSearch,
  onOpenSearch,
  savedState,
  onStateUpdate
}) => {
  const [history, setHistory] = useState<Movie[]>([]);
  const [favorites, setFavorites] = useState<Movie[]>([]);
  const [mode, setMode] = useState<'SOURCE' | 'DOUBAN' | 'LIBRARY' | 'SETTINGS'>(savedState.isDoubanMode ? 'DOUBAN' : 'SOURCE');
  
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClearFav, setConfirmClearFav] = useState(false);
  
  const [showAddSource, setShowAddSource] = useState(false);
  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceApi, setNewSourceApi] = useState('');

  // 设置页面管理状态
  const [selectedApis, setSelectedApis] = useState<Set<string>>(new Set());
  const [isCheckingSources, setIsCheckingSources] = useState(false);
  const [checkProgress, setCheckProgress] = useState({ current: 0, total: 0, name: '' });
  const [checkInterrupted, setCheckInterrupted] = useState(false);
  const [maintenanceStats, setMaintenanceStats] = useState<MaintenanceStats | null>(null);
  const checkAbortRef = useRef<AbortController | null>(null);

  // 源排序与延迟缓存
  const [sourceSort, setSourceSortState] = useState<SourceSortMode>(() => getSourceSortMode());
  const [sourceLatencies, setSourceLatenciesState] = useState<Record<string, number>>(() => getSourceLatencies());

  // 源分组状态（由 App 统一持有，供设置页与搜索页共享）
  const groups = sourceGroups;
  const [activeGroupId, setActiveGroupId] = useState(''); // '' 表示显示全部可见源
  const [newGroupName, setNewGroupName] = useState('');
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [isClassifying, setIsClassifying] = useState(false);
  const [classifyProgress, setClassifyProgress] = useState({ current: 0, total: 0, name: '' });
  const classifyAbortRef = useRef<AbortController | null>(null);

  // 加速配置状态
  const [accConfig, setAccConfig] = useState(() => getAccelerationConfig());
  const [accUrlInput, setAccUrlInput] = useState(accConfig.url);

  // 豆瓣代理配置状态：默认本地自适应，不再默认 cfkua
  const [doubanProxyMode, setDoubanProxyModeState] = useState<DoubanProxyMode>(() => getDoubanProxyMode());
  const [doubanProxyInput, setDoubanProxyInput] = useState(() => (
    getDoubanProxyMode() === 'custom' ? getDoubanProxyUrl() : ''
  ));
  const [proxyResolution, setProxyResolution] = useState<ProxyResolution | null>(null);
  const [fallbackProxyInput, setFallbackProxyInput] = useState(() => getFallbackProxyUrl());
  const [testingProxy, setTestingProxy] = useState(false);

  // 预开下一集（后台预加载后3集，每集约30秒）
  const [preloadNext, setPreloadNext] = useState(() => getPreloadNextEnabled());

  // 导入导出相关的状态
  const sourceFileRef = useRef<HTMLInputElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);
  const [remoteSourceUrl, setRemoteSourceUrl] = useState(REMOTE_SOURCE_PRESETS[0].url);
  const [remoteBackupUrl, setRemoteBackupUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  // 安卓端导入/导出兜底弹窗状态
  const [backupModalText, setBackupModalText] = useState('');
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [importKind, setImportKind] = useState<'sources' | 'full' | null>(null);
  const [importText, setImportText] = useState('');
  const [backupNotice, setBackupNotice] = useState('');

  // 焦点控制引用
  const browseModeBtnRef = useRef<HTMLButtonElement>(null);
  const mobileBrowseBtnRef = useRef<HTMLButtonElement>(null);

  // 电视/键盘方向键导航 + 焦点防丢失（页面级二维导航，可自由到页头/页脚）
  useGlobalDpad(true);
  useFocusPersistence(() => mode === 'SETTINGS' ? '[data-focus-default="settings"]' : '[data-focus-default="browse"]');

  useEffect(() => {
    // 页面加载时默认聚焦“浏览片库”按钮，优化方向键操作体验
    // 增加 activeElement 判断，防止用户已经操作后强行夺取焦点
    const timer = setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;

        // 优先聚焦桌面版按钮（如果可见），否则聚焦移动版按钮
        if (browseModeBtnRef.current && browseModeBtnRef.current.offsetParent !== null) {
            browseModeBtnRef.current.focus();
        } else if (mobileBrowseBtnRef.current) {
            mobileBrowseBtnRef.current.focus();
        }
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (mode === 'SOURCE') {
      // 只有在数据为空或源API变更时才触发加载，避免切换回SOURCE时重新加载
      if (currentSource.api && (currentSource.api !== savedState.sourceApi || savedState.movies.length === 0)) {
        onStateUpdate({
            sourceApi: currentSource.api,
            movies: [],
            categories: [],
            activeCategoryId: '',
            page: 1,
            loading: true, // 使用源站专用 loading
            error: false
        });
        loadData(currentSource.api, '', 1);
      }
    } else if (mode === 'LIBRARY') {
      setFavorites(getFavorites());
    }
    setHistory(getHistory());
  }, [currentSource.api, mode]);

  useLayoutEffect(() => {
    if (mode === 'SOURCE') {
        if (!savedState.loading && savedState.scrollY > 0) {
            window.scrollTo(0, savedState.scrollY);
        }
    } else {
        window.scrollTo(0, 0);
    }
  }, [savedState.loading, mode]);

  const compareByLatency = (a: Source, b: Source): number => {
    if (sourceSort === 'default') return 0;
    const la = sourceLatencies[a.api];
    const lb = sourceLatencies[b.api];
    const aValid = typeof la === 'number' && la >= 0;
    const bValid = typeof lb === 'number' && lb >= 0;
    if (aValid && bValid) return sourceSort === 'latency-asc' ? la - lb : lb - la;
    if (aValid) return -1; // 未测速/失败源始终排在末尾
    if (bValid) return 1;
    return 0;
  };

  const sortedSources = useMemo(() => (
    sourceSort === 'default' ? sources : [...sources].sort(compareByLatency)
  ), [sources, sourceSort, sourceLatencies]);

  const sortedAllSources = useMemo(() => (
    sourceSort === 'default' ? allSources : [...allSources].sort(compareByLatency)
  ), [allSources, sourceSort, sourceLatencies]);

  const getLatencyLabel = (api: string): string | null => {
    const ms = sourceLatencies[api];
    if (typeof ms !== 'number') return null;
    return ms >= 0 ? `${ms}ms` : '超时';
  };

  const getLatencyClass = (api: string): string => {
    const ms = sourceLatencies[api];
    if (typeof ms !== 'number' || ms < 0) return 'bg-red-50 text-red-500';
    if (ms < 500) return 'bg-green-50 text-green-600';
    if (ms < 1500) return 'bg-amber-50 text-amber-600';
    return 'bg-red-50 text-red-500';
  };

  const changeSourceSort = (mode: SourceSortMode) => {
    setSourceSortState(mode);
    setSourceSortMode(mode);
  };

  // --- 源分组逻辑 ---
  const commitGroups = (next: SourceGroup[]) => onUpdateSourceGroups(next);

  // api -> 所属分组（一个源只归属一个分组）
  const apiGroupMap = useMemo(() => {
    const map = new Map<string, SourceGroup>();
    groups.forEach(g => g.apis.forEach(api => { if (!map.has(api)) map.set(api, g); }));
    return map;
  }, [groups]);

  const hiddenApis = useMemo(() => getHiddenSourceApis(groups), [groups]);
  const visibleGroups = useMemo(() => groups.filter(g => g.visible), [groups]);
  const activeGroup = useMemo(() => groups.find(g => g.id === activeGroupId) || null, [groups, activeGroupId]);

  // 分组被删除或隐藏后，自动退出该分组视图
  useEffect(() => {
    if (activeGroupId && !visibleGroups.some(g => g.id === activeGroupId)) setActiveGroupId('');
  }, [activeGroupId, visibleGroups]);

  // 当前展示的源：隐藏分组的源不展示；选中某个分组时只展示该组内的源
  const isSourceVisible = (api: string) =>
    !hiddenApis.has(api) && (!activeGroupId || apiGroupMap.get(api)?.id === activeGroupId);

  const visibleSortedSources = useMemo(
    () => sortedSources.filter(s => isSourceVisible(s.api)),
    [sortedSources, hiddenApis, activeGroupId, apiGroupMap]
  );

  const visibleSortedAllSources = useMemo(
    () => sortedAllSources.filter(s => isSourceVisible(s.api)),
    [sortedAllSources, hiddenApis, activeGroupId, apiGroupMap]
  );

  const hiddenSourceCount = useMemo(
    () => sources.filter(s => hiddenApis.has(s.api)).length,
    [sources, hiddenApis]
  );

  // 源列表变化后清掉分组里已经不存在的源（首次加载完成前不清，避免把分组洗空）
  useEffect(() => {
    if (allSources.length === 0) return;
    const pruned = pruneSourceGroups(groups, allSources.map(s => s.api));
    if (JSON.stringify(pruned) !== JSON.stringify(groups)) commitGroups(pruned);
  }, [allSources]);

  const handleAddGroup = () => {
    const name = newGroupName.trim();
    if (!name) { alert('请先输入分组名称'); return; }
    if (groups.some(g => g.name === name)) { alert(`分组「${name}」已存在`); return; }
    const next = addSourceGroup(groups, name);
    const added = next[next.length - 1];
    commitGroups(next);
    setNewGroupName('');
    requestAnimationFrame(() => focusByKey(`grp:${added.id}:name`));
  };

  const handleRenameGroup = (id: string) => {
    const name = renameInput.trim();
    if (!name) { setRenamingGroupId(null); requestAnimationFrame(() => focusByKey(`grp:${id}:name`)); return; }
    if (groups.some(g => g.id !== id && g.name === name)) {
      alert(`分组「${name}」已存在`);
      return;
    }
    commitGroups(applyGroupRename(groups, id, name));
    setRenamingGroupId(null);
    setRenameInput('');
    requestAnimationFrame(() => focusByKey(`grp:${id}:name`));
  };

  const handleDeleteGroup = (id: string) => {
    const group = groups.find(g => g.id === id);
    if (!group) return;
    if (!confirm(`删除分组「${group.name}」？\n组内 ${group.apis.length} 个源不会被删除，只解除分组关系。`)) return;
    const idx = groups.findIndex(g => g.id === id);
    const next = applyGroupDelete(groups, id);
    if (activeGroupId === id) setActiveGroupId('');
    commitGroups(next);
    const fallback = next[Math.min(idx, next.length - 1)];
    requestAnimationFrame(() => { if (!focusByKey(fallback ? `grp:${fallback.id}:name` : 'grp:addBtn')) focusByKey('tab:all'); });
  };

  const handleToggleGroupVisible = (id: string) => {
    const willHide = groups.find(g => g.id === id)?.visible;
    if (activeGroupId === id && willHide) setActiveGroupId('');
    commitGroups(applyGroupToggleVisible(groups, id));
    // 隐藏后分组标签会消失，把焦点留在管理面板内该分组的眼睛按钮上
    if (willHide) requestAnimationFrame(() => focusByKey(`grp:${id}:visible`));
  };

  // 取消全部分组：确认后解除所有分组关系，恢复原来源列表显示
  const handleCancelAllGroups = () => {
    if (groups.length === 0) return;
    if (!confirm('确定取消全部分组吗？\n所有源将恢复为未分组，源切换列表与源列表恢复原样（源本身不会被删除）。')) return;
    classifyAbortRef.current?.abort();
    commitGroups([]);
    setActiveGroupId('');
    requestAnimationFrame(() => focusByKey('grp:addBtn'));
  };
  const handleMoveGroup = (id: string, dir: -1 | 1) => {
    commitGroups(applyGroupMove(groups, id, dir));
    // 排序后上移/下移按钮可能因到达边界而禁用，焦点落到始终可用的分组名按钮
    requestAnimationFrame(() => focusByKey(`grp:${id}:name`));
  };

  const handleAssignSelectedToGroup = (groupId: string) => {
    if (selectedApis.size === 0) { alert('请先在下方源列表勾选要归组的源'); return; }
    const group = groups.find(g => g.id === groupId);
    commitGroups(applyGroupAssign(groups, groupId, Array.from(selectedApis)));
    alert(`已把 ${selectedApis.size} 个源归入分组「${group?.name || ''}」`);
  };

  const handleUnassignSelected = () => {
    if (selectedApis.size === 0) return;
    commitGroups(applyGroupAssign(groups, '', Array.from(selectedApis)));
    alert(`已把 ${selectedApis.size} 个源移出分组`);
  };

  const handleAssignOneSourceToGroup = (api: string, groupId: string) => {
    commitGroups(applyGroupAssign(groups, groupId, [api]));
    // 当前分组视图下把源移出本组时，该行会消失，焦点回到列表头避免丢失
    if (activeGroupId && groupId !== activeGroupId) {
      requestAnimationFrame(() => focusByKey('src:selectAll'));
    }
  };

  // 智能分组：3 路并发逐个加载源分类（ac=list），按分类关键词归入 影视 / 成人
  const stopSmartGroup = () => {
    classifyAbortRef.current?.abort();
    requestAnimationFrame(() => focusByKey('grp:smart'));
  };

  const handleSmartGroup = async () => {
    if (isClassifying) return;
    const targetSources = selectedApis.size > 0
      ? allSources.filter(s => selectedApis.has(s.api))
      : allSources;
    const total = targetSources.length;
    if (total === 0) {
      alert(selectedApis.size > 0 ? '选中的源已不在当前源列表中' : '当前没有源站可供智能分组');
      return;
    }

    const controller = new AbortController();
    classifyAbortRef.current = controller;
    setIsClassifying(true);
    setClassifyProgress({ current: 0, total, name: `准备 ${SOURCE_CLASSIFY_CONCURRENCY} 路并发读取源分类...` });
    // 开始读取后「智能分组」按钮变为禁用，焦点转到「中断」按钮，避免焦点丢失
    requestAnimationFrame(() => focusByKey('grp:stopSmart'));

    const categoriesByApi: Record<string, string[]> = {};
    const activeNames: string[] = Array(SOURCE_CLASSIFY_CONCURRENCY).fill('');
    let done = 0;
    const updateProgress = () => {
      const busy = activeNames.filter(Boolean);
      setClassifyProgress({
        current: done,
        total,
        name: busy.length ? `${SOURCE_CLASSIFY_CONCURRENCY}路并发读取分类: ${busy[0]}${busy.length > 1 ? ` 等${busy.length}路` : ''}` : '读取源分类中...'
      });
    };

    let nextIndex = 0;
    const worker = async (workerId: number) => {
      while (!controller.signal.aborted) {
        const index = nextIndex++;
        if (index >= total) break;
        const s = targetSources[index];
        activeNames[workerId] = s.name;
        updateProgress();
        try {
          const linked = createLinkedSignal(controller, 12000);
          try {
            const categories = await fetchSourceCategories(s.api, linked.signal);
            if (!controller.signal.aborted) categoriesByApi[s.api] = categories.map(c => c.name);
          } finally {
            linked.clear();
          }
        } catch (e) {
          // 加载失败的源后续按名称兜底或保持未分组
        }
        activeNames[workerId] = '';
        done++;
        updateProgress();
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(SOURCE_CLASSIFY_CONCURRENCY, total) }, (_, id) => worker(id))
    );

    setIsClassifying(false);
    classifyAbortRef.current = null;
    requestAnimationFrame(() => focusByKey('grp:smart'));

    if (controller.signal.aborted) {
      alert('智能分组已中断，未应用本次分类结果');
      return;
    }

    const scope = targetSources.map(s => s.api);
    const next = applySmartClassification(groups, allSources, scope, categoriesByApi);
    commitGroups(next);
    const summary = SOURCE_GROUP_KIND_NAMES
      .map(name => {
        const g = next.find(x => x.name === name);
        return `${name} ${g ? g.apis.length : 0} 个`;
      })
      .join(' / ');
    alert(`智能分组完成（${selectedApis.size > 0 ? `仅选中 ${selectedApis.size} 个源` : '全部源'}，已读取 ${total} 个源的分类）：${summary}\n按分类关键词仅归入「影视 / 成人」；未能识别的源保持未分组，可手动归组。`);
  };

  useEffect(() => () => { checkAbortRef.current?.abort(); classifyAbortRef.current?.abort(); }, []);

  const loadData = async (apiUrl: string, typeId: string, pageNum: number) => {
    // 源站加载逻辑：只操作 loading/error
    if (pageNum === 1) onStateUpdate({ loading: true, error: false });
    try {
        const { videos, categories: fetchedCategories } = await fetchVideoList(apiUrl, typeId, pageNum);
        const enhancedVideos = videos.map(v => ({ ...v, sourceApi: apiUrl, sourceName: currentSource.name }));
        const newMovies = pageNum === 1 ? enhancedVideos : [...savedState.movies, ...enhancedVideos];
        onStateUpdate({ 
            movies: newMovies, 
            categories: fetchedCategories.length > 0 ? fetchedCategories : savedState.categories,
            loading: false,
            page: pageNum,
            sourceApi: apiUrl
        });
    } catch (e) { onStateUpdate({ error: true, loading: false }); }
  };

  const handleMovieClick = (movie: Movie) => {
    if (movie.isDouban) {
      onSearch(movie.title, true);
    } else {
      addToHistory(movie);
      onSelectMovie(movie);
      setView('PLAYER');
    }
  };

  const handleAddSourceSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (newSourceName.trim() && newSourceApi.trim()) {
          onAddCustomSource(newSourceName.trim(), newSourceApi.trim());
          setNewSourceName(''); setNewSourceApi(''); setShowAddSource(false);
          alert('源站添加成功');
      }
  };

  // 将外部中断与单源超时组合，保证中断即时生效
  const createLinkedSignal = (parent: AbortController, timeoutMs: number) => {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    if (parent.signal.aborted) controller.abort();
    else if (parent.signal.addEventListener) parent.signal.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return {
      signal: controller.signal,
      clear: () => {
        clearTimeout(timer);
        if (parent.signal.removeEventListener) parent.signal.removeEventListener('abort', onParentAbort);
      }
    };
  };

  const probeSource = async (s: Source, signal: AbortSignal) => {
    const separator = s.api.includes('?') ? '&' : '?';
    const testUrl = `${s.api}${separator}ac=list`;
    const start = Date.now();
    const result = await fetchViaProxy(testUrl, signal);
    return { result, latency: Date.now() - start };
  };

  const isHealthyResponse = (result: string) => !!result && (
    result.includes('vod') || result.includes('list') || result.includes('class') || result.includes('code":200')
  );

  const stopSourceCheck = () => {
    checkAbortRef.current?.abort();
  };

  const runSourceCheck = async () => {
    if (isCheckingSources) return;
    const controller = new AbortController();
    checkAbortRef.current = controller;
    setIsCheckingSources(true);
    setCheckInterrupted(false);
    setMaintenanceStats(null);

    // 勾选了源时只测选中的源，未勾选时测全部源
    const targetSources = selectedApis.size > 0
      ? allSources.filter(s => selectedApis.has(s.api))
      : allSources;
    const total = targetSources.length;
    if (total === 0) {
      checkAbortRef.current = null;
      setIsCheckingSources(false);
      alert(selectedApis.size > 0 ? '选中的源已不在当前源列表中，请重新勾选' : '当前没有源站可供检测');
      return;
    }
    const isPartialScope = targetSources.length < allSources.length;
    const scopeApis = targetSources.map(s => s.api);

    setCheckProgress({ current: 0, total, name: `准备开始 ${SOURCE_CHECK_CONCURRENCY} 路并发测速（共 ${total} 个源）...` });

    type ProbeOutcome = { result: string; latency: number } | null;
    type CheckEntry = { index: number; kind: 'ok' | 'dead' | 'duplicate'; source: Source; api: string };

    const latencies: Record<string, number> = { ...sourceLatencies };
    const entries: CheckEntry[] = [];
    const apiOwner = new Map<string, number>(); // api -> 首次出现的源序号，保证同 API 只探测一次
    const probeCache = new Map<string, Promise<ProbeOutcome>>();
    const activeNames: string[] = Array(SOURCE_CHECK_CONCURRENCY).fill('');
    let checkedCount = 0;

    const updateProgress = () => {
      const busy = activeNames.filter(Boolean);
      setCheckProgress({
        current: checkedCount,
        total,
        name: busy.length
          ? `${SOURCE_CHECK_CONCURRENCY}路并发测速: ${busy[0]}${busy.length > 1 ? ` 等${busy.length}路` : ''}`
          : `准备开始 ${SOURCE_CHECK_CONCURRENCY} 路并发测速...`
      });
    };

    let nextIndex = 0;
    const worker = async (workerId: number) => {
      while (!controller.signal.aborted) {
        const index = nextIndex++;
        if (index >= total) break;
        const s = targetSources[index];
        activeNames[workerId] = s.name;
        updateProgress();

        const isFirst = !apiOwner.has(s.api);
        if (isFirst) apiOwner.set(s.api, index);

        let probe: ProbeOutcome;
        if (isFirst) {
          const linked = createLinkedSignal(controller, 12000);
          const pending = probeSource(s, linked.signal)
            .then(v => { linked.clear(); return v; })
            .catch(() => { linked.clear(); return null as ProbeOutcome; });
          probeCache.set(s.api, pending);
          probe = await pending;
        } else {
          // 重复 API 复用首次探测结果，不再重复发起网络请求
          probe = await (probeCache.get(s.api) ?? Promise.resolve(null as ProbeOutcome));
        }

        activeNames[workerId] = '';
        if (controller.signal.aborted) return;
        checkedCount++;
        updateProgress();

        const healthy = !!probe && isHealthyResponse(probe.result);
        latencies[s.api] = healthy && probe ? probe.latency : -1;
        // 与原串行口径一致：首次健康 -> 可用，重复健康 -> 重复项，失效 -> 失效
        const kind: CheckEntry['kind'] = !healthy ? 'dead' : (isFirst ? 'ok' : 'duplicate');
        entries.push({ index, kind, source: s, api: s.api });
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(SOURCE_CHECK_CONCURRENCY, total) }, (_, id) => worker(id))
    );

    entries.sort((a, b) => a.index - b.index);
    const workingSources: Source[] = [];
    const deadApis: string[] = [];
    const duplicateApis: string[] = [];
    let duplicatesCount = 0;
    let deadCount = 0;
    for (const e of entries) {
      if (e.kind === 'ok') workingSources.push(e.source);
      else if (e.kind === 'dead') { deadCount++; deadApis.push(e.api); }
      else { duplicatesCount++; duplicateApis.push(e.api); }
    }

    setSourceLatenciesState(latencies);
    setSourceLatencies(latencies);
    checkAbortRef.current = null;
    setIsCheckingSources(false);

    if (controller.signal.aborted) {
      // 中断后不生成清理计划，避免用部分结果误删/禁用未检测的源
      setCheckInterrupted(true);
      setCheckProgress({ current: checkedCount, total, name: '测速已中断' });
      return;
    }

    setMaintenanceStats({
        duplicates: duplicatesCount,
        dead: deadCount,
        total,
        cleanedList: workingSources,
        deadApis: deadApis,
        duplicateApis: duplicateApis,
        ...(isPartialScope ? { scopeApis } : {})
    });
    setCheckProgress({ current: total, total, name: '测速完成' });
  };

  const confirmCleanup = () => {
      if (!maintenanceStats) return;
      if (confirm(`测速完成！\n- 发现失效源: ${maintenanceStats.dead} 个\n- 发现重复项: ${maintenanceStats.duplicates} 个\n\n是否应用清理计划？${maintenanceStats.scopeApis ? '\n（仅清理本次参与测速的源，未测源不受影响）' : ''}`)) {
          if (maintenanceStats.scopeApis) {
              // 部分测速：只清理本次测试过的源，未测自定义源与未测禁用状态保持不变
              const scopeSet = new Set(maintenanceStats.scopeApis);
              const healthySet = new Set(maintenanceStats.cleanedList);
              const finalCustoms = allSources.filter(s =>
                  s.isCustom && (!scopeSet.has(s.api) || healthySet.has(s))
              );
              const mergedDisabled = getDisabledSourceApis().filter(api => !scopeSet.has(api));
              maintenanceStats.deadApis.forEach(api => {
                  if (!mergedDisabled.includes(api)) mergedDisabled.push(api);
              });
              onUpdateCustomSources(finalCustoms);
              onUpdateDisabledSources(mergedDisabled);
          } else {
              const finalCustoms = maintenanceStats.cleanedList.filter(s => s.isCustom);
              onUpdateCustomSources(finalCustoms);
              onUpdateDisabledSources(maintenanceStats.deadApis);
          }
          setMaintenanceStats(null);
          alert('源列表已优化');
      }
  };

  // --- 批量操作逻辑 ---
  const handleSelectAll = () => setSelectedApis(new Set(visibleSortedAllSources.map(s => s.api)));
  const handleDeselectAll = () => setSelectedApis(new Set());

  const handleBatchEnable = (enable: boolean) => {
      if (selectedApis.size === 0) return;
      const currentDisabled = new Set(getDisabledSourceApis());
      selectedApis.forEach(api => {
          if (enable) currentDisabled.delete(api);
          else currentDisabled.add(api);
      });
      onUpdateDisabledSources(Array.from(currentDisabled));
      setSelectedApis(new Set());
  };

  const handleBatchDelete = () => {
      if (selectedApis.size === 0) return;
      if (confirm(`确定删除选中的 ${selectedApis.size} 个源？(仅对自定义源有效)`)) {
          const customs = allSources.filter(s => s.isCustom && !selectedApis.has(s.api));
          onUpdateCustomSources(customs);
          setSelectedApis(new Set());
      }
  };

  const toggleSourceEnabled = (api: string, currentEnabled: boolean) => {
      const currentDisabled = new Set(getDisabledSourceApis());
      if (currentEnabled) currentDisabled.add(api);
      else currentDisabled.delete(api);
      onUpdateDisabledSources(Array.from(currentDisabled));
  };

  const handleHandleToggleSelect = (api: string) => {
      const next = new Set(selectedApis);
      if (next.has(api)) next.delete(api);
      else next.add(api);
      setSelectedApis(next);
  };

  // --- 加速设置逻辑 ---
  const saveAcceleration = () => {
      setAccelerationConfig(accUrlInput.trim(), accConfig.enabled);
      setAccConfig({ ...accConfig, url: accUrlInput.trim() });
      alert('加速地址已保存');
  };

  const toggleAcceleration = () => {
      const newState = !accConfig.enabled;
      setAccelerationConfig(accConfig.url, newState);
      setAccConfig({ ...accConfig, enabled: newState });
      alert(newState ? '加速播放已启用' : '加速播放已禁用');
  };

  // --- 豆瓣代理设置逻辑（本地自适应） ---
  const refreshProxyStatus = async () => {
    const resolution = await resolveDoubanProxy(true);
    setProxyResolution(resolution);
  };

  useEffect(() => {
    refreshProxyStatus();
  }, [doubanProxyMode]);

  const selectDoubanProxyMode = (mode: DoubanProxyMode) => {
    setDoubanProxyModeState(mode);
    setDoubanProxyConfig(mode, doubanProxyInput.trim());
    clearDoubanProxyCache();
    setProxyResolution(null);
  };

  const saveDoubanProxy = () => {
    const val = doubanProxyInput.trim();
    setDoubanProxyConfig('custom', val);
    setDoubanProxyModeState('custom');
    clearDoubanProxyCache();
    refreshProxyStatus();
    alert(val ? '自定义豆瓣代理已保存' : '已设为直连（no-referrer）');
  };

  const resetDoubanProxy = () => {
    setDoubanProxyConfig('auto', '');
    setDoubanProxyModeState('auto');
    setDoubanProxyInput('');
    clearDoubanProxyCache();
    refreshProxyStatus();
    alert('已恢复本地自适应代理');
  };

  const saveFallbackProxy = () => {
    setFallbackProxyUrl(fallbackProxyInput.trim());
    clearDoubanProxyCache();
    refreshProxyStatus();
    alert(fallbackProxyInput.trim() ? '公共兜底代理已保存' : '已关闭公共兜底代理（仅使用本地/主机代理）');
  };

  const testDoubanProxy = async () => {
    if (testingProxy) return;
    setTestingProxy(true);
    try {
      const resolution = await resolveDoubanProxy(true);
      setProxyResolution(resolution);
      if (resolution.kind === 'direct') {
        alert('当前为直连模式（无 Referer），豆瓣图片通常返回 418，请改用「本地自适应」或「自定义代理」。');
        return;
      }
      const testImage = 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p480747492.webp';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(resolution.buildUrl(testImage), { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) {
        alert(`代理返回 HTTP ${res.status}：${resolution.label}`);
        return;
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      const isImage = (buf.length > 100 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) // WebP/RIFF
        || (buf.length > 100 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) // PNG
        || (buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8) // JPEG
        || (buf.length > 100 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46); // GIF
      if (isImage) {
        alert(`代理测试成功（图片二进制正常，${buf.length} 字节）：${resolution.label}`);
      } else {
        alert(`代理返回内容不是有效图片（${buf.length} 字节）：${resolution.label}。请检查部署的平台是否已更新 /api/proxy 文件。`);
      }
    } catch (e) {
      alert('代理测试失败：未检测到可用代理，将尝试公共兜底代理或直连');
    } finally {
      setTestingProxy(false);
    }
  };

  // --- 预开下一集开关 ---
  const togglePreloadNext = () => {
      const next = !preloadNext;
      setPreloadNext(next);
      setPreloadNextEnabled(next);
      alert(next ? '已开启预开下一集：播放时将在后台预加载后3集（每集约30秒）' : '已关闭预开下一集');
  };

  const copyToClipboard = async (text: string) => {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        // Fallback
        const el = document.createElement('textarea');
        el.value = text;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedUrl(text);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch (err) {}
  };

  // 统一消息提示：安卓 WebView 下 alert 偶发不显示，追加页面内提示条兜底
  const showBackupMessage = (msg: string) => {
      setBackupNotice(msg);
      setTimeout(() => setBackupNotice(prev => prev === msg ? '' : prev), 6000);
  };

  const handleExportResult = (outcome: any, text: string) => {
      const status = outcome?.status;
      if (status === 'copied' || status === 'manual') {
          setBackupModalText(text);
          setBackupModalOpen(true);
          showBackupMessage(outcome?.message || '备份文本已生成，请复制保存');
          return;
      }
      const msg = outcome?.message || '导出成功';
      alert(msg);
      showBackupMessage(msg);
  };

  const handleExportSources = async () => {
      try {
          const outcome = await exportSourcesData();
          handleExportResult(outcome, buildSourcesBackupJson());
      } catch (err) {
          setBackupModalText(buildSourcesBackupJson());
          setBackupModalOpen(true);
          showBackupMessage('自动导出失败，已展示备份文本，请手动复制保存');
      }
  };

  const handleExportFullBackup = async () => {
      try {
          const outcome = await exportFullBackup();
          handleExportResult(outcome, buildFullBackupJson());
      } catch (err) {
          setBackupModalText(buildFullBackupJson());
          setBackupModalOpen(true);
          showBackupMessage('自动备份失败，已展示备份文本，请手动复制保存');
      }
  };

  const applySourcesJson = (json: any) => {
      const updated = importSourcesData(json);
      const msg = `源列表导入成功（当前自定义源 ${updated.length} 个）`;
      alert(msg);
      showBackupMessage(msg);
      window.location.reload();
  };

  const applyFullJson = (json: any) => {
      const success = importFullBackup(json);
      if (success) {
          alert('全量数据还原成功，即将刷新页面');
          window.location.reload();
      } else {
          alert('还原失败：数据结构不正确');
          showBackupMessage('还原失败：数据结构不正确');
      }
  };

  const handleSourceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) {
          showBackupMessage('未读取到文件，安卓端请改用「粘贴文本导入」');
          return;
      }
      try {
          const text = await readFileAsText(file);
          applySourcesJson(parseBackupText(text));
      } catch (err) {
          alert('导入失败：文件无法读取或不是有效 JSON，请改用「粘贴文本导入」');
          showBackupMessage('文件读取失败，请改用「粘贴文本导入」');
      }
  };

  const fetchRemoteJson = async (url: string): Promise<any> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
          const text = await fetchViaProxy(url.trim(), controller.signal);
          return parseBackupText(text);
      } finally {
          clearTimeout(timer);
      }
  };

  const handleRemoteSourceImport = async () => {
    if (!remoteSourceUrl.trim()) return;
    setIsImporting(true);
    try {
        applySourcesJson(await fetchRemoteJson(remoteSourceUrl));
    } catch (err) {
        alert('远程导入失败：请检查链接有效性或 JSON 格式，也可把内容粘贴到「粘贴文本导入」');
        showBackupMessage('远程导入失败，可改用粘贴文本导入');
    } finally {
        setIsImporting(false);
    }
  };

  const handleBackupUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) {
          showBackupMessage('未读取到文件，安卓端请改用「粘贴文本导入」');
          return;
      }
      try {
          const text = await readFileAsText(file);
          applyFullJson(parseBackupText(text));
      } catch (err) {
          alert('还原失败：文件无法读取或不是有效 JSON，请改用「粘贴文本导入」');
          showBackupMessage('文件读取失败，请改用「粘贴文本导入」');
      }
  };

  const handleRemoteBackupImport = async () => {
    if (!remoteBackupUrl.trim()) return;
    setIsImporting(true);
    try {
        applyFullJson(await fetchRemoteJson(remoteBackupUrl));
    } catch (err) {
        alert('远程备份同步失败：请检查链接有效性或 JSON 格式，也可把内容粘贴到「粘贴文本导入」');
        showBackupMessage('远程备份同步失败，可改用粘贴文本导入');
    } finally {
        setIsImporting(false);
    }
  };

  // 粘贴文本导入（安卓端无需文件选择器/下载权限）
  const handlePasteImport = () => {
      if (!importKind) return;
      try {
          const json = parseBackupText(importText);
          if (!json) { alert('请先粘贴备份 JSON 内容'); return; }
          setImportKind(null);
          setImportText('');
          if (importKind === 'sources') applySourcesJson(json);
          else applyFullJson(json);
      } catch (err) {
          alert('导入失败：粘贴内容不是有效的 JSON');
          showBackupMessage('粘贴内容不是有效的 JSON');
      }
  };

  const handleReadImportClipboard = async () => {
      const text = await readTextFromClipboard();
      if (text) setImportText(text);
      else alert('无法自动读取剪贴板，请长按输入框手动粘贴');
  };

  const handleCopyBackupModalText = async () => {
      const ok = await copyTextToClipboard(backupModalText);
      showBackupMessage(ok ? '备份文本已复制，可粘贴到备忘录/网盘保存' : '复制失败，请长按文本框手动全选复制');
  };

  // 弹窗打开时把焦点移入弹窗，确保电视/键盘可操作且返回键可关闭
  useEffect(() => {
      if (backupModalOpen) requestAnimationFrame(() => focusByKey('backup:copyText'));
      else if (importKind) requestAnimationFrame(() => focusByKey('backup:pasteImportText'));
  }, [backupModalOpen, importKind]);

  const handleClearFavs = () => {
    if (confirmClearFav) {
      clearFavorites();
      setFavorites([]);
      setConfirmClearFav(false);
    } else {
      setConfirmClearFav(true);
      setTimeout(() => setConfirmClearFav(false), 3000);
    }
  };

  const handleRemoveFavorite = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    removeFromFavorites(id);
    setFavorites(getFavorites());
  };
  
  return (
    <main className="flex-grow max-w-7xl mx-auto px-2 sm:px-6 lg:px-8 py-6 w-full animate-fadeIn">
      
      {/* 顶部主切换栏 */}
      <section className="mb-6 sm:mb-8">
          {/* Mobile Layout - Grid */}
          <div className="grid grid-cols-5 gap-2 sm:hidden bg-white dark:bg-slate-800 p-2 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm">
             <MobileNavButton 
                 active={mode === 'SOURCE'}
                 onClick={() => { setMode('SOURCE'); onStateUpdate({ isDoubanMode: false }); }}
                 icon="explore"
                 label="片库"
                 colorClass="bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400"
                 buttonRef={mobileBrowseBtnRef}
             />
             <MobileNavButton 
                 active={mode === 'DOUBAN'}
                 onClick={() => { setMode('DOUBAN'); onStateUpdate({ isDoubanMode: true }); }}
                 icon="whatshot"
                 label="热榜"
                 colorClass="bg-pink-50 dark:bg-pink-900/20 text-pink-600 dark:text-pink-400"
             />
             <MobileNavButton 
                 active={mode === 'LIBRARY'}
                 onClick={() => setMode('LIBRARY')}
                 icon="collections_bookmark"
                 label="收藏"
                 colorClass="bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400"
             />
             <MobileNavButton 
                 active={false}
                 onClick={onOpenSearch}
                 icon="search"
                 label="搜索"
                 colorClass="bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400"
             />
             <MobileNavButton 
                 active={mode === 'SETTINGS'}
                 onClick={() => setMode('SETTINGS')}
                 icon="settings"
                 label="设置"
                 colorClass="bg-gray-100 dark:bg-slate-700 text-gray-900 dark:text-white"
             />
          </div>

          {/* Desktop Layout - Flex Pill */}
          <div className="hidden sm:flex bg-white dark:bg-slate-800 p-2 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm overflow-x-auto hide-scrollbar items-center">
             <div className="flex bg-gray-100 dark:bg-slate-900/50 p-1 rounded-xl w-full sm:w-auto">
                <button 
                    ref={browseModeBtnRef}
                    data-focus-default="browse"
                    onClick={() => { setMode('SOURCE'); onStateUpdate({ isDoubanMode: false }); }}
                    className={`flex-shrink-0 flex items-center justify-center space-x-2 px-5 py-2.5 rounded-lg text-sm font-bold transition-all ${mode === 'SOURCE' ? 'bg-white dark:bg-slate-700 text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-300'}`}
                >
                    <Icon name="explore" className="text-base" /><span>浏览片库</span>
                </button>
                <button 
                    onClick={() => { setMode('DOUBAN'); onStateUpdate({ isDoubanMode: true }); }}
                    className={`flex-shrink-0 flex items-center justify-center space-x-2 px-5 py-2.5 rounded-lg text-sm font-bold transition-all ${mode === 'DOUBAN' ? 'bg-white dark:bg-slate-700 text-pink-600 shadow-sm' : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-300'}`}
                >
                    <Icon name="whatshot" className="text-base" /><span>热榜推荐</span>
                </button>
                <button 
                    onClick={() => setMode('LIBRARY')}
                    className={`flex-shrink-0 flex items-center justify-center space-x-2 px-5 py-2.5 rounded-lg text-sm font-bold transition-all ${mode === 'LIBRARY' ? 'bg-white dark:bg-slate-700 text-purple-600 shadow-sm' : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-300'}`}
                >
                    <Icon name="collections_bookmark" className="text-base" /><span>历史与收藏</span>
                </button>
             </div>
             
             {/* 搜索按钮 + 独立的设置按钮 */}
             <div className="ml-auto pl-2 flex items-center gap-2">
                 <button 
                    onClick={onOpenSearch}
                    className="p-3 rounded-xl transition-all bg-gray-100 dark:bg-slate-700 text-gray-500 hover:bg-blue-100 hover:text-blue-600 dark:hover:bg-slate-600 dark:hover:text-blue-400"
                    title="搜索"
                 >
                     <Icon name="search" className="text-xl" />
                 </button>
                 <button 
                    onClick={() => setMode('SETTINGS')}
                    className={`p-3 rounded-xl transition-all ${mode === 'SETTINGS' ? 'bg-gray-200 dark:bg-slate-600 text-gray-900 dark:text-white' : 'bg-gray-100 dark:bg-slate-700 text-gray-500 hover:bg-gray-200 dark:hover:bg-slate-600'}`}
                    title="设置"
                 >
                     <Icon name="settings" className="text-xl" />
                 </button>
             </div>
          </div>
      </section>

      {/* 核心内容区 */}
      {mode === 'DOUBAN' ? (
        <DoubanModule 
            state={savedState} 
            onUpdate={onStateUpdate} 
            onSelectMovie={(m) => onSearch(m.title, true)} 
        />
      ) : mode === 'LIBRARY' ? (
        <div className="animate-fadeIn min-h-[50vh] space-y-12">
            {/* History Section */}
            <section>
                <div className="flex items-center justify-between mb-6">
                    <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center space-x-2">
                        <Icon name="history" className="text-purple-600" />
                        <span>观看历史 ({history.length})</span>
                    </h2>
                    {history.length > 0 && (
                        <button 
                            onClick={() => {
                                if (confirmClear) {
                                    clearHistory();
                                    setHistory([]);
                                    setConfirmClear(false);
                                } else {
                                    setConfirmClear(true);
                                    setTimeout(() => setConfirmClear(false), 3000);
                                }
                            }} 
                            className={`text-xs px-4 py-2 rounded-lg font-bold transition-all flex items-center space-x-1 ${confirmClear ? 'bg-red-600 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-500 hover:bg-red-50 hover:text-red-500'}`}
                        >
                            <Icon name="delete_sweep" />
                            <span>{confirmClear ? '确认清空?' : '清空全部'}</span>
                        </button>
                    )}
                </div>
                {history.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-gray-400 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-dashed border-gray-200 dark:border-gray-700">
                        <Icon name="history_toggle_off" className="text-4xl mb-2 text-gray-300 dark:text-slate-600" />
                        <p className="text-sm">暂无观看记录</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-6">
                        {history.map((movie) => (
                            <div key={movie.id} className="relative group">
                                <div onClick={() => handleMovieClick(movie)}>
                                     <MovieCard 
                                        movie={movie} 
                                        viewType="HOME" 
                                        onClick={() => {}} 
                                        progress={(movie.currentTime || 0) / 60 * 100}
                                    />
                                </div>
                                 <button 
                                    onClick={(e) => { e.stopPropagation(); removeFromHistory(movie.id); setHistory(getHistory()); }}
                                    className="absolute top-2 right-2 p-1.5 bg-black/60 hover:bg-red-600 text-white rounded-full opacity-0 group-hover:opacity-100 transition-all z-20"
                                    title="删除记录"
                                >
                                    <Icon name="close" className="text-xs" />
                                </button>
                                {movie.currentEpisodeName && (
                                    <div className="absolute bottom-16 right-2 px-1.5 py-0.5 bg-black/70 text-white text-[10px] rounded backdrop-blur-md z-20 pointer-events-none truncate max-w-[80%]">
                                        {movie.currentEpisodeName}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Favorites Section */}
            <section>
                <div className="flex items-center justify-between mb-6">
                    <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center space-x-2">
                        <Icon name="bookmarks" className="text-yellow-600" />
                        <span>我的收藏 ({favorites.length})</span>
                    </h2>
                    {favorites.length > 0 && (
                        <button 
                            onClick={handleClearFavs}
                            className={`text-xs px-4 py-2 rounded-lg font-bold transition-all flex items-center space-x-1 ${confirmClearFav ? 'bg-red-600 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-500 hover:bg-red-50 hover:text-red-500'}`}
                        >
                            <Icon name="delete_forever" />
                            <span>{confirmClearFav ? '确定清空全部?' : '清空收藏夹'}</span>
                        </button>
                    )}
                </div>
                {favorites.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-gray-400 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-dashed border-gray-200 dark:border-gray-700">
                        <Icon name="bookmark_border" className="text-4xl mb-2 text-gray-300 dark:text-slate-600" />
                        <p className="text-sm">暂无收藏内容</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-6">
                        {favorites.map(movie => (
                            <div key={movie.id} className="relative group">
                                <MovieCard movie={movie} viewType="HOME" onClick={() => handleMovieClick(movie)} />
                                 <button 
                                    onClick={(e) => handleRemoveFavorite(e, movie.id)}
                                    className="absolute top-2 right-2 p-1.5 bg-black/60 hover:bg-red-600 text-white rounded-full opacity-0 group-hover:opacity-100 transition-all z-20"
                                    title="取消收藏"
                                >
                                    <Icon name="bookmark_remove" className="text-xs" />
                                </button>
                                {movie.sourceName && (
                                    <div className="absolute bottom-16 right-2 px-1.5 py-0.5 bg-blue-600/80 text-white text-[10px] rounded backdrop-blur-md z-20 pointer-events-none">
                                        {movie.sourceName}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>
        </div>
      ) : mode === 'SETTINGS' ? (
        <section className="animate-fadeIn max-w-4xl mx-auto space-y-8 pb-10">
            {backupNotice && (
                <div className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/50 text-xs font-bold text-blue-700 dark:text-blue-300">
                    <Icon name="info" className="text-base" />
                    <span>{backupNotice}</span>
                    <button onClick={() => setBackupNotice('')} className="ml-auto hover:underline">关闭</button>
                </div>
            )}
            {/* 核心源切换 */}
            <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-6 border-b border-gray-100 dark:border-gray-700 pb-4">
                    <h3 className="text-lg font-bold dark:text-white flex items-center space-x-2">
                        <Icon name="dns" className="text-blue-500" /><span>当前源切换</span>
                    </h3>
                    <div className="flex items-center space-x-2">
                        <span className="text-[11px] text-gray-400 hidden sm:inline">排序</span>
                        <SortControl value={sourceSort} onChange={changeSourceSort} />
                    </div>
                </div>
                {visibleGroups.length > 0 && (
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold text-gray-400 flex items-center space-x-1">
                            <Icon name="folder_open" className="text-sm" /><span>分组显示</span>
                        </span>
                        <button
                            data-focus-key="tab:all"
                            onClick={() => setActiveGroupId('')}
                            className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors ${activeGroupId === '' ? 'bg-blue-600 text-white' : 'bg-gray-100 dark:bg-slate-900 text-gray-500 hover:text-blue-500'}`}
                        >全部</button>
                        {visibleGroups.map(g => (
                            <button
                                key={g.id}
                                data-focus-key={`tab:${g.id}`}
                                onClick={() => setActiveGroupId(g.id)}
                                className={`px-3 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1 transition-colors ${activeGroupId === g.id ? 'bg-blue-600 text-white' : 'bg-gray-100 dark:bg-slate-900 text-gray-500 hover:text-blue-500'}`}
                                title={`只显示「${g.name}」分组的源`}
                            >
                                <Icon name="folder" className="text-xs" />
                                <span>{g.name}（{g.apis.length}）</span>
                            </button>
                        ))}
                        <button
                            data-focus-key="tab:cancelGroups"
                            onClick={handleCancelAllGroups}
                            className="ml-auto px-2.5 py-1 rounded-full text-[11px] font-bold text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 flex items-center space-x-1"
                            title="取消全部分组，恢复原来源列表显示"
                        >
                            <Icon name="link_off" className="text-xs" /><span>取消分组</span>
                        </button>
                    </div>
                )}
                {activeGroup && (
                    <div className="mb-3 flex items-center space-x-1.5 text-[11px] text-blue-500">
                        <Icon name="folder" className="text-sm" />
                        <span>当前显示分组「{activeGroup.name}」的 {visibleSortedSources.length} 个源；点「全部」恢复完整源列表。</span>
                    </div>
                )}
                {hiddenSourceCount > 0 && (
                    <div className="mb-3 flex items-center space-x-1.5 text-[11px] text-gray-400">
                        <Icon name="visibility_off" className="text-sm" />
                        <span>{hiddenSourceCount} 个源属于隐藏分组，未显示在此列表；在下方「源分组」点眼睛图标即可恢复显示。</span>
                    </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {visibleSortedSources.map((s, idx) => {
                        const latencyLabel = getLatencyLabel(s.api);
                        return (
                        <button 
                            key={idx}
                            data-focus-key={`switch:${s.api}`}
                            onClick={() => onSourceChange(s)}
                            className={`p-4 rounded-xl border text-sm font-bold flex items-center justify-between gap-2 transition-all outline-none focus:ring-2 focus:ring-blue-500 ${currentSource.api === s.api ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-500/30' : 'bg-gray-50 dark:bg-slate-900 border-transparent text-gray-700 dark:text-gray-300 hover:border-blue-400'}`}
                        >
                            <span className="truncate">{s.name}</span>
                            <span className="flex items-center space-x-1.5 flex-shrink-0">
                                {latencyLabel && (
                                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${currentSource.api === s.api ? 'bg-white/20 text-white' : getLatencyClass(s.api)}`}>{latencyLabel}</span>
                                )}
                                {currentSource.api === s.api && <Icon name="check_circle" className="text-base" />}
                            </span>
                        </button>
                        );
                    })}
                    <button 
                        onClick={() => setShowAddSource(true)}
                        className="p-4 rounded-xl border border-dashed border-gray-300 dark:border-gray-700 text-gray-400 hover:text-blue-500 hover:border-blue-500 transition-all flex items-center justify-center space-x-2 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                    >
                        <Icon name="add_link" /><span>添加自定义源</span>
                    </button>
                </div>
            </div>

            {/* 设置面板 */}
            <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm">
                <h3 className="text-lg font-bold dark:text-white mb-6 flex items-center space-x-2 border-b border-gray-100 dark:border-gray-700 pb-4">
                    <Icon name="tune" className="text-blue-500" /><span>源站管理与检测</span>
                </h3>
                
                {/* 统计信息 */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
                    <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-xl text-center">
                        <div className="text-2xl font-black text-blue-600 dark:text-blue-400">{allSources.length}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">总源数</div>
                    </div>
                    <div className="bg-green-50 dark:bg-green-900/20 p-4 rounded-xl text-center">
                        <div className="text-2xl font-black text-green-600 dark:text-green-400">{allSources.filter(s => !getDisabledSourceApis().includes(s.api)).length}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">可用源</div>
                    </div>
                    <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-xl text-center">
                        <div className="text-2xl font-black text-purple-600 dark:text-purple-400">{allSources.filter(s => s.isCustom).length}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">自定义源</div>
                    </div>
                    <div className="bg-red-50 dark:bg-red-900/20 p-4 rounded-xl text-center">
                        <div className="text-2xl font-black text-red-600 dark:text-red-400">{getDisabledSourceApis().length}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">已禁用</div>
                    </div>
                </div>

                {/* 源分组管理 */}
                <div className="mb-6 rounded-xl border border-gray-100 dark:border-gray-700 overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-gray-50 dark:bg-slate-900/50 border-b border-gray-100 dark:border-gray-700">
                        <span className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center space-x-1.5">
                            <Icon name="folder_open" className="text-base text-blue-500" />
                            <span>源分组（{groups.length}）</span>
                        </span>
                        <div className="flex items-center space-x-2">
                            <button data-focus-key="grp:smart" onClick={handleSmartGroup} disabled={isClassifying} className="flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-purple-600 text-white text-[11px] font-bold hover:bg-purple-700 disabled:opacity-60 transition-colors" title="3 路并发逐个读取源分类，按分类关键词归入影视 / 成人">
                                <Icon name={isClassifying ? 'sync' : 'auto_awesome'} className={`text-sm ${isClassifying ? 'animate-spin' : ''}`} />
                                <span>{isClassifying ? `读取分类中 ${classifyProgress.current}/${classifyProgress.total}` : (selectedApis.size > 0 ? `按分类智能分组选中源（${selectedApis.size}）` : '按分类智能分组全部源')}</span>
                            </button>
                            {isClassifying && (
                                <button data-focus-key="grp:stopSmart" onClick={stopSmartGroup} className="px-2.5 py-1.5 rounded-lg bg-red-100 text-red-600 text-[11px] font-bold hover:bg-red-200">中断</button>
                            )}
                            {groups.length > 0 && (
                                <button data-focus-key="grp:cancelAll" onClick={handleCancelAllGroups} className="px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-slate-900 text-red-500 text-[11px] font-bold hover:bg-red-50">取消分组</button>
                            )}
                        </div>
                    </div>
                    {isClassifying && (
                        <div className="px-4 py-2 bg-purple-50 dark:bg-purple-900/20 text-[11px] text-purple-700 dark:text-purple-300">
                            <div className="flex items-center justify-between mb-1">
                                <span>{classifyProgress.name}</span>
                                <span>{classifyProgress.current}/{classifyProgress.total}</span>
                            </div>
                            <div className="h-1.5 rounded-full bg-purple-200/60 overflow-hidden">
                                <div className="h-full bg-purple-500 transition-all" style={{ width: `${classifyProgress.total > 0 ? (classifyProgress.current / classifyProgress.total) * 100 : 0}%` }} />
                            </div>
                        </div>
                    )}
                    <div className="px-4 py-3 space-y-2">
                        <div className="flex space-x-2">
                            <input
                                type="text"
                                data-focus-key="grp:newNameInput"
                                value={newGroupName}
                                onChange={e => setNewGroupName(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') handleAddGroup(); }}
                                placeholder="输入分组名称，如 影视 / 成人"
                                className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-blue-500"
                            />
                            <button data-focus-key="grp:addBtn" data-focus-default="settings" onClick={handleAddGroup} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 transition-colors">新建分组</button>
                        </div>

                        {groups.length === 0 ? (
                            <p className="text-[11px] text-gray-400 leading-relaxed">暂无分组。可先新建，或点右上「按分类智能分组全部源」，3 路并发逐个读取源分类（ac=list），按分类关键词自动归入影视 / 成人组。</p>
                        ) : (
                            <div className="space-y-1.5">
                                {groups.map((g, gi) => (
                                    <div key={g.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border ${activeGroupId === g.id ? 'border-blue-400 bg-blue-50/40 dark:bg-blue-900/20' : g.visible ? 'bg-white dark:bg-slate-800 border-gray-200 dark:border-gray-700' : 'bg-gray-50 dark:bg-slate-900/60 border-dashed border-gray-300 dark:border-gray-600'}`}>
                                        <div className="flex items-center">
                                            <button data-focus-key={`grp:${g.id}:up`} onClick={() => handleMoveGroup(g.id, -1)} disabled={gi === 0} className="p-0.5 text-gray-400 hover:text-blue-500 disabled:opacity-30" title="上移"><Icon name="arrow_upward" className="text-sm" /></button>
                                            <button data-focus-key={`grp:${g.id}:down`} onClick={() => handleMoveGroup(g.id, 1)} disabled={gi === groups.length - 1} className="p-0.5 text-gray-400 hover:text-blue-500 disabled:opacity-30" title="下移"><Icon name="arrow_downward" className="text-sm" /></button>
                                        </div>
                                        <Icon name={g.visible ? 'folder' : 'visibility_off'} className={`text-base ${g.visible ? 'text-blue-500' : 'text-gray-400'}`} />
                                        {renamingGroupId === g.id ? (
                                            <input
                                                autoFocus
                                                data-focus-key={`grp:${g.id}:renameInput`}
                                                value={renameInput}
                                                onChange={e => setRenameInput(e.target.value)}
                                                onBlur={() => handleRenameGroup(g.id)}
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter') handleRenameGroup(g.id);
                                                    if (e.key === 'Escape') { setRenamingGroupId(null); setRenameInput(''); requestAnimationFrame(() => focusByKey(`grp:${g.id}:name`)); }
                                                }}
                                                className="w-28 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-0.5 text-xs outline-none focus:ring-2 focus:ring-blue-500"
                                            />
                                        ) : (
                                            <button data-focus-key={`grp:${g.id}:name`} onClick={() => { setRenamingGroupId(g.id); setRenameInput(g.name); }} className="text-xs font-bold text-gray-700 dark:text-gray-200 hover:text-blue-500" title="点击重命名">{g.name}</button>
                                        )}
                                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-gray-300">{g.apis.length} 个源</span>
                                        {!g.visible && <span className="text-[10px] font-bold text-amber-500">已隐藏</span>}
                                        <div className="ml-auto flex items-center gap-1">
                                            <button data-focus-key={`grp:${g.id}:view`} onClick={() => setActiveGroupId(g.id)} className="px-2 py-1 rounded text-[10px] font-bold bg-purple-50 text-purple-600 hover:bg-purple-100" title="在源切换列表与源列表中只显示本组">查看</button>
                                            <button data-focus-key={`grp:${g.id}:assign`} onClick={() => handleAssignSelectedToGroup(g.id)} disabled={selectedApis.size === 0} className="px-2 py-1 rounded text-[10px] font-bold bg-blue-50 text-blue-600 hover:bg-blue-100 disabled:opacity-40" title="把下方源列表勾选的源归入本组">归入选中</button>
                                            <button data-focus-key={`grp:${g.id}:visible`} onClick={() => handleToggleGroupVisible(g.id)} className="p-1 rounded text-gray-400 hover:text-blue-500 hover:bg-blue-50" title={g.visible ? '隐藏该分组（组内源不出现在切换列表）' : '显示该分组'}>
                                                <Icon name={g.visible ? 'visibility' : 'visibility_off'} className="text-sm" />
                                            </button>
                                            <button data-focus-key={`grp:${g.id}:delete`} onClick={() => handleDeleteGroup(g.id)} className="p-1 rounded text-gray-400 hover:text-red-500 hover:bg-red-50" title="删除分组（源不会被删除）">
                                                <Icon name="delete" className="text-sm" />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                                {selectedApis.size > 0 && (
                                    <button data-focus-key="grp:unassignSelected" onClick={handleUnassignSelected} className="text-[10px] font-bold text-gray-500 hover:text-red-500 hover:underline">把选中的 {selectedApis.size} 个源移出分组</button>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* 操作栏：健康检测与延迟测速合并为一个测速入口 */}
                <div className="flex flex-wrap gap-3 mb-4">
                    <button 
                        onClick={runSourceCheck} 
                        disabled={isCheckingSources}
                        title={selectedApis.size > 0 ? `当前已勾选 ${selectedApis.size} 个源，仅对选中源测速；取消勾选后测全部源` : '未勾选源时测全部源；勾选后可只测选中源'}
                        className={`flex items-center space-x-2 px-5 py-2.5 rounded-lg font-bold text-sm transition-all shadow-sm ${isCheckingSources ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-blue-600 text-white hover:bg-blue-700'}`}
                    >
                        {isCheckingSources ? <Icon name="sync" className="animate-spin" /> : <Icon name="speed" />}
                        <span>{isCheckingSources ? '正在 3 路并发测速...' : (selectedApis.size > 0 ? `一键测速选中源（${selectedApis.size} 个 · 3路并发）` : '一键测速（3路并发 · 检测 + 延迟）')}</span>
                    </button>

                    {isCheckingSources && (
                        <button
                            onClick={stopSourceCheck}
                            className="flex items-center space-x-2 px-5 py-2.5 rounded-lg font-bold text-sm bg-red-600 text-white hover:bg-red-700 transition-all shadow-sm"
                        >
                            <Icon name="stop_circle" />
                            <span>中断测速</span>
                        </button>
                    )}
                    
                    <div className="flex-1"></div>

                    {selectedApis.size > 0 && (
                        <>
                            <div className="flex items-center space-x-1">
                                <select
                                    data-focus-key="batch:groupSelect"
                                    value=""
                                    onChange={e => { if (e.target.value !== '__smart') { handleAssignSelectedToGroup(e.target.value); } else { handleSmartGroup(); } }}
                                    className="px-3 py-2 bg-blue-50 text-blue-700 rounded-lg text-xs font-bold outline-none"
                                    title="批量归组"
                                >
                                    <option value="">加入分组…</option>
                                    <option value="__smart">按分类智能分组（影视/成人）</option>
                                    {groups.map(g => <option key={g.id} value={g.id}>{g.name}（{g.apis.length}）</option>)}
                                </select>
                            </div>
                            <button onClick={() => handleBatchEnable(true)} className="px-4 py-2 bg-green-100 text-green-700 hover:bg-green-200 rounded-lg text-xs font-bold transition-colors">启用选中</button>
                            <button onClick={() => handleBatchEnable(false)} className="px-4 py-2 bg-gray-100 text-gray-700 hover:bg-gray-200 rounded-lg text-xs font-bold transition-colors">禁用选中</button>
                            <button onClick={handleBatchDelete} className="px-4 py-2 bg-red-100 text-red-700 hover:bg-red-200 rounded-lg text-xs font-bold transition-colors">删除选中</button>
                        </>
                    )}
                </div>

                {/* 测速结果：应用清理计划 + 按延迟排序设置 */}
                {maintenanceStats && !isCheckingSources && (
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-5 px-4 py-3 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/50 animate-fadeIn">
                        <div className="flex flex-wrap items-center space-x-3 text-xs font-bold text-blue-700 dark:text-blue-300">
                            <Icon name="speed" className="text-sm" />
                            <span>{maintenanceStats.scopeApis ? `测速完成（已测 ${maintenanceStats.total} 个选中源）` : '测速完成'}</span>
                            <span className="text-green-600 dark:text-green-400">正常 {maintenanceStats.cleanedList.length}</span>
                            <span className="text-red-500 dark:text-red-400">失效 {maintenanceStats.dead}</span>
                            <span className="text-orange-500 dark:text-orange-400">重复 {maintenanceStats.duplicates}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <button onClick={confirmCleanup} className="flex items-center space-x-2 px-4 py-2 rounded-lg font-bold text-xs bg-green-600 text-white hover:bg-green-700 transition-all shadow-sm">
                                <Icon name="cleaning_services" /><span>应用清理计划</span>
                            </button>
                            <div className="flex items-center space-x-2">
                                <span className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center space-x-1">
                                    <Icon name="sort" className="text-sm text-blue-500" />
                                    <span>按延迟排序</span>
                                </span>
                                <SortControl value={sourceSort} onChange={changeSourceSort} />
                            </div>
                        </div>
                    </div>
                )}

                {/* 进度条 */}
                {isCheckingSources && (
                     <div className="mb-6 bg-gray-100 dark:bg-slate-700 rounded-full h-4 overflow-hidden relative">
                         <div className="h-full bg-blue-500 transition-all duration-300 relative overflow-hidden" style={{ width: `${checkProgress.total > 0 ? (checkProgress.current / checkProgress.total) * 100 : 0}%` }}>
                              <div className="absolute inset-0 bg-white/20 animate-pulse"></div>
                         </div>
                         <div className="absolute inset-0 flex items-center justify-center text-[9px] font-bold text-gray-600 dark:text-gray-300">
                             {checkProgress.name} ({checkProgress.current}/{checkProgress.total})
                         </div>
                     </div>
                )}

                {checkInterrupted && !isCheckingSources && (
                    <div className="mb-5 flex items-center space-x-2 px-4 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 text-xs font-bold">
                        <Icon name="info" className="text-base" />
                        <span>{checkProgress.name}（{checkProgress.current}/{checkProgress.total}）：已停止后续请求，未生成清理计划；已测得的延迟已保留。</span>
                        <button onClick={() => setCheckInterrupted(false)} className="ml-auto hover:underline">关闭</button>
                    </div>
                )}
                
                {/* 列表头 */}
                <div className="flex items-center justify-between py-2 px-4 bg-gray-50 dark:bg-slate-900/50 border-b border-gray-200 dark:border-gray-700 text-xs font-bold text-gray-500 dark:text-gray-400">
                    <div className="flex items-center space-x-3 w-1/3">
                        <button data-focus-key="src:selectAll" onClick={visibleSortedAllSources.length > 0 && visibleSortedAllSources.every(s => selectedApis.has(s.api)) ? handleDeselectAll : handleSelectAll} className="hover:text-blue-500">
                            <Icon name={visibleSortedAllSources.length > 0 && visibleSortedAllSources.every(s => selectedApis.has(s.api)) ? "check_box" : "check_box_outline_blank"} />
                        </button>
                        <span>源名称{activeGroup ? `（${activeGroup.name}）` : ''}</span>
                    </div>
                    <div className="w-1/3 text-center">状态 / 延迟</div>
                    <div className="w-1/3 text-right">操作</div>
                </div>

                {/* 源列表 */}
                <div className="max-h-[500px] overflow-y-auto custom-scrollbar border border-gray-100 dark:border-gray-700 rounded-b-xl divide-y divide-gray-100 dark:divide-gray-700">
                    {visibleSortedAllSources.map((s, idx) => {
                        const isDisabled = getDisabledSourceApis().includes(s.api);
                        const isDead = maintenanceStats?.deadApis.includes(s.api);
                        const isDup = maintenanceStats?.duplicateApis.includes(s.api);
                        const latencyLabel = getLatencyLabel(s.api);
                        
                        return (
                            <div key={idx} className={`flex items-center justify-between p-3 text-sm hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${isDisabled ? 'opacity-60 bg-gray-50/50' : ''}`}>
                                <div className="flex items-center space-x-3 w-1/3 overflow-hidden pr-2">
                                    <button data-focus-key={`src:${s.api}:check`} onClick={() => handleHandleToggleSelect(s.api)} className={`flex-shrink-0 text-gray-400 ${selectedApis.has(s.api) ? 'text-blue-500' : ''}`}>
                                         <Icon name={selectedApis.has(s.api) ? "check_box" : "check_box_outline_blank"} />
                                    </button>
                                    <div className="flex flex-col min-w-0">
                                        <span className="font-medium truncate dark:text-gray-200" title={s.name}>
                                            {s.name}
                                            {s.isCustom && <span className="ml-2 text-[10px] bg-purple-100 text-purple-600 px-1.5 py-0.5 rounded">自定义</span>}
                                            {apiGroupMap.get(s.api) && (
                                                <span className="ml-2 text-[10px] bg-blue-50 text-blue-600 px-1.5 py-0.5 rounded">{apiGroupMap.get(s.api)?.name}</span>
                                            )}
                                        </span>
                                        <div className="flex items-center space-x-1 text-[10px] text-gray-400 mt-0.5">
                                            <span className="truncate max-w-[200px]" title={s.api}>{s.api}</span>
                                            <button 
                                                data-focus-key={`src:${s.api}:copy`}
                                                onClick={(e) => { e.stopPropagation(); copyToClipboard(s.api); }}
                                                className={`${copiedUrl === s.api ? 'text-green-500' : 'hover:text-blue-500'} transition-colors flex-shrink-0`}
                                                title="复制地址"
                                            >
                                                <Icon name={copiedUrl === s.api ? "check" : "content_copy"} className="text-[10px]" />
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                <div className="w-1/3 flex flex-col items-center justify-center gap-1">
                                     <div>
                                     {isDead ? (
                                         <span className="text-red-500 text-xs font-bold bg-red-50 px-2 py-1 rounded">失效</span>
                                     ) : isDup ? (
                                         <span className="text-orange-500 text-xs font-bold bg-orange-50 px-2 py-1 rounded">重复</span>
                                     ) : isDisabled ? (
                                         <span className="text-gray-400 text-xs font-bold bg-gray-100 px-2 py-1 rounded">已禁用</span>
                                     ) : (
                                         <span className="text-green-500 text-xs font-bold bg-green-50 px-2 py-1 rounded">正常</span>
                                     )}
                                     </div>
                                     {latencyLabel && (
                                         <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${getLatencyClass(s.api)}`}>{latencyLabel}</span>
                                     )}
                                </div>
                                <div className="w-1/3 flex justify-end items-center space-x-2">
                                     <select
                                        data-focus-key={`src:${s.api}:group`}
                                        value={apiGroupMap.get(s.api)?.id || ''}
                                        onChange={e => handleAssignOneSourceToGroup(s.api, e.target.value)}
                                        className="text-[10px] font-bold bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded px-1 py-1 max-w-[88px]"
                                        title="手动归组"
                                     >
                                        <option value="">未分组</option>
                                        {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                                     </select>
                                     <button 
                                        onClick={() => toggleSourceEnabled(s.api, !isDisabled)}
                                        className={`p-1.5 rounded-lg transition-colors ${isDisabled ? 'text-gray-400 hover:text-green-500 bg-gray-100 hover:bg-green-50' : 'text-green-500 hover:text-gray-400 bg-green-50 hover:bg-gray-100'}`}
                                        title={isDisabled ? "启用" : "禁用"}
                                     >
                                         <Icon name={isDisabled ? "play_arrow" : "pause"} className="text-sm" />
                                     </button>
                                     {s.isCustom && (
                                         <button 
                                            onClick={() => { if(confirm(`删除源: ${s.name}?`)) onRemoveCustomSource(s.api); }}
                                            className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors"
                                            title="删除"
                                         >
                                             <Icon name="delete" className="text-sm" />
                                         </button>
                                     )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* 高级功能区 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                
                {/* 播放加速配置 */}
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm">
                    <h3 className="font-bold dark:text-white mb-4 flex items-center space-x-2"><Icon name="speed" className="text-orange-500" /><span>播放加速服务</span></h3>
                    <div className="space-y-4">
                        <div className="flex items-center space-x-3 p-3 bg-orange-50 dark:bg-orange-900/10 rounded-xl">
                             <div className={`w-10 h-6 rounded-full p-1 cursor-pointer transition-colors ${accConfig.enabled ? 'bg-green-500' : 'bg-gray-300'}`} onClick={toggleAcceleration}>
                                 <div className={`bg-white w-4 h-4 rounded-full shadow-sm transform transition-transform ${accConfig.enabled ? 'translate-x-4' : ''}`}></div>
                             </div>
                             <span className="text-sm font-bold text-gray-700 dark:text-gray-300">{accConfig.enabled ? '加速服务已开启' : '加速服务已关闭'}</span>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-gray-400 mb-1">加速节点地址</label>
                            <div className="flex space-x-2">
                                <input type="text" value={accUrlInput} onChange={e => setAccUrlInput(e.target.value)} className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-orange-500" />
                                <button onClick={saveAcceleration} className="px-3 py-2 bg-orange-500 text-white rounded-lg text-xs font-bold">保存</button>
                            </div>
                            <p className="text-[10px] text-gray-400 mt-2">注：开启后将使用第三方节点转发m3u8流量，可解决部分资源跨域或加载慢的问题。</p>
                        </div>
                    </div>
                </div>

                {/* 豆瓣代理配置（本地自适应版） */}
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm">
                    <h3 className="font-bold dark:text-white mb-4 flex items-center space-x-2"><Icon name="image" className="text-pink-500" /><span>豆瓣图片/API代理（本地版）</span></h3>
                    <div className="space-y-4">
                        <div>
                            <label className="block text-xs font-bold text-gray-400 mb-2">代理模式</label>
                            <div className="grid grid-cols-3 gap-2">
                                {DOUBAN_PROXY_MODE_OPTIONS.map(opt => (
                                    <button
                                        key={opt.value}
                                        onClick={() => selectDoubanProxyMode(opt.value)}
                                        className={`flex items-center justify-center space-x-1 px-2 py-2 rounded-lg text-[11px] font-bold border transition-all ${doubanProxyMode === opt.value ? 'bg-pink-500 border-pink-500 text-white shadow-sm' : 'bg-gray-50 dark:bg-slate-900 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-pink-400'}`}
                                    >
                                        <Icon name={opt.icon} className="text-sm" />
                                        <span>{opt.label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                        {doubanProxyMode === 'custom' && (
                            <div>
                                <label className="block text-xs font-bold text-gray-400 mb-1">自定义代理地址（支持 /api/proxy?url= 或前缀式）</label>
                                <div className="flex space-x-2">
                                    <input type="text" value={doubanProxyInput} onChange={e => setDoubanProxyInput(e.target.value)} placeholder="例如: http://192.168.1.10:3000/api/proxy?url=" className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-pink-500" />
                                    <button onClick={saveDoubanProxy} className="px-3 py-2 bg-pink-500 text-white rounded-lg text-xs font-bold">保存</button>
                                </div>
                            </div>
                        )}
                        {doubanProxyMode === 'auto' && (
                            <div>
                                <label className="block text-xs font-bold text-gray-400 mb-1">公共兜底代理（仅本地/主机代理均不可用时启用，清空即关闭）</label>
                                <div className="flex space-x-2">
                                    <input type="text" value={fallbackProxyInput} onChange={e => setFallbackProxyInput(e.target.value)} placeholder="留空则不使用公共兜底" className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-pink-500" />
                                    <button onClick={saveFallbackProxy} className="px-3 py-2 bg-gray-600 text-white rounded-lg text-xs font-bold">保存</button>
                                </div>
                            </div>
                        )}
                        <div className="flex flex-wrap justify-between items-center gap-2 pt-1">
                            <p className="text-[10px] text-gray-400 flex items-center space-x-1">
                                <Icon name={proxyResolution?.kind === 'direct' ? 'cloud_off' : 'lan'} className="text-xs" />
                                <span>当前识别：{proxyResolution ? proxyResolution.label : '检测中...'}</span>
                            </p>
                            <div className="flex items-center space-x-3">
                                <button onClick={refreshProxyStatus} className="text-[10px] text-gray-500 hover:underline">重新检测</button>
                                <button onClick={testDoubanProxy} disabled={testingProxy} className="text-[10px] text-pink-500 font-bold hover:underline disabled:opacity-50">{testingProxy ? '测试中...' : '测试代理'}</button>
                                <button onClick={resetDoubanProxy} className="text-[10px] text-blue-500 hover:underline">恢复本地默认</button>
                            </div>
                        </div>
                        <p className="text-[10px] text-gray-400 leading-relaxed">
                            本地自适应按顺序识别：Electron 内置代理 → 当前部署主机同源 <code className="bg-gray-100 dark:bg-slate-900 px-1 rounded">/api/proxy</code>（Vercel / Cloudflare Pages 需部署最新 api、functions 文件）→ 本机 <code className="bg-gray-100 dark:bg-slate-900 px-1 rounded">npm run proxy</code>（127.0.0.1:3000）→ 公共兜底代理。豆瓣图片无 Referer 会返回 418，不建议选「直连」。
                        </p>
                    </div>
                </div>

                {/* 预开下一集 */}
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm md:col-span-2">
                    <h3 className="font-bold dark:text-white mb-4 flex items-center space-x-2"><Icon name="skip_next" className="text-teal-500" /><span>预开下一集（无感切集）</span></h3>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="space-y-1">
                            <div className="flex items-center space-x-3">
                                <div
                                    onClick={togglePreloadNext}
                                    className={`w-10 h-6 rounded-full p-1 cursor-pointer transition-colors flex-shrink-0 ${preloadNext ? 'bg-teal-500' : 'bg-gray-300 dark:bg-slate-600'}`}
                                >
                                    <div className={`bg-white w-4 h-4 rounded-full shadow-sm transform transition-transform ${preloadNext ? 'translate-x-4' : ''}`}></div>
                                </div>
                                <span className="text-sm font-bold text-gray-700 dark:text-gray-300">{preloadNext ? '已开启' : '已关闭'}</span>
                            </div>
                            <p className="text-[11px] text-gray-400 leading-relaxed pt-1">
                                开启后，播放时会在后台同时打开后 3 集播放器，每集预先缓冲约 30 秒；点击“下一集”或自动连播时可直接命中已缓冲画面，实现无感切集。关闭后不占用额外流量与内存。
                            </p>
                        </div>
                        <span className={`self-start sm:self-center px-3 py-1 rounded-full text-[10px] font-bold flex-shrink-0 ${preloadNext ? 'bg-teal-50 dark:bg-teal-900/20 text-teal-600 dark:text-teal-400' : 'bg-gray-100 dark:bg-slate-700 text-gray-500'}`}>
                            {preloadNext ? '后台预加载中' : '节省流量'}
                        </span>
                    </div>
                </div>

                {/* 导入导出 */}
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-gray-200 dark:border-gray-700 shadow-sm md:col-span-2">
                    <h3 className="font-bold dark:text-white mb-4 flex items-center space-x-2"><Icon name="import_export" className="text-purple-500" /><span>数据备份与同步</span></h3>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                         {/* 源导入导出 */}
                         <div className="space-y-4">
                             <h4 className="text-sm font-bold text-gray-600 dark:text-gray-300">源列表维护</h4>
                             <div className="flex space-x-2">
                                 <button data-focus-key="backup:exportSources" onClick={handleExportSources} className="flex-1 py-2 border border-gray-200 dark:border-gray-600 rounded-lg text-xs hover:bg-gray-50 dark:hover:bg-slate-700 font-bold flex items-center justify-center space-x-1"><Icon name="file_download" /><span>导出源文件</span></button>
                                 <button data-focus-key="backup:importSources" onClick={() => sourceFileRef.current?.click()} className="flex-1 py-2 bg-blue-50 text-blue-600 rounded-lg text-xs font-bold hover:bg-blue-100 flex items-center justify-center space-x-1"><Icon name="file_upload" /><span>导入源文件</span></button>
                                 <input type="file" ref={sourceFileRef} onChange={handleSourceUpload} className="hidden" accept=".json,.txt,application/json,text/plain" />

                             </div>
                             
                             <button data-focus-key="backup:pasteSources" onClick={() => { setImportKind('sources'); setImportText(''); }} className="w-full py-1.5 rounded-lg bg-blue-50/70 text-blue-600 text-[11px] font-bold hover:bg-blue-100 flex items-center justify-center space-x-1"><Icon name="content_paste" className="text-sm" /><span>粘贴文本导入源文件（安卓推荐）</span></button>

                             <div className="bg-gray-50 dark:bg-slate-900/50 p-3 rounded-xl space-y-3">
                                 <label className="text-xs font-bold text-gray-500">远程源订阅</label>
                                 <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
                                     {REMOTE_SOURCE_PRESETS.map((p, i) => (
                                         <button 
                                             key={i} 
                                             onClick={() => setRemoteSourceUrl(p.url)}
                                             className={`px-3 py-2 rounded-lg text-xs font-bold text-left truncate border transition-all outline-none focus:ring-2 focus:ring-purple-500 ${remoteSourceUrl === p.url ? 'bg-purple-600 border-purple-600 text-white shadow-md' : 'bg-white dark:bg-slate-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-purple-400'}`}
                                         >
                                             {p.name}
                                         </button>
                                     ))}
                                 </div>
                                 <div className="flex space-x-2">
                                     <input type="text" value={remoteSourceUrl} onChange={e => setRemoteSourceUrl(e.target.value)} className="flex-1 bg-white dark:bg-slate-800 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-purple-500" placeholder="输入远程JSON地址" />
                                     <button onClick={handleRemoteSourceImport} disabled={isImporting} className="px-4 py-2 bg-purple-600 text-white rounded-lg text-xs font-bold disabled:opacity-50 hover:bg-purple-700 transition-colors shadow-sm">
                                         {isImporting ? '同步中' : '同步'}
                                     </button>
                                 </div>
                             </div>
                         </div>

                         {/* 全量备份 */}
                         <div className="space-y-4">
                             <h4 className="text-sm font-bold text-gray-600 dark:text-gray-300">全站数据备份</h4>
                             <div className="flex space-x-2">
                                 <button data-focus-key="backup:exportFull" onClick={handleExportFullBackup} className="flex-1 py-2 border border-gray-200 dark:border-gray-600 rounded-lg text-xs hover:bg-gray-50 dark:hover:bg-slate-700 font-bold flex items-center justify-center space-x-1"><Icon name="archive" /><span>一键备份</span></button>
                                 <button data-focus-key="backup:importFull" onClick={() => backupFileRef.current?.click()} className="flex-1 py-2 bg-green-50 text-green-600 rounded-lg text-xs font-bold hover:bg-green-100 flex items-center justify-center space-x-1"><Icon name="unarchive" /><span>一键还原</span></button>
                                 <input type="file" ref={backupFileRef} onChange={handleBackupUpload} className="hidden" accept=".json,application/json" />
                             </div>

                             <button data-focus-key="backup:pasteFull" onClick={() => { setImportKind('full'); setImportText(''); }} className="w-full py-1.5 rounded-lg bg-green-50/70 text-green-600 text-[11px] font-bold hover:bg-green-100 flex items-center justify-center space-x-1"><Icon name="content_paste" className="text-sm" /><span>粘贴文本还原全站数据（安卓推荐）</span></button>

                             <div className="bg-gray-50 dark:bg-slate-900/50 p-3 rounded-xl space-y-3">
                                 <label className="text-xs font-bold text-gray-500">远程备份恢复</label>
                                 <div className="flex space-x-2">
                                     <input type="text" value={remoteBackupUrl} onChange={e => setRemoteBackupUrl(e.target.value)} className="flex-1 border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1.5 text-xs" placeholder="输入备份文件URL" />
                                     <button onClick={handleRemoteBackupImport} disabled={isImporting} className="px-3 py-1.5 bg-gray-600 text-white rounded-lg text-xs font-bold disabled:opacity-50">
                                         {isImporting ? '下载中' : '恢复'}
                                     </button>
                                 </div>
                             </div>

                             <div className="pt-2">
                                 <button onClick={onResetSources} className="w-full py-2 border border-red-200 text-red-500 hover:bg-red-50 rounded-lg text-xs font-bold transition-colors">重置所有设置 (危险)</button>
                             </div>
                         </div>
                    </div>
                </div>
            </div>
        </section>
      ) : (
        <section>
          {/* 分类筛选条 - 始终显示（如果有数据） */}
          {savedState.categories.length > 0 && (
              <div className="mb-6">
                  <div className="flex flex-wrap gap-2">
                      <button 
                          onClick={() => {
                              onStateUpdate({ activeCategoryId: '', movies: [], page: 1, loading: true });
                              loadData(currentSource.api, '', 1);
                          }} 
                          className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${!savedState.activeCategoryId ? 'bg-blue-600 text-white shadow-md' : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-slate-700'}`}
                      >
                          全部
                      </button>
                      {savedState.categories.map(cat => (
                          <button 
                              key={cat.id} 
                              onClick={() => {
                                  onStateUpdate({ activeCategoryId: cat.id, movies: [], page: 1, loading: true });
                                  loadData(currentSource.api, cat.id, 1);
                              }}
                              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${savedState.activeCategoryId === cat.id ? 'bg-blue-600 text-white shadow-md' : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-slate-700'}`}
                          >
                              {cat.name}
                          </button>
                      ))}
                  </div>
              </div>
          )}

          {savedState.loading ? (
             <div className="flex flex-col justify-center items-center py-32 space-y-4 animate-fadeIn">
                <div className="animate-spin rounded-full h-10 w-10 border-4 border-gray-200 dark:border-gray-700 border-t-blue-600 dark:border-t-blue-500"></div>
                <p className="text-sm font-bold text-gray-500 dark:text-gray-400 animate-pulse">加载中..</p>
             </div>
          ) : savedState.error ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                  <Icon name="cloud_off" className="text-5xl text-gray-300 mb-4" />
                  <p className="text-gray-500 mb-2">无法连接到源站</p>
                  <button onClick={() => loadData(currentSource.api, savedState.activeCategoryId, 1)} className="text-blue-500 hover:underline px-4 py-2">点击重试</button>
              </div>
          ) : savedState.movies.length === 0 ? (
               <div className="flex flex-col items-center justify-center py-20 text-center">
                  <Icon name="inbox" className="text-5xl text-gray-300 mb-4" />
                  <p className="text-gray-500">该分类下暂无内容</p>
              </div>
          ) : (
            <>
                {/* 恢复为 Grid 布局 */}
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-6">
                    {savedState.movies.map((movie) => (
                        <div key={movie.id}>
                             <MovieCard movie={movie} viewType="HOME" onClick={() => handleMovieClick(movie)} />
                        </div>
                    ))}
                </div>
                
                <div className="mt-8 flex justify-center pb-8">
                    <button 
                        onClick={() => loadData(currentSource.api, savedState.activeCategoryId, savedState.page + 1)}
                        className="px-8 py-3 bg-white dark:bg-slate-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 rounded-full font-bold hover:shadow-lg hover:border-blue-400 transition-all text-sm flex items-center space-x-2"
                    >
                        <span>加载更多内容</span>
                        <Icon name="expand_more" />
                    </button>
                </div>
            </>
          )}
        </section>
      )}

      {showAddSource && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowAddSource(false)}></div>
          <form onSubmit={handleAddSourceSubmit} className="relative bg-white dark:bg-slate-800 rounded-3xl p-8 w-full max-w-md shadow-2xl border border-gray-200 dark:border-gray-700">
            <h3 className="text-xl font-bold dark:text-white mb-6 flex items-center gap-2"><Icon name="add_link" className="text-blue-500" />添加自定义源</h3>
            <div className="space-y-4">
              <input required type="text" placeholder="源名称" className="w-full bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3 text-sm" value={newSourceName} onChange={e => setNewSourceName(e.target.value)}/>
              <div>
                <input required type="text" placeholder="采集接口URL" className="w-full bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-xl px-4 py-3 text-sm" value={newSourceApi} onChange={e => setNewSourceApi(e.target.value)}/>
                <p className="text-[10px] text-gray-400 mt-1.5 ml-1">示例: https://api.example.com/api.php/provide/vod/at/xml</p>
              </div>
            </div>
            <div className="flex gap-3 mt-8">
              <button type="button" onClick={() => setShowAddSource(false)} className="flex-1 px-4 py-3 rounded-xl text-sm font-bold text-gray-500 hover:bg-gray-100">取消</button>
              <button type="submit" className="flex-1 px-4 py-3 rounded-xl text-sm font-bold bg-blue-600 text-white shadow-lg">确认添加</button>
            </div>
          </form>
        </div>
      )}

      {/* 安卓备份文本弹窗：下载/分享不可用时手动复制保存 */}
      {backupModalOpen && (
        <div
          data-dpad-blocking="true"
          className="fixed inset-0 z-[110] flex items-center justify-center px-4"
          onKeyDown={e => {
            if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack' || e.keyCode === 461 || e.keyCode === 10009) {
              e.stopPropagation();
              setBackupModalOpen(false);
              requestAnimationFrame(() => focusByKey('backup:exportFull'));
            }
          }}
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setBackupModalOpen(false)}></div>
          <div className="relative bg-white dark:bg-slate-800 rounded-3xl p-6 w-full max-w-xl shadow-2xl border border-gray-200 dark:border-gray-700 space-y-4">
            <h3 className="text-lg font-bold dark:text-white flex items-center gap-2"><Icon name="archive" className="text-purple-500" />备份文本（手动保存）</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">安卓端若未自动生成文件，请复制下面内容粘贴到备忘录、微信或网盘保存；还原时使用「粘贴文本导入」。</p>
            <textarea
              readOnly
              value={backupModalText}
              onFocus={e => e.currentTarget.select()}
              className="w-full h-56 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-xl p-3 text-[11px] font-mono outline-none"
            />
            <div className="flex gap-3">
              <button data-focus-key="backup:copyText" onClick={handleCopyBackupModalText} className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-blue-600 text-white">复制备份文本</button>
              <button data-focus-key="backup:closeExportModal" onClick={() => { setBackupModalOpen(false); requestAnimationFrame(() => focusByKey('backup:exportFull')); }} className="flex-1 py-2.5 rounded-xl text-sm font-bold text-gray-500 hover:bg-gray-100">关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 安卓粘贴文本导入弹窗：不依赖系统文件选择器 */}
      {importKind && (
        <div
          data-dpad-blocking="true"
          className="fixed inset-0 z-[110] flex items-center justify-center px-4"
          onKeyDown={e => {
            if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack' || e.keyCode === 461 || e.keyCode === 10009) {
              e.stopPropagation();
              setImportKind(null);
              requestAnimationFrame(() => focusByKey(importKind === 'sources' ? 'backup:pasteSources' : 'backup:pasteFull'));
            }
          }}
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setImportKind(null)}></div>
          <div className="relative bg-white dark:bg-slate-800 rounded-3xl p-6 w-full max-w-xl shadow-2xl border border-gray-200 dark:border-gray-700 space-y-4">
            <h3 className="text-lg font-bold dark:text-white flex items-center gap-2"><Icon name="content_paste" className="text-green-500" />{importKind === 'sources' ? '粘贴文本导入源文件' : '粘贴文本还原全站数据'}</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">把备份 JSON 内容粘贴到下方（支持从文件/聊天记录复制），或点「读取剪贴板」自动填入。</p>
            <textarea
              autoFocus
              data-focus-key="backup:pasteImportText"
              value={importText}
              onChange={e => setImportText(e.target.value)}
              placeholder='粘贴 JSON 内容，例如 [{ "name": "自定义源", "url": "https://..." }]'
              className="w-full h-56 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-xl p-3 text-[11px] font-mono outline-none focus:ring-2 focus:ring-green-500"
            />
            <div className="flex flex-wrap gap-3">
              <button data-focus-key="backup:readClipboard" onClick={handleReadImportClipboard} className="px-4 py-2.5 rounded-xl text-xs font-bold bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-300">读取剪贴板</button>
              <button data-focus-key="backup:confirmPaste" onClick={handlePasteImport} className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-green-600 text-white">确认导入</button>
              <button data-focus-key="backup:closeImportModal" onClick={() => setImportKind(null)} className="px-4 py-2.5 rounded-xl text-xs font-bold text-gray-500 hover:bg-gray-100">取消</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default Home;
