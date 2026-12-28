// 将主进程启动的本地代理地址注入渲染进程，供豆瓣代理自动识别使用
try {
  if (process.env.STREAMHUB_LOCAL_PROXY) {
    window.__STREAMHUB_LOCAL_PROXY__ = process.env.STREAMHUB_LOCAL_PROXY;
  }
} catch (e) {}
