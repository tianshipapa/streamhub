import React, { useRef, useState } from 'react';
import { ViewState } from '../types';
import { Icon } from './Icon';
import DownloadModal from './DownloadModal';

interface FooterProps {
  currentView: ViewState;
}

const Footer: React.FC<FooterProps> = ({ currentView }) => {
  const linksRef = useRef<(HTMLElement | null)[]>([]);
  const [showDownload, setShowDownload] = useState(false);

  const handleCloseDownload = () => {
    setShowDownload(false);
    // 电视端关闭弹窗后把焦点还给触发按钮，避免遥控器焦点丢失
    setTimeout(() => linksRef.current[2]?.focus(), 60);
  };

  const handleKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (showDownload) return;
    const totalLinks = 3;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const nextIndex = (index + 1) % totalLinks;
      linksRef.current[nextIndex]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prevIndex = (index - 1 + totalLinks) % totalLinks;
      linksRef.current[prevIndex]?.focus();
    }
  };

  return (
    <footer className="bg-white dark:bg-slate-800 border-t border-gray-200 dark:border-gray-700 py-8 mt-auto transition-colors duration-300">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row justify-between items-center gap-4">
        {currentView === 'PLAYER' ? (
           <div className="flex items-center gap-2">
             <Icon name="play_circle" className="text-blue-600" type="outlined" />
             <span className="font-semibold text-gray-900 dark:text-white">StreamHub</span>
           </div>
        ) : (
           <p className="text-sm text-gray-500 dark:text-gray-400">©  {currentView === 'SEARCH' ? 'VideoHub' : 'StreamHub'}. 保留所有权利。</p>
        )}
        
        {currentView === 'PLAYER' ? (
          <div className="text-sm text-gray-500 dark:text-gray-400">
            ©  StreamHub Inc. 版权所有。
          </div>
        ) : (
          <div className="flex space-x-6 text-sm text-gray-500 dark:text-gray-400">
            <a 
                href="#" 
                className="hover:text-blue-600 transition-colors focus:outline-none focus:text-blue-600 focus:ring-2 focus:ring-blue-500/50 rounded px-2 py-1"
                ref={el => linksRef.current[0] = el}
                onKeyDown={(e) => handleKeyDown(e, 0)}
            >欢迎使用</a>
            <a 
                href="#" 
                className="hover:text-blue-600 transition-colors focus:outline-none focus:text-blue-600 focus:ring-2 focus:ring-blue-500/50 rounded px-2 py-1"
                ref={el => linksRef.current[1] = el}
                onKeyDown={(e) => handleKeyDown(e, 1)}
            >保持低调</a>
            <button
                type="button"
                onClick={() => setShowDownload(true)}
                className="flex items-center gap-1 hover:text-blue-600 transition-colors focus:outline-none focus:text-blue-600 focus:ring-2 focus:ring-blue-500/50 rounded px-2 py-1 font-medium"
                ref={el => linksRef.current[2] = el}
                onKeyDown={(e) => handleKeyDown(e, 2)}
            >
                <Icon name="download" className="text-base" />
                <span>下载客户端</span>
            </button>
          </div>
        )}

        {currentView === 'PLAYER' && (
          <div className="flex gap-4">
            <a href="#" className="text-gray-500 dark:text-gray-400 hover:text-blue-600 transition-colors"><Icon name="facebook" type="outlined" /></a>
            <a href="#" className="text-gray-500 dark:text-gray-400 hover:text-blue-600 transition-colors"><Icon name="smart_display" type="outlined" /></a>
            <a href="#" className="text-gray-500 dark:text-gray-400 hover:text-blue-600 transition-colors"><Icon name="photo_camera" type="outlined" /></a>
          </div>
        )}
      </div>
      <DownloadModal open={showDownload} onClose={handleCloseDownload} />
    </footer>
  );
};

export default Footer;
