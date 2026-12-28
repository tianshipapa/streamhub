// 将主进程启动的本地代理地址注入渲染进程，供豆瓣代理自动识别使用
try {
  if (process.env.STREAMHUB_LOCAL_PROXY) {
    window.__STREAMHUB_LOCAL_PROXY__ = process.env.STREAMHUB_LOCAL_PROXY;
  }
} catch (e) {}

// 原生直接下载桥：供「直接下载」按钮调用，不依赖外部浏览器
try {
  const { ipcRenderer } = require('electron');
  window.__STREAMHUB_ELECTRON_DOWNLOAD__ = (url, filename) =>
    ipcRenderer.invoke('streamhub:direct-download', url, filename);
  window.__STREAMHUB_ELECTRON_DOWNLOAD_SUBSCRIBE__ = (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('streamhub:direct-download-progress', listener);
    return () => ipcRenderer.removeListener('streamhub:direct-download-progress', listener);
  };
  window.__STREAMHUB_ELECTRON_DOWNLOAD_CANCEL__ = (downloadId) =>
    ipcRenderer.invoke('streamhub:cancel-direct-download', downloadId);
} catch (e) {}
