import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import {
  DownloadKind,
  ReleaseInfo,
  SpeedTestResult,
  buildAccelDownloadUrl,
  fetchLatestRelease,
  formatBytes,
  pickFastestPrefix,
  pickProbeUrl,
  pickReleaseAsset,
  testAccelPrefixes,
  RELEASE_PAGE_URL
} from '../utils/download';

interface DownloadModalProps {
  open: boolean;
  onClose: () => void;
}

const OPTIONS: { kind: DownloadKind; title: string; desc: string; icon: string }[] = [
  { kind: 'apk', title: 'APK 下载', desc: 'Android 4.x 安装包', icon: 'android' },
  { kind: 'windows', title: 'Windows 版下载', desc: 'Windows 桌面安装程序', icon: 'computer' },
  { kind: 'web', title: '本地 Web 版下载', desc: '本地离线网页压缩包', icon: 'language' }
];

const DownloadModal: React.FC<DownloadModalProps> = ({ open, onClose }) => {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [loadingRelease, setLoadingRelease] = useState(false);
  const [selected, setSelected] = useState<DownloadKind | null>(null);
  const [results, setResults] = useState<SpeedTestResult[]>([]);
  const [testing, setTesting] = useState(false);
  const [best, setBest] = useState<SpeedTestResult | null>(null);
  const [notice, setNotice] = useState('');
  const testAbortRef = useRef<AbortController | null>(null);

  const cancelDownload = () => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    setTesting(false);
    onClose();
  };

  useEffect(() => {
    if (!open) {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      return;
    }
    let mounted = true;
    setRelease(null);
    setSelected(null);
    setResults([]);
    setBest(null);
    setNotice('');
    setLoadingRelease(true);
    fetchLatestRelease(true).then(info => {
      if (mounted) setRelease(info);
    }).finally(() => {
      if (mounted) setLoadingRelease(false);
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelDownload();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      mounted = false;
      window.removeEventListener('keydown', onKeyDown);
      testAbortRef.current?.abort();
    };
  }, [open]);

  if (!open) return null;

  const selectedAsset = release && selected ? pickReleaseAsset(release, selected) : null;
  const finalUrl = selectedAsset && best
    ? buildAccelDownloadUrl(best.prefix, selectedAsset.browser_download_url)
    : selectedAsset?.browser_download_url || '';

  const startSpeedTest = async (kind: DownloadKind) => {
    if (!release || testing) return;
    const asset = pickReleaseAsset(release, kind);
    if (!asset) return;
    testAbortRef.current?.abort();
    const controller = new AbortController();
    testAbortRef.current = controller;
    setSelected(kind);
    setResults([]);
    setBest(null);
    setNotice('');
    setTesting(true);
    const probeUrl = pickProbeUrl(release, asset);
    const finished = await testAccelPrefixes(probeUrl, setResults, controller.signal);
    if (controller.signal.aborted) return;
    setTesting(false);
    setBest(pickFastestPrefix(finished));
    testAbortRef.current = null;
  };

  const handleBrowserDownload = () => {
    if (!selectedAsset || !finalUrl) return;
    const a = document.createElement('a');
    a.href = finalUrl;
    a.download = selectedAsset.name;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setNotice('已发起浏览器下载。若未自动保存，可在新打开的标签页中手动保存。');
  };

  const handleCopyUrl = async () => {
    if (!finalUrl) return;
    try {
      await navigator.clipboard.writeText(finalUrl);
      setNotice('下载地址已复制');
    } catch (e) {
      setNotice('复制失败，请手动选择地址复制');
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center px-4" role="dialog" aria-modal="true" aria-label="下载 StreamHub">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={cancelDownload} />
      <div className="relative w-full max-w-xl bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-2xl border border-gray-200 dark:border-gray-700 max-h-[90vh] overflow-y-auto animate-fadeIn">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center space-x-2">
            <Icon name="download" className="text-blue-500 text-2xl" />
            <div>
              <h3 className="font-bold text-lg dark:text-white leading-tight">下载 StreamHub</h3>
              <p className="text-[11px] text-gray-400">
                {loadingRelease ? '正在获取最新 Release...' : release ? `最新版本 ${release.tag}${release.fallback ? '（离线清单）' : ''}` : '获取版本失败'}
              </p>
            </div>
          </div>
          <button onClick={cancelDownload} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-1" aria-label="关闭">
            <Icon name="close" />
          </button>
        </div>

        {/* 版本选择 */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-5">
          {OPTIONS.map(opt => {
            const asset = release ? pickReleaseAsset(release, opt.kind) : null;
            const active = selected === opt.kind;
            return (
              <button
                key={opt.kind}
                disabled={!asset || testing || loadingRelease}
                onClick={() => startSpeedTest(opt.kind)}
                className={`flex flex-col items-start p-3 rounded-xl border text-left transition-all outline-none focus:ring-2 focus:ring-blue-500 ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-500 text-blue-700 dark:text-blue-300'
                    : 'bg-gray-50 dark:bg-slate-900 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-blue-400 disabled:opacity-50 disabled:cursor-not-allowed'
                }`}
              >
                <div className="flex items-center space-x-1.5 font-bold text-xs">
                  <Icon name={opt.icon} className="text-base" />
                  <span>{opt.title}</span>
                </div>
                <span className="text-[10px] text-gray-400 mt-1">{opt.desc}</span>
                {asset && (
                  <span className="text-[10px] text-gray-400 mt-1.5 truncate w-full" title={asset.name}>
                    {asset.name} · {formatBytes(asset.size)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 加速前缀测速进度 */}
        {selected && (
          <div className="mb-4 bg-gray-50 dark:bg-slate-900/70 rounded-xl p-3 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-gray-600 dark:text-gray-300 flex items-center space-x-1.5">
                {testing ? <Icon name="sync" className="animate-spin text-sm text-blue-500" /> : <Icon name="speed" className="text-sm text-blue-500" />}
                <span>{testing ? '轮流测试 5 个 GitHub 加速前缀...' : '加速前缀测速结果'}</span>
              </span>
              {best && (
                <span className="text-[10px] font-bold text-green-600 dark:text-green-400">
                  最快：{best.label} ({best.latencyMs}ms)
                </span>
              )}
              {!testing && !best && (
                <span className="text-[10px] font-bold text-amber-600">均不可用，将回退 GitHub 原地址</span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {results.map((r, idx) => (
                <div key={r.prefix} className="flex items-center justify-between text-[10px] px-2 py-1 rounded bg-white dark:bg-slate-800 border border-gray-100 dark:border-gray-700">
                  <span className="flex items-center space-x-1.5 truncate">
                    <Icon name={r.latencyMs === null ? 'error_outline' : 'check_circle'} className={`text-xs ${r.latencyMs === null ? 'text-red-400' : 'text-green-500'}`} />
                    <span className="truncate text-gray-600 dark:text-gray-300">{r.label}</span>
                  </span>
                  <span className={`font-bold flex-shrink-0 ${r.latencyMs === null ? 'text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>
                    {r.latencyMs === null ? '超时' : `${r.latencyMs}ms${r.verified ? ' ✓' : ''}`}
                  </span>
                </div>
              ))}
              {testing && results.length < 5 && (
                <div className="text-[10px] text-gray-400 px-2 py-1">正在检测第 {results.length + 1}/5 个...</div>
              )}
            </div>
          </div>
        )}

        {/* 最终下载地址 */}
        {selectedAsset && finalUrl && !testing && (
          <div className="mb-4">
            <label className="block text-[11px] font-bold text-gray-400 mb-1">
              {best ? '已选择最快加速下载地址' : 'GitHub 原始下载地址'}
            </label>
            <div className="flex space-x-2">
              <input
                type="text"
                readOnly
                value={finalUrl}
                className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-[10px] text-gray-500 dark:text-gray-400 outline-none"
              />
              <button onClick={handleCopyUrl} className="px-3 py-2 bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-200 rounded-lg text-xs font-bold hover:bg-gray-200 flex-shrink-0">复制</button>
            </div>
          </div>
        )}

        {notice && <p className="text-[11px] text-blue-600 dark:text-blue-400 mb-3 font-medium">{notice}</p>}

        {!release && !loadingRelease && (
          <p className="text-[11px] text-red-500 mb-3">
            无法获取 Release 信息，请稍后重试或直接访问 <a href={RELEASE_PAGE_URL} target="_blank" rel="noopener noreferrer" className="underline">GitHub Releases</a>。
          </p>
        )}

        {/* 操作按钮 */}
        <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-100 dark:border-gray-700">
          <button
            onClick={cancelDownload}
            className="px-5 py-2.5 rounded-lg text-xs font-bold bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-slate-600 transition-colors"
          >
            取消下载
          </button>
          <button
            onClick={handleBrowserDownload}
            disabled={!selectedAsset || testing}
            className="flex items-center space-x-1.5 px-5 py-2.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Icon name="download" className="text-sm" />
            <span>用浏览器下载</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default DownloadModal;
