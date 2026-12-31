import React from 'react';
import { ViewState } from '../types';
import { Icon } from './Icon';

interface HeaderProps {
  currentView: ViewState;
  setView: (view: ViewState) => void;
  onBack: () => void;
  onSearch: (query: string, autoAggregate?: boolean) => void;
  onOpenSearch: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
}

const Header: React.FC<HeaderProps> = ({ currentView, setView, onBack, onOpenSearch, isDark, onToggleTheme }) => {
  const themeLabel = isDark ? '切换到亮色模式' : '切换到暗黑模式';
  return (
    <header className="sticky top-0 z-50 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-gray-200 dark:border-gray-700 shadow-sm transition-colors duration-300">
      <div className="max-w-7xl mx-auto px-2 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-2 sm:gap-4">
          
          {/* Logo Section */}
          <div className="flex items-center gap-1 sm:gap-2 min-w-0">
            <div 
              className="flex-shrink-0 flex items-center cursor-pointer group outline-none focus:ring-2 focus:ring-blue-500 rounded-lg"
              onClick={() => setView('HOME')}
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && setView('HOME')}
            >
              <div className={`mr-1 sm:mr-2 rounded-lg flex items-center justify-center transition-all duration-300 ${currentView === 'SEARCH' ? 'w-8 h-8 sm:w-10 sm:h-10 bg-blue-600 text-white shadow-lg shadow-blue-500/30' : 'text-blue-600'}`}>
                <Icon 
                  name="play_circle_filled" 
                  className={currentView === 'SEARCH' ? 'text-xl sm:text-2xl' : 'text-2xl sm:text-3xl'}
                  type="round"
                />
              </div>
              <h1 className="text-sm sm:text-xl font-bold tracking-tight text-gray-900 dark:text-white group-hover:text-blue-600 transition-colors whitespace-nowrap">
                StreamHub
                <span className="hidden sm:inline">{currentView === 'HOME' && ' 视界'}</span>
              </h1>
            </div>
            {/* 主题切换：亮色 / 暗黑模式 */}
            <button
              type="button"
              onClick={onToggleTheme}
              title={themeLabel}
              aria-label={themeLabel}
              aria-pressed={isDark}
              className="flex-shrink-0 flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors text-gray-600 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500/50 cursor-pointer"
            >
              <Icon name={isDark ? 'light_mode' : 'dark_mode'} className="text-lg sm:text-xl" />
            </button>
          </div>

          {/* Actions Section */}
          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0 ml-auto">
            {/* 非首页（首页搜索按钮在设置按钮旁边）提供搜索入口；播放页不显示 */}
            {currentView !== 'HOME' && currentView !== 'PLAYER' && (
              <button
                type="button"
                className="flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors text-gray-600 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500/50 cursor-pointer"
                onClick={onOpenSearch}
                title="搜索"
              >
                <Icon name="search" className="text-lg sm:text-xl" />
              </button>
            )}
            {currentView !== 'HOME' && (
              <button 
                type="button"
                className="flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors text-gray-600 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500/50 cursor-pointer"
                onClick={onBack}
                title="返回上一页"
              >
                <Icon name="arrow_back" className="text-lg sm:text-xl" />
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};

export default Header;
