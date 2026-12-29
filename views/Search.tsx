
import React, { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { Movie, SearchProps } from '../types';
import MovieCard from '../components/MovieCard';
import { searchVideos } from '../utils/api';
import { addToHistory, getHiddenSourceApis } from '../utils/storage';
import { Icon } from '../components/Icon';
import { useGlobalDpad, useFocusPersistence } from '../utils/focusNavigation';

const Search: React.FC<SearchProps> = ({ 
    setView, 
    query, 
    onSelectMovie, 
    currentSource, 
    sources, 
    onSourceChange,
    sourceGroups,
    savedState,
    onStateUpdate
}) => {
  const abortControllerRef = useRef<AbortController | null>(null);
  const searchRunIdRef = useRef(0);

  // 本地筛选排序状态
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc'); // default: year descending
  const [showYearMenu, setShowYearMenu] = useState(false);
  // 聚合搜索进度（已完成的源 / 总源数），用于边搜索边提示
  const [searchProgress, setSearchProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  // 电视/键盘方向键导航 + 焦点防丢失（页面级二维导航，可自由到页头/页脚）
  useGlobalDpad(true);
  useFocusPersistence('[data-focus-default="search"]');

  // 搜索分组勾选状态：all=全部可见源，groups=勾选的可见分组，custom=手动单选源
  const [groupMode, setGroupMode] = useState<'all' | 'groups' | 'custom'>('all');
  const [checkedGroupIds, setCheckedGroupIds] = useState<string[]>([]);

  const hiddenApis = useMemo(() => getHiddenSourceApis(sourceGroups), [sourceGroups]);
  const visibleGroups = useMemo(() => sourceGroups.filter(g => g.visible), [sourceGroups]);
  const hiddenGroupCount = useMemo(() => sourceGroups.length - visibleGroups.length, [sourceGroups, visibleGroups]);
  // 可见源：过滤掉隐藏分组里的源，保证「全部」及分组搜索只在可见分组源中展开
  const availableSearchSources = useMemo(
    () => sources.filter(s => !hiddenApis.has(s.api)),
    [sources, hiddenApis]
  );
  const allVisibleApis = useMemo(
    () => new Set(availableSearchSources.map(s => s.api)),
    [availableSearchSources]
  );
  const groupApiSets = useMemo(() => new Map(
    visibleGroups.map(g => [g.id, new Set(g.apis.filter(api => allVisibleApis.has(api)))])
  ), [visibleGroups, allVisibleApis]);

  // 恢复滚动位置
  useLayoutEffect(() => {
    if (!savedState.loading && savedState.scrollY > 0) {
        window.scrollTo(0, savedState.scrollY);
    } else if (savedState.loading) {
        window.scrollTo(0, 0);
    }
  }, [savedState.loading]);

  // 计算是否全选
  const isAllSelected = useMemo(() => {
      return availableSearchSources.length > 0 && availableSearchSources.every(s => savedState.selectedSourceApis.has(s.api));
  }, [availableSearchSources, savedState.selectedSourceApis]);

  // 搜索主逻辑（增量聚合：每个源返回后立即合并并显示）
  useEffect(() => {
    if (!query) return;
    if (query === savedState.query && savedState.hasSearched && !savedState.loading) return;

    const doSearch = async () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      abortControllerRef.current = new AbortController();
      const signal = abortControllerRef.current.signal;
      const runId = ++searchRunIdRef.current;

      const targetApis = savedState.isAggregate 
        ? Array.from(savedState.selectedSourceApis)
        : [currentSource.api];

      const targetSources = sources.filter(s => !hiddenApis.has(s.api) && targetApis.includes(s.api));

      setSearchProgress({ done: 0, total: targetSources.length });
      onStateUpdate({ loading: true, query: query, results: [], hasSearched: false });

      if (targetSources.length === 0) {
          onStateUpdate({ loading: false, results: [], hasSearched: true });
          return;
      }

      // 核心聚合逻辑：按照 Title 聚合，并收集所有源；随每个源返回实时合并
      const resultGroup = new Map<string, Movie>();
      let doneCount = 0;

      const mergeIntoGroup = (items: Movie[]) => {
        items.forEach(item => {
            const titleKey = (item.title || '').trim().toLowerCase();
            if (!titleKey) return;
            if (resultGroup.has(titleKey)) {
                const existing = resultGroup.get(titleKey)!;
                if (!existing.availableSources) {
                    existing.availableSources = [{ api: existing.sourceApi!, name: existing.sourceName!, vodId: existing.id }];
                }
                if (item.sourceApi && item.sourceName) {
                    if (!existing.availableSources.some(s => s.api === item.sourceApi)) {
                        existing.availableSources.push({ api: item.sourceApi, name: item.sourceName, vodId: item.id });
                    }
                }
                if (!existing.year && item.year) existing.year = item.year;
                if ((!existing.image || existing.image.length < 10) && item.image) existing.image = item.image;
            } else {
                item.availableSources = [{ api: item.sourceApi!, name: item.sourceName!, vodId: item.id }];
                resultGroup.set(titleKey, item);
            }
        });
      };

      const isStale = () => signal.aborted || runId !== searchRunIdRef.current;

      const searchOne = async (source: any) => {
          try {
              const data = await searchVideos(source.api, query, signal);
              if (isStale()) return;
              const cleaned = (data || []).filter(m => m && m.title).map(m => ({
                  ...m,
                  sourceApi: source.api,
                  sourceName: source.name
              }));
              if (cleaned.length > 0) mergeIntoGroup(cleaned);
          } catch (e: any) {
              if (isStale() || e?.name === 'AbortError') return;
          }
          if (isStale()) return;
          doneCount++;
          const snapshot = Array.from(resultGroup.values());
          setSearchProgress({ done: doneCount, total: targetSources.length });
          // 边搜索边显示：先到先展示，尚未完成的源继续在后台补充
          onStateUpdate({
              results: snapshot,
              loading: true,
              hasSearched: doneCount >= targetSources.length
          });
      };

      try {
        const tasks = targetSources.map(searchOne);
        await Promise.allSettled(tasks);
        if (isStale()) return;

        setSearchProgress({ done: targetSources.length, total: targetSources.length });
        onStateUpdate({ 
            results: Array.from(resultGroup.values()), 
            loading: false, 
            hasSearched: true 
        });
      } catch (error: any) {
        if (error?.name !== 'AbortError') {
          console.error("Search error:", error);
          onStateUpdate({ loading: false, hasSearched: true });
        }
      }
    };

    const timer = setTimeout(doSearch, 300);
    return () => {
        clearTimeout(timer);
        if (abortControllerRef.current) abortControllerRef.current.abort();
        searchRunIdRef.current++;
    };
  }, [query, currentSource.api, savedState.isAggregate, savedState.selectedSourceApis]);

  // 新的搜索关键词发起时，分组勾选回到「全部」
  useEffect(() => {
    setGroupMode('all');
    setCheckedGroupIds([]);
  }, [query]);

  // 分组变化（新建/删除/隐藏/重新归组）后，同步刷新已勾选分组的搜索范围
  useEffect(() => {
    if (groupMode !== 'groups' || checkedGroupIds.length === 0) return;
    const nextApis = new Set<string>();
    checkedGroupIds.forEach(id => groupApiSets.get(id)?.forEach(api => nextApis.add(api)));
    onStateUpdate({ isAggregate: true, selectedSourceApis: nextApis, hasSearched: false, results: [], loading: false });
  }, [sourceGroups]);

  const getApisOfCheckedGroups = (ids: string[]) => {
    const nextApis = new Set<string>();
    ids.forEach(id => groupApiSets.get(id)?.forEach(api => nextApis.add(api)));
    return nextApis;
  };

  // 勾选「全部」：在全部可见分组源中展开搜索
  const handleSelectAllGroups = () => {
    setGroupMode('all');
    setCheckedGroupIds([]);
    onStateUpdate({ isAggregate: true, selectedSourceApis: new Set(allVisibleApis), hasSearched: false, results: [], loading: false });
  };

  // 勾选/取消某个可见分组，支持多选并集搜索
  const handleToggleGroup = (groupId: string) => {
    const nextChecked = groupMode === 'groups'
      ? (checkedGroupIds.includes(groupId)
          ? checkedGroupIds.filter(id => id !== groupId)
          : [...checkedGroupIds, groupId])
      : [groupId];
    if (nextChecked.length === 0) { handleSelectAllGroups(); return; }
    setGroupMode('groups');
    setCheckedGroupIds(nextChecked);
    onStateUpdate({ isAggregate: true, selectedSourceApis: getApisOfCheckedGroups(nextChecked), hasSearched: false, results: [], loading: false });
  };

  // 计算可用的年份列表
  const availableYears = useMemo(() => {
      const years = new Set<string>();
      savedState.results.forEach(m => {
          if (m.year && m.year.length === 4) years.add(m.year);
      });
      return Array.from(years).sort((a, b) => parseInt(b) - parseInt(a));
  }, [savedState.results]);

  // 执行筛选和排序
  const displayMovies = useMemo(() => {
      let filtered = savedState.results;
      
      if (yearFilter !== 'all') {
          if (yearFilter === 'unknown') {
              filtered = filtered.filter(m => !m.year || m.year.length !== 4);
          } else {
              filtered = filtered.filter(m => m.year === yearFilter);
          }
      }

      return [...filtered].sort((a, b) => {
          const yearA = parseInt(a.year) || 0;
          const yearB = parseInt(b.year) || 0;
          if (sortOrder === 'desc') return yearB - yearA;
          else return yearA - yearB;
      });
  }, [savedState.results, yearFilter, sortOrder]);

  const handleMovieClick = (movie: Movie) => {
    if (movie.sourceApi && movie.sourceApi !== currentSource.api) {
        const targetSource = sources.find(s => s.api === movie.sourceApi);
        if (targetSource) onSourceChange(targetSource);
    }
    addToHistory(movie);
    onSelectMovie(movie);
    setView('PLAYER');
  };

  // 切换单个源
  const toggleSourceSelection = (api: string) => {
    // 检查当前是否为全选状态
    const totalSources = sources.length;
    const currentSelectedCount = savedState.selectedSourceApis.size;
    const isCurrentlyAllSelected = totalSources > 0 && currentSelectedCount === totalSources;

    let newSet: Set<string>;

    if (isCurrentlyAllSelected) {
        // 如果当前是全选状态，点击某个源 -> 变成只选中这一个源 (取消其他的)
        newSet = new Set([api]);
    } else {
        // 正常切换逻辑
        newSet = new Set(savedState.selectedSourceApis);
        if (newSet.has(api)) {
            newSet.delete(api);
        } else {
            newSet.add(api);
        }
    }
    
    // 手动改选单个源后，分组勾选转为自定义状态
    setGroupMode('custom');
    setCheckedGroupIds([]);
    onStateUpdate({ selectedSourceApis: newSet, hasSearched: false, isAggregate: true });
  };

  // 切换全选状态
  const toggleAllSources = () => {
    setGroupMode('custom');
    setCheckedGroupIds([]);
    if (isAllSelected) {
        // 已全选 -> 清空选择
        onStateUpdate({ selectedSourceApis: new Set(), hasSearched: false, isAggregate: true });
    } else {
        // 未全选 -> 全选
        onStateUpdate({ 
            selectedSourceApis: new Set(allVisibleApis), 
            hasSearched: false,
            isAggregate: true 
        });
    }
  };

  const toggleAggregateMode = () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      onStateUpdate({ isAggregate: !savedState.isAggregate, hasSearched: false });
  };

  return (
    <main className="flex-grow w-full max-w-7xl mx-auto px-2 sm:px-6 lg:px-8 py-6 space-y-8 animate-fadeIn">
      <section className="space-y-4">
        {/* 顶部标题与聚合开关 */}
        <div className="flex flex-col md:flex-row md:items-end justify-between space-y-4 md:space-y-0">
            <div>
                <h2 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center space-x-2">
                    搜索结果 <span className="text-lg font-normal text-gray-500">{savedState.results.length > 0 ? `${savedState.results.length}条` : ''}</span>
                </h2>
            </div>
             <div className="flex items-center space-x-4">
                <button 
                    data-focus-key="search:aggregate"
                    onClick={toggleAggregateMode}
                    className={`flex items-center space-x-2 px-6 py-2 rounded-full border transition-all text-xs font-bold shadow-sm ${savedState.isAggregate ? 'bg-blue-600 border-blue-600 text-white shadow-blue-500/20' : 'bg-white dark:bg-slate-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'}`}
                >
                    <Icon name={savedState.isAggregate ? "layers" : "layers_clear"} className="text-base" />
                    聚合搜索: {savedState.isAggregate ? '开启' : '关闭'}
                </button>
             </div>
        </div>
        
        {/* 搜索分组勾选：全部 / 影视 / 成人 / 自定义可见分组 */}
        <div className="flex flex-wrap items-center gap-2 py-1">
            <span className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center space-x-1">
                <Icon name="folder_open" className="text-sm text-blue-500" /><span>搜索分组</span>
            </span>
            <button
                data-focus-key="searchgrp:all"
                data-focus-default="search"
                onClick={handleSelectAllGroups}
                className={`flex items-center space-x-1 px-3 py-1.5 rounded-full border text-xs font-bold transition-colors ${groupMode === 'all' ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white dark:bg-slate-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-blue-400'}`}
                title="在全部可见分组源中展开搜索"
            >
                <Icon name={groupMode === 'all' ? 'check_box' : 'check_box_outline_blank'} className="text-sm" />
                <span>全部（{allVisibleApis.size}）</span>
            </button>
            {visibleGroups.map(g => {
                const checked = groupMode === 'groups' && checkedGroupIds.includes(g.id);
                return (
                    <button
                        key={g.id}
                        data-focus-key={`searchgrp:${g.id}`}
                        onClick={() => handleToggleGroup(g.id)}
                        className={`flex items-center space-x-1 px-3 py-1.5 rounded-full border text-xs font-bold transition-colors ${checked ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white dark:bg-slate-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:border-blue-400'}`}
                        title={`只在「${g.name}」分组的可见源中展开搜索（可多选）`}
                    >
                        <Icon name={checked ? 'check_box' : 'check_box_outline_blank'} className="text-sm" />
                        <span>{g.name}（{groupApiSets.get(g.id)?.size || 0}）</span>
                    </button>
                );
            })}
            {hiddenGroupCount > 0 && (
                <span className="text-[11px] text-gray-400 flex items-center space-x-1">
                    <Icon name="visibility_off" className="text-xs" />
                    <span>{hiddenGroupCount} 个隐藏分组的源不参与搜索</span>
                </span>
            )}
        </div>
        
{/* 筛选与排序工具栏 */}
        {savedState.results.length > 0 && (savedState.hasSearched || savedState.loading) && (
             <div className="flex flex-wrap items-center space-x-6 py-2">
                 {/* 来源筛选 (如果开启了聚合) */}
                 <div className="relative group">
                     <button tabIndex={-1} className="flex items-center space-x-1 text-sm text-gray-500 hover:text-white transition-colors py-2">
                         来源 <Icon name="expand_more" className="text-sm" />
                     </button>
                     {/* 来源下拉 */}
                     <div className="absolute top-full left-0 pt-2 w-64 z-50 hidden group-hover:block">
                        <div className="bg-gray-800 border border-gray-700 rounded-xl p-4 shadow-xl">
                            <div className="text-xs text-gray-400 mb-2 flex justify-between items-center">
                                <span>已选中 {savedState.selectedSourceApis.size} 个源</span>
                            </div>
                            <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1">
                                {/* 按分组快速勾选 */}
                                <div
                                    onClick={handleSelectAllGroups}
                                    className={`px-2 py-1.5 rounded cursor-pointer text-xs flex items-center justify-between ${groupMode === 'all' ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'}`}
                                >
                                    <span className="font-bold flex items-center space-x-1"><Icon name="check_box" className={`text-xs ${groupMode === 'all' ? 'opacity-100' : 'opacity-30'}`} /><span>全部（可见分组）</span></span>
                                    {groupMode === 'all' && <Icon name="check" className="text-xs" />}
                                </div>
                                {visibleGroups.map(g => {
                                    const checked = groupMode === 'groups' && checkedGroupIds.includes(g.id);
                                    return (
                                        <div
                                            key={g.id}
                                            onClick={() => handleToggleGroup(g.id)}
                                            className={`px-2 py-1.5 rounded cursor-pointer text-xs flex items-center justify-between ${checked ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'}`}
                                        >
                                            <span className="flex items-center space-x-1"><Icon name={checked ? 'check_box' : 'check_box_outline_blank'} className="text-xs" /><span className="truncate w-40">{g.name}（{groupApiSets.get(g.id)?.size || 0}）</span></span>
                                            {checked && <Icon name="check" className="text-xs" />}
                                        </div>
                                    );
                                })}
                                
                                <div className="h-px bg-gray-700 my-1 mx-1"></div>

                                {/* 全部单个源快捷选项 */}
                                <div 
                                    onClick={toggleAllSources}
                                    className={`px-2 py-1.5 rounded cursor-pointer text-xs flex items-center justify-between ${isAllSelected ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'}`}
                                >
                                    <span className="font-bold">全部单个源</span>
                                    {isAllSelected && <Icon name="check" className="text-xs" />}
                                </div>

                                {availableSearchSources.map(s => (
                                    <div key={s.api} onClick={() => toggleSourceSelection(s.api)} className={`px-2 py-1.5 rounded cursor-pointer text-xs flex items-center justify-between ${savedState.selectedSourceApis.has(s.api) ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700'}`}>
                                        <span className="truncate w-40">{s.name}</span>
                                        {savedState.selectedSourceApis.has(s.api) && <Icon name="check" className="text-xs" />}
                                    </div>
                                ))}
                            </div>
                        </div>
                     </div>
                 </div>

                 {/* 年份筛选 */}
                 <div className="relative z-50" onMouseEnter={() => setShowYearMenu(true)} onMouseLeave={() => setShowYearMenu(false)}>
                     <button tabIndex={-1} className={`flex items-center space-x-1 text-sm transition-colors py-2 ${yearFilter !== 'all' ? 'text-green-500 font-bold' : 'text-gray-500 hover:text-white'}`}>
                         {yearFilter === 'all' ? '年份' : yearFilter === 'unknown' ? '未知年份' : yearFilter} 
                         <Icon name="expand_more" className="text-sm" />
                     </button>
                     
                     {showYearMenu && (
                         <div className="absolute top-full left-0 pt-2 w-[420px] animate-fadeIn origin-top-left">
                             <div className="bg-[#1a1d26] border border-gray-700 rounded-xl p-4 shadow-2xl grid grid-cols-6 gap-2">
                                <button 
                                    tabIndex={-1}
                                    onClick={() => { setYearFilter('all'); setShowYearMenu(false); }}
                                    className={`col-span-1 px-1 py-1.5 rounded text-[11px] text-center border transition-all ${yearFilter === 'all' ? 'bg-green-600 border-green-600 text-white' : 'border-gray-700 text-gray-400 hover:border-gray-500 hover:bg-gray-800'}`}
                                >
                                    全部
                                </button>
                                {availableYears.map(y => (
                                    <button 
                                        key={y}
                                        tabIndex={-1}
                                        onClick={() => { setYearFilter(y); setShowYearMenu(false); }}
                                        className={`col-span-1 px-1 py-1.5 rounded text-[11px] text-center border transition-all ${yearFilter === y ? 'bg-green-600 border-green-600 text-white' : 'border-gray-700 text-gray-400 hover:border-gray-500 hover:bg-gray-800'}`}
                                    >
                                        {y}
                                    </button>
                                ))}
                                <button 
                                    tabIndex={-1}
                                    onClick={() => { setYearFilter('unknown'); setShowYearMenu(false); }}
                                    className={`col-span-1 px-1 py-1.5 rounded text-[11px] text-center border transition-all ${yearFilter === 'unknown' ? 'bg-green-600 border-green-600 text-white' : 'border-gray-700 text-gray-400 hover:border-gray-500 hover:bg-gray-800'}`}
                                >
                                    未知
                                </button>
                             </div>
                         </div>
                     )}
                 </div>

                 {/* 年份排序 */}
                 <button 
                    tabIndex={-1}
                    onClick={() => setSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
                    className="flex items-center space-x-1 text-sm text-green-500 hover:text-green-400 transition-colors ml-2"
                 >
                     年份 <Icon name={sortOrder === 'desc' ? "arrow_downward" : "arrow_upward"} className="text-sm font-bold" />
                 </button>
             </div>
        )}
      </section>

      <section className="min-h-[60vh]">
         {savedState.loading && savedState.results.length === 0 ? (
             <div className="flex flex-col justify-center items-center py-32 space-y-6">
                <div className="relative">
                    <div className="animate-spin rounded-full h-16 w-16 border-4 border-blue-500/20 border-t-blue-500 shadow-inner"></div>
                    <div className="absolute inset-0 flex items-center justify-center">
                        <Icon name="travel_explore" className="text-blue-500 animate-pulse" />
                    </div>
                </div>
                <div className="text-center space-y-2">
                    <p className="text-lg font-bold text-gray-900 dark:text-white">采集引擎工作中...</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 italic">
                        正在从 {savedState.isAggregate ? (searchProgress.total || savedState.selectedSourceApis.size || availableSearchSources.length) : '1'} 个线路采集数据
                        {searchProgress.total > 0 ? `（已完成 ${searchProgress.done}/${searchProgress.total}）` : ''}，结果将实时显示...
                    </p>
                </div>
             </div>
         ) : (
            <>
                {savedState.loading && (
                    <div className="mb-5 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/40 animate-fadeIn">
                        <div className="flex items-center space-x-2 text-xs font-bold text-blue-600 dark:text-blue-400">
                            <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-500/30 border-t-blue-500"></div>
                            <span>正在聚合搜索，结果实时更新中...（已完成 {searchProgress.done}/{searchProgress.total} 个源）</span>
                        </div>
                        <span className="text-[11px] text-blue-500/80 hidden sm:inline">已发现 {savedState.results.length} 条</span>
                    </div>
                )}
                {/* 恢复为 Grid 布局 */}
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 sm:gap-6">
                    {displayMovies.map((movie, index) => (
                        <div key={`${movie.sourceApi}-${movie.id}`}>
                            <MovieCard movie={movie} viewType="SEARCH" onClick={handleMovieClick} />
                        </div>
                    ))}
                </div>
                
                {displayMovies.length === 0 && savedState.hasSearched && !savedState.loading && (
                    <div className="flex flex-col items-center justify-center py-32 text-center">
                        <div className="w-24 h-24 bg-gray-100 dark:bg-slate-800 rounded-full flex items-center justify-center mb-6 border border-gray-200 dark:border-gray-700">
                            <Icon name="search_off" className="text-5xl text-gray-300" />
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 dark:text-white">未找到相关资源</h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-2 max-w-sm mx-auto">尝试更换关键词，或者在上方开启“聚合搜索”并勾选更多线路。</p>
                        {!savedState.isAggregate && (
                            <button onClick={toggleAggregateMode} className="mt-8 px-8 py-3 bg-blue-600 text-white rounded-full font-bold hover:bg-blue-700 transition-all shadow-lg active:scale-95">开启全网检索</button>
                        )}
                    </div>
                )}
            </>
         )}
      </section>

      <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background-color: #cbd5e1;
          border-radius: 20px;
        }
        .dark .custom-scrollbar::-webkit-scrollbar-thumb {
          background-color: #334155;
        }
      `}</style>
    </main>
  );
};

export default Search;
