import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Icon } from './Icon';
import { fetchViaProxy } from '../utils/api';

interface SearchDialogProps {
  open: boolean;
  onClose: () => void;
  onSearch: (query: string) => void;
}

const HISTORY_KEY = 'streamhub_search_history';

// 360视频（video.so.com）搜索框使用的联想词接口
const buildSuggestUrl = (keyword: string) =>
  `https://sug.so.360.cn/suggest?encodein=utf-8&encodeout=utf-8&format=json&src=video&word=${encodeURIComponent(keyword)}`;

const SearchDialog: React.FC<SearchDialogProps> = ({ open, onClose, onSearch }) => {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 每次打开时重新读取历史并自动聚焦输入框
  useEffect(() => {
    if (!open) return;
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      setSearchHistory(Array.isArray(parsed) ? parsed : []);
    } catch (e) {
      setSearchHistory([]);
    }
    setSuggestions([]);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, [open]);

  // 打开时锁定背景滚动 + ESC 关闭
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  // 输入时防抖请求 360视频联想词
  useEffect(() => {
    if (!open) return;
    const keyword = query.trim();
    if (!keyword) {
      setSuggestions([]);
      setLoadingSuggestions(false);
      return;
    }
    let cancelled = false;
    setLoadingSuggestions(true);
    const timer = setTimeout(async () => {
      try {
        const text = await fetchViaProxy(buildSuggestUrl(keyword));
        if (cancelled) return;
        const json = JSON.parse(text);
        const words: string[] = Array.isArray(json?.result)
          ? json.result
              .map((item: any) => (typeof item === 'string' ? item : item?.word))
              .filter((w: any) => typeof w === 'string' && w.trim())
          : [];
        const unique: string[] = [];
        words.forEach((w) => {
          const val = w.trim();
          if (val && !unique.includes(val)) unique.push(val);
        });
        setSuggestions(unique.slice(0, 10));
      } catch (e) {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setLoadingSuggestions(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, open]);

  const saveHistory = useCallback((value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setSearchHistory((prev) => {
      const next = [trimmed, ...prev.filter((h) => h !== trimmed)].slice(0, 10);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch (e) {}
      return next;
    });
  }, []);

  const submitSearch = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) return;
      saveHistory(trimmed);
      onSearch(trimmed);
      onClose();
    },
    [onSearch, onClose, saveHistory],
  );

  const clearHistory = () => {
    setSearchHistory([]);
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch (e) {}
    inputRef.current?.focus();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitSearch(query);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      const first = listRef.current?.querySelector('button.search-suggestion') as HTMLElement | null;
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const buttons = Array.from(
      listRef.current?.querySelectorAll('button.search-suggestion') || [],
    ) as HTMLElement[];
    const idx = buttons.indexOf(document.activeElement as HTMLElement);
    if (idx === -1) return;
    e.preventDefault();
    if (e.key === 'ArrowDown') {
      if (idx < buttons.length - 1) buttons[idx + 1].focus();
    } else if (e.key === 'ArrowUp') {
      if (idx > 0) buttons[idx - 1].focus();
      else inputRef.current?.focus();
    }
  };

  if (!open) return null;

  const trimmedQuery = query.trim();
  const showHistory = !trimmedQuery && searchHistory.length > 0;

  return (
    <div
      data-dpad-blocking="true"
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/40 backdrop-blur-sm px-3 pt-20 sm:pt-28 animate-fadeIn"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={listRef}
        className="w-full max-w-2xl bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-gray-200 dark:border-slate-700 overflow-hidden"
        onKeyDown={handleListKeyDown}
      >
        <form onSubmit={handleSubmit} className="relative group">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Icon name="search" className="text-gray-400 group-focus-within:text-blue-500 transition-colors text-xl" />
          </div>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索电影、剧集、动漫..."
            className="block w-full pl-11 pr-20 py-4 bg-transparent text-gray-900 dark:text-white placeholder-gray-400 text-sm sm:text-base focus:outline-none"
          />
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center gap-1">
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="p-1.5 rounded-full text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors"
                title="清空"
              >
                <Icon name="close" className="text-base" />
              </button>
            )}
            <button
              type="submit"
              disabled={!trimmedQuery}
              className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-blue-700 transition-colors"
            >
              搜索
            </button>
          </div>
        </form>

        <div className="border-t border-gray-100 dark:border-slate-700 max-h-[60vh] overflow-y-auto">
          {/* 输入中：360视频搜索建议词 */}
          {trimmedQuery && (
            <div className="py-2">
              {loadingSuggestions && suggestions.length === 0 && (
                <div className="px-4 py-3 text-xs text-gray-400 flex items-center gap-2">
                  <span className="w-3.5 h-3.5 rounded-full border-2 border-blue-500/30 border-t-blue-500 animate-spin inline-block" />
                  正在获取搜索建议...
                </div>
              )}
              {suggestions.map((item, idx) => (
                <button
                  key={`sug-${idx}-${item}`}
                  type="button"
                  onClick={() => submitSearch(item)}
                  className="search-suggestion w-full flex items-center gap-3 px-4 py-2.5 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-slate-700 focus:bg-blue-50 dark:focus:bg-slate-700 focus:outline-none transition-colors"
                >
                  <Icon name="search" className="text-gray-400 text-base flex-shrink-0" />
                  <span className="truncate">{item}</span>
                </button>
              ))}
              {!loadingSuggestions && suggestions.length === 0 && (
                <div className="px-4 py-4 text-xs text-gray-400">暂无搜索建议，按回车直接搜索“{trimmedQuery}”</div>
              )}
            </div>
          )}

          {/* 空输入：搜索历史 */}
          {showHistory && (
            <div className="p-4">
              <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400 mb-3">
                <span className="font-bold flex items-center gap-1">
                  <Icon name="history" className="text-sm" />
                  搜索历史
                </span>
                <button
                  type="button"
                  onClick={clearHistory}
                  className="hover:text-red-500 p-1 rounded hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors"
                  title="清空搜索历史"
                >
                  <Icon name="delete" className="text-sm" />
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {searchHistory.map((item, idx) => (
                  <button
                    key={`hist-${idx}`}
                    type="button"
                    onClick={() => submitSearch(item)}
                    className="search-suggestion px-3 py-1.5 bg-gray-100 dark:bg-slate-700 hover:bg-blue-100 dark:hover:bg-blue-900 hover:text-blue-600 dark:hover:text-blue-400 text-gray-700 dark:text-gray-200 text-xs rounded-lg transition-colors truncate max-w-[180px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!trimmedQuery && !showHistory && (
            <div className="px-4 py-5 text-xs text-gray-400 flex items-center gap-2">
              <Icon name="search" className="text-base" />
              输入片名，搜索建议来自 360 视频
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SearchDialog;
