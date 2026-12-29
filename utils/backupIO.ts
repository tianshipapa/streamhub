/**
 * Android / HBuilder / TV WebView 兼容的文件保存与读取工具。
 * 这些环境里常见的失效点：
 * - 脱离 DOM 的 <a download> + 立即 revokeObjectURL 不触发下载
 * - <input type="file"> 被 WebView 拦截或返回空 FileList
 * - 无法通过下载文件名拿到备份内容
 * 因此提供：Web Share、5+ App 本地写入、延迟撤销的 DOM 锚点下载、
 * 剪贴板复制/读取与纯文本兜底导入。
 */

export type SaveResult = 'downloaded' | 'shared' | 'saved' | 'copied' | 'manual';
export type SaveOutcome = { status: SaveResult; message?: string };

declare const plus: any;

export const isAndroid = (): boolean =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');

export const isHBuilderApp = (): boolean =>
  typeof window !== 'undefined' && !!(window as any).plus;

export const copyTextToClipboard = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard && window.isSecureContext && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {}
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch (e) {
    return false;
  }
};

export const readTextFromClipboard = async (): Promise<string> => {
  try {
    if (navigator.clipboard && window.isSecureContext && navigator.clipboard.readText) {
      return await navigator.clipboard.readText();
    }
  } catch (e) {}
  return '';
};

export const readFileAsText = (file: File): Promise<string> => new Promise((resolve, reject) => {
  if (!file) { reject(new Error('未选择文件')); return; }
  if (typeof file.text === 'function') {
    file.text().then(resolve).catch(() => fallbackFileReader(file, resolve, reject));
    return;
  }
  fallbackFileReader(file, resolve, reject);
});

const fallbackFileReader = (file: File, resolve: (v: string) => void, reject: (e: any) => void) => {
  try {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsText(file, 'utf-8');
  } catch (e) {
    reject(e);
  }
};

/** HBuilder 5+ App：把备份写到应用文档目录，并尝试调起系统分享 */
const saveViaPlusIO = (filename: string, content: string): Promise<SaveOutcome | null> => new Promise(resolve => {
  try {
    if (!isHBuilderApp() || !plus.io?.resolveLocalFileSystemURL) {
      resolve(null);
      return;
    }
    plus.io.resolveLocalFileSystemURL('_doc/', (dirEntry: any) => {
      dirEntry.getFile(filename, { create: true, exclusive: false }, (fileEntry: any) => {
        fileEntry.createWriter((writer: any) => {
          writer.onwriteend = () => {
            const fullPath = fileEntry.fullPath || filename;
            if (plus.share?.sendWithSystem) {
              try {
                plus.share.sendWithSystem(
                  { title: filename, content: 'StreamHub 数据备份', files: [fullPath] },
                  () => resolve({ status: 'shared', message: `已保存并调起系统分享：${filename}` }),
                  () => resolve({ status: 'saved', message: `已保存到应用目录：${fullPath}` })
                );
                return;
              } catch (e) {}
            }
            resolve({ status: 'saved', message: `已保存到应用目录：${fullPath}` });
          };
          writer.onerror = () => resolve(null);
          writer.write(content);
        }, () => resolve(null));
      }, () => resolve(null));
    }, () => resolve(null));
  } catch (e) {
    resolve(null);
  }
});

/** Android Chrome 等支持 Web Share 文件分享的浏览器 */
const shareViaWebShare = async (filename: string, content: string): Promise<SaveOutcome | null> => {
  try {
    const nav = navigator as any;
    if (!nav.share || !nav.canShare) return null;
    const file = new File([content], filename, { type: 'application/json;charset=utf-8' });
    if (!nav.canShare({ files: [file] })) return null;
    await nav.share({ files: [file], title: filename });
    return { status: 'shared', message: '已调起系统分享，可保存到文件/网盘' };
  } catch (e: any) {
    // 用户主动取消分享不算失败
    if (e?.name === 'AbortError') return { status: 'manual', message: '已取消分享' };
    return null;
  }
};

/** 桌面/兼容浏览器的锚点下载：DOM 附着 + 延迟撤销 Blob URL */
const triggerAnchorDownload = (filename: string, content: string): boolean => {
  try {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const blobUrl = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '';
    const dataUrl = `data:application/json;charset=utf-8,${encodeURIComponent(content)}`;
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = blobUrl || dataUrl;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    try {
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    } catch (e) {}
    setTimeout(() => {
      if (a.parentNode) a.parentNode.removeChild(a);
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }, 60000);
    return true;
  } catch (e) {
    return false;
  }
};

/** 保存 JSON 备份：按环境优先选 5+ App 写入 / 系统分享 / 锚点下载，失败则复制并提供手动复制文本 */
export const saveBackupFile = async (filename: string, content: string): Promise<SaveOutcome> => {
  const plusResult = await saveViaPlusIO(filename, content);
  if (plusResult && plusResult.status !== 'manual') return plusResult;

  const shareResult = await shareViaWebShare(filename, content);
  if (shareResult && shareResult.status !== 'manual') return shareResult;

  // Android WebView 中 a.download 常被忽略（点击后只显示 JSON 文本），
  // 优先把备份内容复制出来并展示文本弹窗，让用户可粘贴保存
  if (triggerAnchorDownload(filename, content)) {
    if (isAndroid()) {
      const copied = await copyTextToClipboard(content);
      return copied
        ? { status: 'copied', message: '已尝试下载，同时已复制备份文本；若未生成文件，可直接粘贴保存' }
        : { status: 'manual', message: '已尝试下载；若未生成文件，请在下方弹窗手动复制备份文本' };
    }
    return { status: 'downloaded', message: `已导出：${filename}` };
  }

  const copied = await copyTextToClipboard(content);
  return copied
    ? { status: 'copied', message: '下载不可用，备份文本已复制到剪贴板' }
    : { status: 'manual', message: '下载不可用，请在下方弹窗手动复制备份文本' };
};

/** 统一解析备份文本（自动去掉 BOM、首尾空白，兼容部分 Android 文件编码） */
export const parseBackupText = (text: string): any => {
  const cleaned = (text || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  return JSON.parse(cleaned);
};
