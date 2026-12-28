/**
 * StreamHub 本地版豆瓣图片/API 代理服务（零第三方依赖）
 *
 * 用途：替代第三方 cfkua 代理，供本机、局域网主机或部署站点使用。
 * 接口：
 *   GET  /api/health              健康检查（供前端自动识别本地代理）
 *   GET  /api/proxy?url=<目标URL> 转发请求，自动注入豆瓣 Referer 与 CORS 头
 *
 * 启动：npm run proxy                # 默认监听 0.0.0.0:3000（局域网可访问）
 *       node scripts/douban-proxy.mjs --host 127.0.0.1 --port 3000
 * 环境变量：PORT、HOST、ALLOWED_HOSTS（逗号分隔，留空表示不限制）
 */
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 8 * 1024 * 1024;
const REQUEST_TIMEOUT = 15000;
const MAX_REDIRECTS = 3;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range',
  'Access-Control-Expose-Headers': 'Content-Type, Content-Length, Cache-Control'
};

const sendJson = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
};

const isAllowedTarget = (rawUrl) => {
  let target;
  try {
    target = new URL(rawUrl);
  } catch (e) {
    return null;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
  // 阻止访问云元数据地址
  if (target.hostname === '169.254.169.254') return null;

  const allowed = (process.env.ALLOWED_HOSTS || '').trim();
  if (allowed) {
    const list = allowed.split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
    if (list.length > 0 && !list.includes(target.hostname.toLowerCase())) return null;
  }
  return target;
};

const buildForwardHeaders = (target) => {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': '*/*'
  };
  if (target.hostname.includes('douban.com') || target.hostname.includes('doubanio.com')) {
    headers['Referer'] = 'https://movie.douban.com/';
    headers['Accept'] = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';
  }
  return headers;
};

const requestOnce = (target, redirectsLeft) => new Promise((resolve, reject) => {
  const client = target.protocol === 'https:' ? https : http;
  const req = client.request(target, {
    method: 'GET',
    headers: buildForwardHeaders(target),
    timeout: REQUEST_TIMEOUT
  }, (upstream) => {
    const status = upstream.statusCode || 502;
    // 跟随重定向（豆瓣图片偶发 301/302）
    if ([301, 302, 303, 307, 308].includes(status) && upstream.headers.location && redirectsLeft > 0) {
      upstream.resume();
      let nextTarget;
      try { nextTarget = new URL(upstream.headers.location, target); } catch (e) { return reject(new Error('Invalid redirect')); }
      return resolve(requestOnce(nextTarget, redirectsLeft - 1));
    }

    const chunks = [];
    let size = 0;
    upstream.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.destroy();
        reject(new Error('Upstream response too large'));
        return;
      }
      chunks.push(chunk);
    });
    upstream.on('end', () => resolve({
      status,
      headers: upstream.headers,
      body: Buffer.concat(chunks)
    }));
    upstream.on('error', reject);
  });

  req.on('timeout', () => req.destroy(new Error('Upstream timeout')));
  req.on('error', reject);
  req.end();
});

/**
 * 同时兼容 Node http 原生请求与 Vite Connect 中间件
 */
export const proxyHandler = async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const parsed = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (parsed.pathname === '/api/health') {
    sendJson(res, 200, { ok: true, binary: true, service: 'streamhub-local-proxy', version: 2 });
    return;
  }

  // 同时支持 /api/proxy?url= 与 /api/douban?url=
  if (parsed.pathname !== '/api/proxy' && parsed.pathname !== '/api/douban') {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const rawTarget = parsed.searchParams.get('url');
  if (!rawTarget) {
    sendJson(res, 400, { error: 'Missing URL parameter' });
    return;
  }

  const target = isAllowedTarget(rawTarget);
  if (!target) {
    sendJson(res, 400, { error: 'Invalid or disallowed target URL' });
    return;
  }

  try {
    const upstream = await requestOnce(target, MAX_REDIRECTS);
    const headers = {
      ...CORS_HEADERS,
      'Content-Type': upstream.headers['content-type'] || 'application/octet-stream',
      'Cache-Control': upstream.headers['cache-control'] || 'public, max-age=3600'
    };
    if (upstream.headers['content-length']) headers['Content-Length'] = upstream.headers['content-length'];
    res.writeHead(upstream.status, headers);
    res.end(req.method === 'HEAD' ? undefined : upstream.body);
  } catch (error) {
    sendJson(res, 502, { error: 'Proxy request failed', details: error?.message || String(error) });
  }
};

const getLocalAddresses = () => {
  const result = [];
  try {
    const ifaces = os.networkInterfaces();
    Object.keys(ifaces).forEach(name => {
      (ifaces[name] || []).forEach(info => {
        if (info.family === 'IPv4' && !info.internal) result.push(info.address);
      });
    });
  } catch (e) {}
  return result;
};

const isMainModule = () => {
  const entry = process.argv[1];
  return !!entry && path.resolve(entry) === fileURLToPath(import.meta.url);
};

if (isMainModule()) {
  const argValue = (flag, fallback) => {
    const idx = process.argv.indexOf(flag);
    return idx > -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
  };
  const host = argValue('--host', process.env.HOST || '0.0.0.0');
  const port = Number(argValue('--port', process.env.PORT || '3000'));

  const server = http.createServer(proxyHandler);
  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log('[StreamHub] 本地豆瓣代理已启动');
    console.log(`  本机访问: http://127.0.0.1:${actualPort}/api/proxy?url=<目标URL>`);
    console.log(`  健康检查: http://127.0.0.1:${actualPort}/api/health`);
    const lan = getLocalAddresses();
    if (lan.length > 0) {
      console.log('  局域网访问: ' + lan.map(ip => `http://${ip}:${actualPort}`).join(', '));
    }
    console.log('  前端可在「设置 -> 豆瓣图片/API代理 -> 本地自适应」中自动识别');
  });

  server.on('error', (err) => {
    console.error('[StreamHub] 本地代理启动失败:', err.message);
    process.exitCode = 1;
  });
}
