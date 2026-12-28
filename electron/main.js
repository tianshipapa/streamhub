
const { app, BrowserWindow, shell, ipcMain, session } = require('electron');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');

// 屏蔽安全警告
process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

let mainWindow;
let localProxyServer;

// 启动内置本地代理，供豆瓣图片/API 使用，无需依赖第三方 cfkua 节点
const startLocalProxy = async () => {
  const { proxyHandler } = await import(
    pathToFileURL(path.join(__dirname, '..', 'scripts', 'douban-proxy.mjs')).href
  );
  localProxyServer = http.createServer(proxyHandler);
  await new Promise((resolve, reject) => {
    localProxyServer.once('error', reject);
    localProxyServer.listen(0, '127.0.0.1', resolve);
  });
  const { port } = localProxyServer.address();
  process.env.STREAMHUB_LOCAL_PROXY = `http://127.0.0.1:${port}/api/proxy?url=`;
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'StreamHub Vision',
    // CommonJS 中可以直接使用 __dirname
    icon: path.join(__dirname, '../public/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
      contextIsolation: false,
      // 核心配置：禁用同源策略，允许直接请求任何视频流
      webSecurity: false, 
      // 允许运行不安全的内容（混合内容）
      allowRunningInsecureContent: true,
    },
    // 隐藏默认菜单栏
    autoHideMenuBar: true, 
  });

  // 处理新窗口打开链接
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 开发环境加载本地服务，生产环境加载打包后的文件
  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    // 生产环境下路径指向 dist/index.html
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

// 原生直接下载：不打开外部浏览器，保存到默认下载目录；实时向渲染进程推送进度
const activeDownloads = new Map();
let downloadSeq = 0;

ipcMain.handle('streamhub:direct-download', (event, url, filename) => {
  return new Promise((resolve) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return resolve({ ok: false });
    const sender = event.sender;
    const downloadId = `dl_${Date.now()}_${++downloadSeq}`;
    let settled = false;
    const finish = (payload) => { if (!settled) { settled = true; resolve(payload); } };

    const pushProgress = (data) => {
      try {
        if (!sender.isDestroyed()) sender.send('streamhub:direct-download-progress', { downloadId, ...data });
      } catch (e) {}
    };

    const onWillDownload = (evt, item) => {
      session.defaultSession.removeListener('will-download', onWillDownload);
      const safeName = String(filename || item.getFilename() || 'StreamHub-download').replace(/[^a-zA-Z0-9._-]/g, '_');
      try { item.setSavePath(path.join(app.getPath('downloads'), safeName)); } catch (e) {}
      activeDownloads.set(downloadId, item);
      const startedAt = Date.now();

      const sendStats = (state) => {
        const received = item.getReceivedBytes();
        const total = item.getTotalBytes();
        const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
        pushProgress({
          state,
          received,
          total,
          speed: state === 'progressing' ? Math.round(received / elapsedSec) : 0,
          percent: state === 'completed' ? 100 : (total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0)
        });
      };

      item.on('updated', () => sendStats('progressing'));
      item.once('done', (_e, state) => {
        activeDownloads.delete(downloadId);
        sendStats(state);
      });
      item.once('error', () => {
        activeDownloads.delete(downloadId);
        sendStats('error');
      });

      sendStats('progressing');
      finish({ ok: true, downloadId });
    };

    session.defaultSession.on('will-download', onWillDownload);
    try {
      session.defaultSession.downloadURL(url);
    } catch (e) {
      session.defaultSession.removeListener('will-download', onWillDownload);
      finish({ ok: false });
      return;
    }
    setTimeout(() => {
      session.defaultSession.removeListener('will-download', onWillDownload);
      finish({ ok: false });
    }, 15000);
  });
});

ipcMain.handle('streamhub:cancel-direct-download', (_event, downloadId) => {
  const item = activeDownloads.get(downloadId);
  if (!item) return false;
  try { item.cancel(); } catch (e) {}
  activeDownloads.delete(downloadId);
  return true;
});

app.whenReady().then(async () => {
  try { await startLocalProxy(); } catch (e) { console.warn('Local proxy unavailable:', e.message); }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (localProxyServer) localProxyServer.close();
  if (process.platform !== 'darwin') app.quit();
});
