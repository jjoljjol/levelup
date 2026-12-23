// levelup — zero-dependency 경량 라우터

export function createRouter() {
  const routes = [];

  function add(method, pattern, handler) {
    const keys = [];
    const source = pattern
      .split('/')
      .map((seg) => {
        if (seg.startsWith(':')) {
          keys.push(seg.slice(1));
          return '([^/]+)';
        }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    routes.push({ method: method.toUpperCase(), regex: new RegExp(`^${source}/?$`), keys, handler });
    return api;
  }

  const api = {
    add,
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    patch: (p, h) => add('PATCH', p, h),
    delete: (p, h) => add('DELETE', p, h),
    match(method, pathname) {
      const m = method.toUpperCase();
      for (const r of routes) {
        if (r.method !== m) continue;
        const hit = r.regex.exec(pathname);
        if (!hit) continue;
        const params = {};
        r.keys.forEach((k, i) => {
          try {
            params[k] = decodeURIComponent(hit[i + 1]);
          } catch {
            params[k] = hit[i + 1];
          }
        });
        return { handler: r.handler, params };
      }
      return null;
    },
  };
  return api;
}
