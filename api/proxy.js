export const config = {
  runtime: 'edge',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range',
  'Access-Control-Expose-Headers': 'Content-Type, Content-Length, Content-Range, Cache-Control',
};

const json = (obj, status = 400) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
});

const isAllowedUrl = (raw) => {
  let target;
  try { target = new URL(raw); } catch (e) { return null; }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
  // 阻止访问云元数据地址
  if (target.hostname === '169.254.169.254' || target.hostname === 'metadata.google.internal') return null;
  return target;
};

export default async function handler(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) return json({ error: 'Missing URL parameter' });

  const target = isAllowedUrl(targetUrl);
  if (!target) return json({ error: 'Invalid or disallowed target URL' });

  try {
    const headers = new Headers({
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept': '*/*',
    });

    // 豆瓣 API 与图片均需注入 Referer，避免 403/418；不要在 Edge Runtime 手动覆盖 Host 头
    if (target.hostname.includes('douban.com') || target.hostname.includes('doubanio.com')) {
      headers.set('Referer', 'https://movie.douban.com/');
      if (target.hostname.includes('doubanio.com')) {
        headers.set('Accept', 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8');
      }
    }

    const range = request.headers.get('range');
    if (range) headers.set('Range', range);

    const upstream = await fetch(targetUrl, { headers, redirect: 'follow' });

    // 直接流式透传二进制响应，不能用 response.text()（会破坏图片字节）
    const outHeaders = new Headers({
      ...CORS_HEADERS,
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': upstream.headers.get('cache-control') || 'public, max-age=3600, stale-while-revalidate',
    });
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) outHeaders.set('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) outHeaders.set('Content-Range', contentRange);

    if (request.method === 'HEAD' || upstream.status === 204 || upstream.status === 304 || !upstream.body) {
      return new Response(null, { status: upstream.status, headers: outHeaders });
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders,
    });
  } catch (error) {
    return json({ error: 'Failed to fetch data', details: error?.message || String(error) }, 502);
  }
}
