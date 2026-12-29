import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import {
  DownloadKind,
  ReleaseInfo,
  SpeedTestResult,
  buildAccelDownloadUrl,
  fetchLatestRelease,
  formatBytes,
  formatSpeed,
  pickFastestPrefix,
  pickProbeUrl,
  pickReleaseAsset,
  testAccelPrefixes,
  triggerDirectDownload,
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

/** 电视端遥控器焦点样式：高对比度粗焦点环 + 轻微放大，远距离清晰可辨 */
const TV_FOCUS = 'focus:outline-none focus:ring-4 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-slate-800 focus:z-10 focus:scale-[1.02]';

type NavDirection = 'up' | 'down' | 'left' | 'right';

const DownloadModal: React.FC<DownloadModalProps> = ({ open, onClose }) => {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [loadingRelease, setLoadingRelease] = useState(false);
  const [selected, setSelected] = useState<DownloadKind | null>(null);
  const [results, setResults] = useState<SpeedTestResult[]>([]);
  const [testing, setTesting] = useState(false);
  const [best, setBest] = useState<SpeedTestResult | null>(null);
  const [notice, setNotice] = useState('');
  const [directDownloading, setDirectDownloading] = useState(false);
  const [directPercent, setDirectPercent] = useState(0);
  const [directLoaded, setDirectLoaded] = useState(0);
  const [directTotal, setDirectTotal] = useState(0);
  const [directSpeed, setDirectSpeed] = useState(0);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const downloadBtnRef = useRef<HTMLButtonElement | null>(null);
  const testAbortRef = useRef<AbortController | null>(null);
  const directAbortRef = useRef<AbortController | null>(null);

  const cancelDownload = useCallback(() => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    directAbortRef.current?.abort();
    directAbortRef.current = null;
    setTesting(false);
    setDirectDownloading(false);
    onClose();
  }, [onClose]);

  /** 收集弹窗内可用焦点（跳过禁用项与只读地址框） */
  const getFocusables = useCallback((): HTMLElement[] => {
    const root = modalRef.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLElement>('button, a[href]'))
      .filter(el => !el.hasAttribute('disabled') && el.tabIndex !== -1 && el.offsetParent !== null);
  }, []);

  /** 二维空间焦点导航：按方向选最佳候选，自动滚动到可视区 */
  const moveFocus = useCallback((dir: NavDirection) => {
    const items = getFocusables();
    if (items.length === 0) return;
    const current = document.activeElement as HTMLElement | null;
    if (!current || items.indexOf(current) === -1) {
      items[0].focus();
      items[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    const r = current.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let bestEl: HTMLElement | null = null;
    let bestScore = Infinity;

    for (const el of items) {
      if (el === current) continue;
      const b = el.getBoundingClientRect();
      const dx = (b.left + b.width / 2) - cx;
      const dy = (b.top + b.height / 2) - cy;
      const main = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
      const cross = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
      if (main <= 4) continue;
      const score = main + cross * 2.5;
      if (score < bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    if (bestEl) {
      bestEl.focus();
      bestEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [getFocusables]);

  useEffect(() => {
    if (!open) {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      directAbortRef.current?.abort();
      directAbortRef.current = null;
      return;
    }
    let mounted = true;
    setRelease(null);
    setSelected(null);
    setResults([]);
    setBest(null);
    setNotice('');
    setDirectDownloading(false);
    setDirectPercent(0);
    setDirectLoaded(0);
    setDirectTotal(0);
    setDirectSpeed(0);
    setLoadingRelease(true);
    fetchLatestRelease(true).then(info => {
      if (mounted) setRelease(info);
    }).finally(() => {
      if (mounted) setLoadingRelease(false);
    });

    // 捕获阶段接管遥控器按键，避免穿透到播放器/页脚的全局导航
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      const code = e.keyCode;
      if (key === 'Escape' || key === 'Backspace' || key === 'GoBack' || code === 461 || code === 10009) {
        e.preventDefault();
        e.stopPropagation();
        cancelDownload();
        return;
      }
      if (key === 'ArrowUp' || code === 19) {
        e.preventDefault();
        e.stopPropagation();
        moveFocus('up');
        return;
      }
      if (key === 'ArrowDown' || code === 20) {
        e.preventDefault();
        e.stopPropagation();
        moveFocus('down');
        return;
      }
      if (key === 'ArrowLeft' || code === 21) {
        e.preventDefault();
        e.stopPropagation();
        moveFocus('left');
        return;
      }
      if (key === 'ArrowRight' || code === 22) {
        e.preventDefault();
        e.stopPropagation();
        moveFocus('right');
        return;
      }
      if (key === 'Enter' || key === 'NumpadEnter' || key === 'Accept' || key === 'Select') {
        const active = document.activeElement as HTMLElement | null;
        if (active && modalRef.current?.contains(active) && active.tagName !== 'INPUT') {
          e.preventDefault();
          e.stopPropagation();
          active.click();
        }
        return;
      }
      // 其余按键同样阻断背景监听（如播放器快捷键），但保留 Tab 默认行为
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      mounted = false;
      window.removeEventListener('keydown', onKeyDown, true);
      testAbortRef.current?.abort();
      directAbortRef.current?.abort();
    };
  }, [open, cancelDownload, moveFocus]);

  // 打开后自动聚焦首个可选项；Release 就绪后聚焦第一个版本卡片
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      if (release) {
        const first = optionRefs.current.find(Boolean);
        first?.focus();
      } else {
        getFocusables()[0]?.focus();
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [open, release, getFocusables]);

  // 测速完成且选出最快前缀后，焦点自动落到「用浏览器下载」，遥控器按 OK 即可下载
  useEffect(() => {
    if (open && !testing && best) {
      const timer = setTimeout(() => downloadBtnRef.current?.focus(), 80);
      return () => clearTimeout(timer);
    }
  }, [open, testing, best]);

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

  const handleDirectDownload = async () => {
    if (!selectedAsset || !finalUrl || directDownloading) return;
    setDirectDownloading(true);
    setDirectPercent(0);
    setDirectLoaded(0);
    setDirectTotal(selectedAsset.size || 0);
    setDirectSpeed(0);
    setNotice('正在准备直接下载...');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    directAbortRef.current = controller;
    try {
      const result = await triggerDirectDownload(
        finalUrl,
        selectedAsset.name,
        (percent, detail) => {
          setDirectPercent(percent);
          if (detail) {
            setDirectLoaded(detail.received);
            if (detail.total > 0) setDirectTotal(detail.total);
            setDirectSpeed(detail.speed || 0);
          }
        },
        controller?.signal
      );
      if (result.message !== '已取消直接下载') setNotice(result.message);
    } catch (e: any) {
      if (!controller?.signal.aborted) {
        setNotice(`直接下载失败：${e?.message || e}，可改用「用浏览器下载」。`);
      }
    } finally {
      directAbortRef.current = null;
      setDirectDownloading(false);
      setDirectSpeed(0);
    }
  };

  const handleCopyUrl = async () => {
    if (!finalUrl) return;
    try {
      await navigator.clipboard.writeText(finalUrl);
      setNotice('下载地址已复制');
    } catch (e) {
      setNotice('复制失败，可用手机扫码或手动复制地址');
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center px-4 sm:px-8" role="dialog" aria-modal="true" data-dpad-blocking="true" aria-label="下载 StreamHub">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={cancelDownload} />
      <div
        ref={modalRef}
        className="relative w-full max-w-3xl bg-white dark:bg-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl border border-gray-200 dark:border-gray-700 max-h-[92vh] overflow-y-auto animate-fadeIn"
      >
        <div className="flex items-center justify-between gap-4 mb-6">
          <div className="flex items-center space-x-3">
            <Icon name="download" className="text-blue-500 text-3xl" />
            <div>
              <h3 className="font-bold text-xl sm:text-2xl dark:text-white leading-tight">下载 StreamHub</h3>
              <p className="text-xs sm:text-sm text-gray-400 mt-1">
                {loadingRelease ? '正在获取最新 Release...' : release ? `最新版本 ${release.tag}${release.fallback ? '（离线清单）' : ''}` : '获取版本失败'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={cancelDownload}
            className={`p-3 rounded-xl text-gray-400 hover:text-gray-700 hover:bg-gray-100 dark:hover:text-gray-200 dark:hover:bg-slate-700 transition-all ${TV_FOCUS}`}
            aria-label="关闭"
          >
            <Icon name="close" className="text-xl" />
          </button>
        </div>

        {/* 版本选择：大卡片适配电视远距离观看 */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 mb-6">
          {OPTIONS.map((opt, idx) => {
            const asset = release ? pickReleaseAsset(release, opt.kind) : null;
            const active = selected === opt.kind;
            return (
              <button
                key={opt.kind}
                type="button"
                ref={el => { optionRefs.current[idx] = el; }}
                disabled={!asset || testing || loadingRelease}
                onClick={() => startSpeedTest(opt.kind)}
                className={`flex flex-col items-start p-4 sm:p-5 rounded-xl border-2 text-left transition-all ${TV_FOCUS} ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-900/40 border-blue-500 text-blue-700 dark:text-blue-200'
                    : 'bg-gray-50 dark:bg-slate-900 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-100 hover:border-blue-400 disabled:opacity-50 disabled:cursor-not-allowed'
                }`}
              >
                <div className="flex items-center space-x-2 font-bold text-sm sm:text-base">
                  <Icon name={opt.icon} className="text-xl sm:text-2xl" />
                  <span>{opt.title}</span>
                </div>
                <span className="text-xs sm:text-sm text-gray-400 mt-2">{opt.desc}</span>
                {asset && (
                  <span className="text-xs text-gray-400 mt-2 truncate w-full" title={asset.name}>
                    {asset.name} · {formatBytes(asset.size)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 加速前缀测速进度 */}
        {selected && (
          <div className="mb-5 bg-gray-50 dark:bg-slate-900/70 rounded-xl p-4 border border-gray-100 dark:border-gray-700">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="text-sm sm:text-base font-bold text-gray-700 dark:text-gray-200 flex items-center space-x-2">
                {testing ? <Icon name="sync" className="animate-spin text-lg text-blue-500" /> : <Icon name="speed" className="text-lg text-blue-500" />}
                <span>{testing ? '轮流测试 5 个 GitHub 加速前缀...' : '加速前缀测速结果'}</span>
              </span>
              {best && (
                <span className="text-xs sm:text-sm font-bold text-green-600 dark:text-green-400">
                  最快：{best.label} ({best.latencyMs}ms)
                </span>
              )}
              {!testing && !best && (
                <span className="text-xs sm:text-sm font-bold text-amber-600">均不可用，将回退 GitHub 原地址</span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {results.map((r, idx) => (
                <div key={r.prefix} className="flex items-center justify-between text-xs sm:text-sm px-3 py-2 rounded-lg bg-white dark:bg-slate-800 border border-gray-100 dark:border-gray-700">
                  <span className="flex items-center space-x-2 truncate">
                    <Icon name={r.latencyMs === null ? 'error_outline' : 'check_circle'} className={`text-base ${r.latencyMs === null ? 'text-red-400' : 'text-green-500'}`} />
                    <span className="truncate text-gray-600 dark:text-gray-200">{r.label}</span>
                  </span>
                  <span className={`font-bold flex-shrink-0 ${r.latencyMs === null ? 'text-red-400' : 'text-gray-500 dark:text-gray-300'}`}>
                    {r.latencyMs === null ? '超时' : `${r.latencyMs}ms${r.verified ? ' ✓' : ''}`}
                  </span>
                </div>
              ))}
              {testing && results.length < 5 && (
                <div className="text-xs sm:text-sm text-gray-400 px-3 py-2">正在检测第 {results.length + 1}/5 个...</div>
              )}
            </div>
          </div>
        )}

        {/* 最终下载地址 */}
        {selectedAsset && finalUrl && !testing && (
          <div className="mb-5">
            <label className="block text-xs sm:text-sm font-bold text-gray-400 mb-2">
              {best ? '已选择最快加速下载地址' : 'GitHub 原始下载地址'}
            </label>
            <div className="flex space-x-2">
              <input
                type="text"
                readOnly
                value={finalUrl}
                tabIndex={-1}
                className="flex-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2.5 text-xs text-gray-500 dark:text-gray-400 outline-none"
              />
              <button
                type="button"
                onClick={handleCopyUrl}
                className={`px-5 py-2.5 bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-gray-100 rounded-lg text-sm font-bold hover:bg-gray-200 dark:hover:bg-slate-600 flex-shrink-0 transition-all ${TV_FOCUS}`}
              >
                复制
              </button>
            </div>
          </div>
        )}

        {notice && <p className="text-xs sm:text-sm text-blue-600 dark:text-blue-400 mb-4 font-medium">{notice}</p>}

        {directDownloading && (
          <div className="mb-5 space-y-2">
            <div className="w-full h-3 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
              <div
                className={`h-full bg-green-500 transition-all duration-200 ${directTotal > 0 ? '' : 'w-1/3 animate-pulse'}`}
                style={directTotal > 0 ? { width: `${Math.max(2, directPercent)}%` } : undefined}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between text-xs font-bold text-gray-500 dark:text-gray-300">
              <span>
                已下载 {directLoaded > 0 ? formatBytes(directLoaded) || `${directLoaded} B` : '0 MB'}
                {directTotal > 0 ? ` / ${formatBytes(directTotal)}` : ''}
              </span>
              <span>
                {directSpeed > 0 ? `${formatSpeed(directSpeed)} · ` : ''}
                {directTotal > 0 ? `${directPercent}%` : '正在获取文件大小...'}
              </span>
            </div>
          </div>
        )}

        {!release && !loadingRelease && (
          <p className="text-xs sm:text-sm text-red-500 mb-4">
            无法获取 Release 信息，请稍后重试或直接访问{' '}
            <a href={RELEASE_PAGE_URL} target="_blank" rel="noopener noreferrer" className={`underline rounded px-1 ${TV_FOCUS}`}>
              GitHub Releases
            </a>。
          </p>
        )}

        {/* 操作按钮：直接下载适配无浏览器设备，用浏览器下载保留原通道 */}
        <div className="flex flex-wrap items-center justify-end gap-3 sm:gap-4 pt-4 border-t border-gray-100 dark:border-gray-700">
          <button
            type="button"
            onClick={cancelDownload}
            className={`px-6 py-3.5 rounded-xl text-sm sm:text-base font-bold bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-slate-600 transition-all ${TV_FOCUS}`}
          >
            取消下载
          </button>
          <button
            type="button"
            onClick={handleDirectDownload}
            disabled={!selectedAsset || testing || directDownloading}
            title="不打开浏览器，直接调用系统下载或应用内下载（适合电视/盒子等无浏览器设备）"
            className={`flex items-center space-x-2 px-6 py-3.5 rounded-xl text-sm sm:text-base font-bold bg-green-600 text-white hover:bg-green-700 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed ${TV_FOCUS}`}
          >
            {directDownloading ? <Icon name="sync" className="animate-spin text-lg" /> : <Icon name="save_alt" className="text-lg" />}
            <span>{directDownloading
              ? (directTotal > 0 ? `直接下载 ${directPercent}%` : (directLoaded > 0 ? `已下载 ${formatBytes(directLoaded)}` : '准备下载...'))
              : '直接下载'}</span>
          </button>
          <button
            type="button"
            ref={downloadBtnRef}
            onClick={handleBrowserDownload}
            disabled={!selectedAsset || testing}
            className={`flex items-center space-x-2 px-6 py-3.5 rounded-xl text-sm sm:text-base font-bold bg-blue-600 text-white hover:bg-blue-700 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed ${TV_FOCUS}`}
          >
            <Icon name="download" className="text-lg" />
            <span>用浏览器下载</span>
          </button>
        </div>

        {/* 遥控器操作提示 */}
        <p className="mt-4 text-center text-xs text-gray-400 flex items-center justify-center space-x-2">
          <Icon name="tv" className="text-sm" />
          <span>遥控器：方向键移动焦点 · OK 键确认 · 返回键关闭 · 无浏览器请选「直接下载」</span>
        </p>
      </div>
    </div>
  );
};

export default DownloadModal;
