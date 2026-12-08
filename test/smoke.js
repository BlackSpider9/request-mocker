/* Request Mocker 冒烟测试
 * 1) matcher 单元：query 运算符、JSON 路径、URL 匹配
 * 2) inject 集成：在 Node vm 里模拟页面世界，验证 fetch / XHR 的拦截与条件判定
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

function makeEnv(nativeFetchImpl) {
  const listeners = {};
  const posts = [];
  const calls = [];

  class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseType = ''; this._ev = {}; }
    addEventListener(t, fn) { (this._ev[t] = this._ev[t] || []).push(fn); }
    removeEventListener() {}
    dispatchEvent(e) { (this._ev[e.type] || []).forEach(fn => fn.call(this, e)); return true; }
    open(m, u) { this._m = m; this._u = u; }
    setRequestHeader() {}
    send() {}
    getAllResponseHeaders() { return ''; }
    getResponseHeader() { return null; }
  }

  const win = {
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener() {},
    postMessage(msg) { posts.push(msg); },
    fetch: function () { calls.push(Array.from(arguments)); return nativeFetchImpl.apply(null, arguments); },
    XMLHttpRequest: FakeXHR
  };

  const sandbox = {
    window: win,
    location: { href: 'https://example.com/page' },
    Headers, Response, Request, URL, URLSearchParams, Blob, FormData, TextEncoder, TextDecoder,
    ReadableStream, setTimeout, clearTimeout, console,
    Event, ProgressEvent: typeof ProgressEvent !== 'undefined' ? ProgressEvent : class extends Event { constructor(t, i) { super(t); Object.assign(this, i); } }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'matcher.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8'), sandbox);

  const M = win.__RM_MATCHER__;
  const emit = data => (listeners.message || []).forEach(fn => fn({ source: win, data }));

  return {
    win, sandbox, posts, calls, emit, M,
    sendRules(rules, enabled = true) {
      emit({ source: 'req-mocker-bridge', type: 'rules', payload: { enabled, rules } });
    }
  };
}

const baseMock = { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"code":0,"token":"mock-token"}', delayMs: 0 };
const noBody = { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false };
const rule = (over) => Object.assign({
  id: 'r1', name: '登录', enabled: true,
  match: { method: 'POST', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
  mock: Object.assign({}, baseMock)
}, over);

const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond, extra }); };

const waitLoad = xhr => new Promise(resolve => {
  xhr.addEventListener('load', () => resolve('load'));
  xhr.addEventListener('abort', () => resolve('abort'));
  setTimeout(() => resolve('timeout'), 1500);
});

(async () => {
  /* ============ 0. matcher 单元 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    const M = env.M;
    check('matcher 已挂载', !!M && !!M.evaluate, 'v=' + (M && M.version));

    const pairs = M.parseQuery('https://a.com/x?id=1&role=admin&tag=a&tag=b');
    check('parseQuery 解析多值', M.queryValues(pairs, 'id')[0] === '1' && M.queryValues(pairs, 'tag').length === 2, JSON.stringify(pairs));
    check('parseQuery 相对 URL 兜底', M.parseQuery('/x?a=1').length === 1, JSON.stringify(M.parseQuery('/x?a=1')));
    check('parseQuery 空格与编码', M.parseQuery('/x?q=a+b%20c')[0][1] === 'a b c', JSON.stringify(M.parseQuery('/x?q=a+b%20c')));

    check('query equals 命中', M.queryPass([{ key: 'id', op: 'equals', value: '1' }], 'and', pairs));
    check('query equals 未命中', !M.queryPass([{ key: 'id', op: 'equals', value: '2' }], 'and', pairs));
    check('query notEquals 未命中', !M.queryPass([{ key: 'id', op: 'notEquals', value: '1' }], 'and', pairs));
    check('query regex 命中', M.queryPass([{ key: 'id', op: 'regex', value: '^1$' }], 'and', pairs));
    check('query regex 未命中', !M.queryPass([{ key: 'id', op: 'regex', value: '^2$' }], 'and', pairs));
    check('query exists', M.queryPass([{ key: 'role', op: 'exists' }], 'and', pairs) && !M.queryPass([{ key: 'nope', op: 'exists' }], 'and', pairs));
    check('query missing', M.queryPass([{ key: 'nope', op: 'missing' }], 'and', pairs) && !M.queryPass([{ key: 'role', op: 'missing' }], 'and', pairs));
    check('query contains', M.queryPass([{ key: 'role', op: 'contains', value: 'dmi' }], 'and', pairs));
    check('query ignoreCase', M.queryPass([{ key: 'role', op: 'equals', value: 'ADMIN', ignoreCase: true }], 'and', pairs));
    check('query and 全满足', M.queryPass([{ key: 'id', op: 'equals', value: '1' }, { key: 'role', op: 'equals', value: 'admin' }], 'and', pairs));
    check('query and 部分失败', !M.queryPass([{ key: 'id', op: 'equals', value: '1' }, { key: 'role', op: 'equals', value: 'user' }], 'and', pairs));
    check('query or 任一满足', M.queryPass([{ key: 'role', op: 'equals', value: 'user' }, { key: 'id', op: 'equals', value: '1' }], 'or', pairs));
    check('空条件列表视为不约束', M.queryPass([], 'and', pairs));

    const json = { user: { name: 'admin', roles: ['a', 'b'] }, data: { items: [{ id: 7 }] } };
    check('pickPath 对象路径', M.pickPath(json, 'user.name') === 'admin');
    check('pickPath 数组下标', M.pickPath(json, 'data.items.0.id') === 7);
    check('pickPath 方括号写法', M.pickPath(json, 'data.items[0].id') === 7);
    check('pickPath 缺失返回 undefined', M.pickPath(json, 'a.b.c') === undefined);

    check('body 未知返回 null', M.bodyPass({ enabled: true, pattern: 'x' }, null) === null);
    check('body 未启用不约束', M.bodyPass({ enabled: false, pattern: 'x' }, 'zzz') === true);
    check('body 通配符整串匹配', M.textMatches('{"a":1}', 'wildcard', '{"a":*') && !M.textMatches('x{"a":1}', 'wildcard', '{"a":*'));
    check('body 包含不解释元字符', M.textMatches('a.c', 'contains', '.') && !M.textMatches('abc', 'contains', '.'));
    check('非法正则不抛错只不匹配', M.textMatches('abc', 'regex', '(') === false);
    check('URL 老式正则仍生效', M.urlMatches('regex', '^https://example\\.com/api/\\d+$', 'https://example.com/api/42'));
    check('parseStatusList 展开范围', JSON.stringify(M.parseStatusList('400,500-599')) === '[[400,400],[500,599]]', JSON.stringify(M.parseStatusList('400,500-599')));
    check('statusListMatches 边界', M.statusListMatches(M.parseStatusList('400,500-599'), 500) && M.statusListMatches(M.parseStatusList('400,500-599'), 599) && !M.statusListMatches(M.parseStatusList('400,500-599'), 499));
    check('replaceOnMatch 未开启总是替换', M.replaceOnMatch({ replaceOn: { enabled: false, statuses: '400' } }, 200) === true);
    check('replaceOnMatch 开启后按状态码', M.replaceOnMatch({ replaceOn: { enabled: true, statuses: '400-599' } }, 500) === true && M.replaceOnMatch({ replaceOn: { enabled: true, statuses: '400-599' } }, 200) === false);
  }

  /* ============ 1. 响应 mock（v1.0 老规则，无条件字段） ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real', { status: 200 })); });
    env.sendRules([rule()]);
    const res = await env.win.fetch('/api/login', { method: 'POST', body: '{}' });
    const text = await res.text();
    check('fetch 响应 mock 返回自定义 body', text.includes('mock-token') && res.status === 200, text);
    check('响应 mock 不发起真实请求', network === 0, 'network=' + network);
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('命中事件上报', !!hit && hit.payload.ruleId === 'r1' && hit.payload.kind === 'response');
  }

  /* ============ 2-4. 无匹配 / 方法不匹配 / 全局暂停 ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real', { status: 200 })); });
    env.sendRules([rule()]);
    const res = await env.win.fetch('https://example.com/other', { method: 'GET' });
    check('未匹配规则走真实请求', (await res.text()) === 'real' && network === 1);
  }
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    env.sendRules([rule()]);
    await env.win.fetch('https://example.com/api/login', { method: 'GET' });
    check('方法不匹配不拦截', network === 1);
  }
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    env.sendRules([rule()], false);
    await env.win.fetch('https://example.com/api/login', { method: 'POST' });
    check('全局暂停后不拦截', network === 1);
  }

  /* ============ 5. 改写请求体 / 请求头 ============ */
  {
    let received = null;
    const env = makeEnv((url, init) => { received = { url: String(url), init }; return Promise.resolve(new Response('ok')); });
    env.sendRules([rule({ mock: { mode: 'request', requestHeaders: { 'x-debug': '1' }, requestBody: '{"userId":9527}' } })]);
    await env.win.fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"userId":1}' });
    check('请求体被替换', received && received.init.body === '{"userId":9527}', received && received.init.body);
    check('请求头被合并', received && received.init.headers['x-debug'] === '1' && received.init.headers['content-type'] === 'application/json', JSON.stringify(received && received.init.headers));
  }

  /* ============ 6. 正则匹配 + 延迟 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ match: { method: '*', url: '^https://example\\.com/api/\\d+$', matchType: 'regex', query: [], body: noBody }, mock: { mode: 'response', status: 201, body: '{"n":1}', delayMs: 60 } })]);
    const t0 = Date.now();
    const res = await env.win.fetch('https://example.com/api/42');
    check('正则匹配 + 状态码', res.status === 201 && (await res.text()) === '{"n":1}');
    check('延迟生效', Date.now() - t0 >= 55, 'elapsed=' + (Date.now() - t0));
    const miss = await env.win.fetch('https://example.com/api/abc');
    check('正则不匹配不拦截', (await miss.text()) === 'real');
  }

  /* ============ 7. XHR mock ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ match: { method: 'GET', url: '*/api/list*', matchType: 'wildcard', query: [], body: noBody }, mock: { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"items":[1,2]}', delayMs: 0 } })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('GET', '/api/list');
    xhr.responseType = 'json';
    const done = waitLoad(xhr);
    xhr.send();
    await done;
    check('XHR 状态码与 readyState', xhr.status === 200 && xhr.readyState === 4, 'status=' + xhr.status + ' rs=' + xhr.readyState);
    check('XHR responseType=json 解析', xhr.response && xhr.response.items && xhr.response.items.length === 2, JSON.stringify(xhr.response));
    check('XHR 响应头可读', String(xhr.getResponseHeader('content-type')).includes('json'), xhr.getResponseHeader('content-type'));
  }

  /* ============ 8. 204 无响应体 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ mock: { mode: 'response', status: 204, body: 'ignored' } })]);
    const res = await env.win.fetch('https://example.com/api/login', { method: 'POST' });
    check('204 无响应体', res.status === 204 && (await res.text()) === '');
  }

  /* ============ 9. query 条件：命中 / 不命中 / 回退 ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    const qRule = rule({
      id: 'q1',
      name: 'id 为数字',
      match: {
        method: 'GET', url: '*/api/user/profile*', matchType: 'wildcard', queryLogic: 'and',
        query: [{ key: 'id', op: 'regex', value: '^\\d+$' }], body: noBody
      },
      mock: { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"id":"num"}', delayMs: 0 }
    });
    env.sendRules([qRule]);

    let res = await env.win.fetch('/api/user/profile?id=9527');
    check('query 正则命中 → mock', (await res.text()) === '{"id":"num"}' && network === 0, 'network=' + network);

    network = 0;
    res = await env.win.fetch('/api/user/profile?id=abc');
    check('query 正则不匹配 → 真实请求', (await res.text()) === 'real' && network === 1, 'network=' + network);

    network = 0;
    res = await env.win.fetch('/api/user/profile');
    check('缺少该 query 参数 → 真实请求', (await res.text()) === 'real' && network === 1, 'network=' + network);
  }

  /* ============ 10. 条件不满足时回退到下一条规则（顺序） ============ */
  {
    const env = makeEnv(() => { networkCall++; return Promise.resolve(new Response('real')); });
    let networkCall = 0;
    env.sendRules([
      rule({
        id: 'admin', name: 'admin 登录',
        match: { method: 'POST', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: '"username"\\s*:\\s*"admin"', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"role":"admin"}', delayMs: 0 }
      }),
      rule({ id: 'any', name: '兜底登录', mock: { mode: 'response', status: 200, headers: {}, body: '{"role":"user"}', delayMs: 0 } })
    ]);
    let res = await env.win.fetch('/api/login', { method: 'POST', body: '{"username":"admin","pw":"x"}' });
    check('请求体正则命中 admin 规则', (await res.text()) === '{"role":"admin"}');
    res = await env.win.fetch('/api/login', { method: 'POST', body: '{"username":"bob"}' });
    check('请求体不匹配 → 回退到下一条规则', (await res.text()) === '{"role":"user"}');
    check('回退过程中未发出真实请求', networkCall === 0, 'network=' + networkCall);
    const hit = env.posts.filter(p => p.type === 'hit' && p.payload.ruleId === 'admin').pop();
    check('命中日志带条件摘要', !!hit && Array.isArray(hit.payload.conds) && hit.payload.conds.join().includes('请求体'), JSON.stringify(hit && hit.payload.conds));
  }

  /* ============ 11. query or 逻辑 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'or1', name: 'or',
        match: { method: 'GET', url: '*/api/item*', matchType: 'wildcard', queryLogic: 'or', query: [{ key: 'a', op: 'equals', value: '1' }, { key: 'b', op: 'equals', value: '2' }], body: noBody },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"or":true}', delayMs: 0 }
      })
    ]);
    const r1 = await env.win.fetch('/api/item?b=2');
    const r2 = await env.win.fetch('/api/item?c=3');
    check('query OR 命中其一', (await r1.text()) === '{"or":true}');
    check('query OR 都不满足放行', (await r2.text()) === 'real');
  }

  /* ============ 12. 请求体 JSON 路径匹配 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'p1', name: 'path',
        match: { method: 'POST', url: '*/api/order*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: '^9\\d{3}$', path: 'user.phone', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"path":true}', delayMs: 0 }
      })
    ]);
    let res = await env.win.fetch('/api/order', { method: 'POST', body: JSON.stringify({ user: { phone: '9527' }, note: '9' }) });
    check('JSON 路径命中', (await res.text()) === '{"path":true}');
    res = await env.win.fetch('/api/order', { method: 'POST', body: JSON.stringify({ user: { phone: '1234' } }) });
    check('JSON 路径值不匹配放行', (await res.text()) === 'real');
    res = await env.win.fetch('/api/order', { method: 'POST', body: 'not-json' });
    check('请求体不是 JSON 且指定路径 → 不匹配', (await res.text()) === 'real');
    res = await env.win.fetch('/api/order', { method: 'POST', body: JSON.stringify({ other: 1 }) });
    check('路径取不到值 → 不匹配', (await res.text()) === 'real');
  }

  /* ============ 13. 请求体匹配方式：包含 / 通配 / 忽略大小写 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'c1', name: 'contains',
        match: { method: 'POST', url: '*/api/a*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'contains', pattern: 'ADMIN', path: '', ignoreCase: true } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"c":1}', delayMs: 0 }
      })
    ]);
    const res = await env.win.fetch('/api/abc', { method: 'POST', body: '{"role":"admin"}' });
    check('请求体包含 + 忽略大小写', (await res.text()) === '{"c":1}');
    const miss = await env.win.fetch('/api/abc', { method: 'POST', body: '{"role":"guest"}' });
    check('请求体包含未命中放行', (await miss.text()) === 'real');
  }

  /* ============ 14. XHR + 请求体正则（字符串 body） ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'x1', name: 'xhr body',
        match: { method: 'POST', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: 'admin', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"via":"xhr"}', delayMs: 0 }
      })
    ]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/login');
    const done = waitLoad(xhr);
    xhr.send('{"username":"admin"}');
    await done;
    check('XHR 请求体正则命中', xhr.status === 200 && xhr.responseText === '{"via":"xhr"}', xhr.responseText);

    const xhr2 = new env.win.XMLHttpRequest();
    xhr2.open('POST', '/api/login');
    const done2 = waitLoad(xhr2);
    xhr2.send('{"username":"guest"}');
    const how = await done2;
    check('XHR 请求体不匹配时调用原生 send', how === 'timeout' && env.calls.length === 0);
  }

  /* ============ 15. XHR + FormData 请求体（同步展开为 k=v） ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'f1', name: 'form',
        match: { method: 'POST', url: '*/api/form*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: '(^|&)role=admin(&|$)', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"form":true}', delayMs: 0 }
      })
    ]);
    const fd = new FormData();
    fd.append('user', 'bob');
    fd.append('role', 'admin');
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/form');
    const done = waitLoad(xhr);
    xhr.send(fd);
    await done;
    check('XHR FormData 展开后命中', xhr.responseText === '{"form":true}', xhr.responseText);
  }

  /* ============ 16. fetch 传入 Request 对象：异步读取请求体后判定 ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    env.sendRules([
      rule({
        id: 'req1', name: 'request obj',
        match: { method: 'POST', url: '*/api/req*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: 'secret', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"req":true}', delayMs: 0 }
      })
    ]);
    const req = new Request('https://example.com/api/req', { method: 'POST', body: '{"token":"secret"}' });
    const res = await env.win.fetch(req);
    check('Request 对象请求体异步判定命中', (await res.text()) === '{"req":true}' && network === 0, 'network=' + network);
  }

  /* ============ 17. XHR 传入 Blob 请求体：异步读取后判定 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'blob1', name: 'blob',
        match: { method: 'POST', url: '*/api/blob*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'contains', pattern: 'blob-marker', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"blob":true}', delayMs: 0 }
      })
    ]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/blob');
    const done = waitLoad(xhr);
    xhr.send(new Blob(['{"k":"blob-marker"}'], { type: 'application/json' }));
    await done;
    check('XHR Blob 请求体异步命中', xhr.responseText === '{"blob":true}', xhr.responseText);
  }

  /* ============ 18. 请求体已消费无法判定 → 放行真实请求 ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    env.sendRules([
      rule({
        id: 'dead', name: 'dead body',
        match: { method: 'POST', url: '*/api/dead*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'regex', pattern: 'x', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"dead":true}', delayMs: 0 }
      })
    ]);
    const req = new Request('https://example.com/api/dead', { method: 'POST', body: '{"x":1}' });
    await req.text(); // 消费掉 body，clone 会失败
    const res = await env.win.fetch(req);
    check('请求体不可读时按原样放行', (await res.text()) === 'real' && network === 1, 'network=' + network);
  }

  /* ============ 19. 方法 + query + 请求体三者叠加 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'all', name: '三重条件',
        match: {
          method: 'PUT', url: '*/api/order/*', matchType: 'wildcard', queryLogic: 'and',
          query: [{ key: 'v', op: 'equals', value: '2' }, { key: 'debug', op: 'exists' }],
          body: { enabled: true, matchType: 'regex', pattern: '"amount"\\s*:\\s*\\d{4,}', path: '', ignoreCase: false }
        },
        mock: { mode: 'response', status: 201, headers: {}, body: '{"all":true}', delayMs: 0 }
      })
    ]);
    const ok = await env.win.fetch('/api/order/9?v=2&debug=1', { method: 'PUT', body: '{"amount":123456}' });
    check('三重条件全部满足才命中', ok.status === 201 && (await ok.text()) === '{"all":true}');
    const bad1 = await env.win.fetch('/api/order/9?v=3&debug=1', { method: 'PUT', body: '{"amount":123456}' });
    check('query 不满足则不命中', (await bad1.text()) === 'real');
    const bad2 = await env.win.fetch('/api/order/9?v=2&debug=1', { method: 'PUT', body: '{"amount":1}' });
    check('请求体不满足则不命中', (await bad2.text()) === 'real');
    const bad3 = await env.win.fetch('/api/order/9?v=2&debug=1', { method: 'POST', body: '{"amount":123456}' });
    check('方法不满足则不命中', (await bad3.text()) === 'real');
  }

  /* ============ 20. 通配符请求体 + 空请求体语义 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([
      rule({
        id: 'w1', name: 'wild body',
        match: { method: 'POST', url: '*/api/w*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: true, matchType: 'wildcard', pattern: '*"type":"a"*', path: '', ignoreCase: false } },
        mock: { mode: 'response', status: 200, headers: {}, body: '{"w":true}', delayMs: 0 }
      })
    ]);
    const hit = await env.win.fetch('/api/w', { method: 'POST', body: '{"x":1,"type":"a","y":2}' });
    check('请求体通配符命中', (await hit.text()) === '{"w":true}');
    const miss = await env.win.fetch('/api/w', { method: 'POST', body: '{"type":"b"}' });
    check('请求体通配符未命中', (await miss.text()) === 'real');
    const empty = await env.win.fetch('/api/w', { method: 'POST' });
    check('无请求体时按空串判定', (await empty.text()) === 'real');
  }

  /* ============ 21. 无条件限定的 GET 规则不受空请求体影响 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ id: 'g1', match: { method: 'GET', url: '*/api/plain*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody }, mock: { mode: 'response', status: 200, headers: {}, body: '{"plain":true}', delayMs: 0 } })]);
    const res = await env.win.fetch('/api/plain');
    check('无条件 GET 规则正常命中', (await res.text()) === '{"plain":true}');
  }

  /* ============ 22. fetch 透传：真实 4xx/5xx → 200 + mock ============ */
  {
    let network = 0;
    const env = makeEnv((url, init) => { network++; return Promise.resolve(new Response('boom', { status: 500, statusText: 'Server Error', headers: { 'content-type': 'text/plain' } })); });
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const res = await env.win.fetch('/api/login', { method: 'POST', body: '{}' });
    const text = await res.text();
    check('透传：真实 500 被替换成 200 + mock', res.status === 200 && text === '{"ok":true}' && network === 1, 'status=' + res.status + ' network=' + network);
  }

  /* ============ 23. 状态码过滤：不匹配时保留真实响应 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real-200-body', { status: 200, headers: { 'content-type': 'text/plain' } })));
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const res = await env.win.fetch('/api/login', { method: 'POST' });
    check('过滤：真实 200 原样保留', res.status === 200 && (await res.text()) === 'real-200-body', 'status=' + res.status);
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('过滤未命中时日志标记「保留真实」', hit.payload.kind === 'passthrough' && hit.payload.status === 200, JSON.stringify(hit.payload));
  }
  {
    const env = makeEnv(() => Promise.resolve(new Response('bad', { status: 400 })));
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const res = await env.win.fetch('/api/login', { method: 'POST' });
    check('过滤：真实 400 命中范围被替换', res.status === 200 && (await res.text()) === '{"ok":true}');
  }
  {
    const env = makeEnv(() => Promise.resolve(new Response('nope', { status: 404 })));
    env.sendRules([rule({ mock: { mode: 'response', passthrough: true, status: 200, headers: {}, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '500-599' } } })]);
    const res = await env.win.fetch('/api/login', { method: 'POST' });
    check('过滤：范围外状态码（404 对 500-599）保留真实', res.status === 404 && (await res.text()) === 'nope', 'status=' + res.status);
  }

  /* ============ 24. XHR 透传：真实 500 → 200 + mock ============ */
  {
    let received = null;
    const env = makeEnv((url, init) => { received = { url: String(url), init }; return Promise.resolve(new Response('boom', { status: 500, statusText: 'Server Error', headers: { 'content-type': 'text/plain' } })); });
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/login');
    xhr.setRequestHeader('x-token', 'abc');
    const done = waitLoad(xhr);
    xhr.send('{"u":1}');
    await done;
    check('XHR 透传：真实 500 → 200 + mock', xhr.status === 200 && xhr.responseText === '{"ok":true}', 'status=' + xhr.status + ' body=' + xhr.responseText);
    check('XHR 透传真的发出了真实请求', !!received && received.init.method === 'POST' && received.init.headers['x-token'] === 'abc' && received.init.body === '{"u":1}', JSON.stringify(received && received.init));
    check('XHR 透传使用 mock 响应头', String(xhr.getResponseHeader('content-type')).includes('json'));
  }

  /* ============ 25. XHR 透传 + 状态码过滤 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real-ok', { status: 200, headers: { 'content-type': 'text/plain' } })));
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/login');
    const done = waitLoad(xhr);
    xhr.send('{}');
    await done;
    check('XHR 透传：真实 200 保留原响应', xhr.status === 200 && xhr.responseText === 'real-ok', 'status=' + xhr.status + ' body=' + xhr.responseText);
    check('XHR 透传保留真实状态码', xhr.readyState === 4 && xhr.statusText === 'OK', xhr.statusText);
  }

  /* ============ 26. XHR 透传 + responseType=json ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('boom', { status: 503 })));
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('GET', '/api/login');
    xhr.responseType = 'json';
    const done = waitLoad(xhr);
    xhr.send();
    await done;
    check('XHR 透传后 responseType=json 可解析', xhr.response && xhr.response.ok === true, JSON.stringify(xhr.response));
  }

  /* ============ 27. XHR 透传网络错误 → error 事件 ============ */
  {
    const env = makeEnv(() => Promise.reject(new TypeError('network down')));
    env.sendRules([rule({
        id: 'pt', name: '透传',
        match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
        mock: { mode: 'response', passthrough: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
      })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('GET', '/api/login');
    const done = new Promise(resolve => {
      xhr.addEventListener('error', () => resolve('error'));
      setTimeout(() => resolve('timeout'), 800);
    });
    xhr.send();
    check('XHR 透传网络错误触发 error 事件', (await done) === 'error');
  }

  /* ============ 28. 非透传规则仍不发起真实请求（回归） ============ */
  {
    let network = 0;
    const env = makeEnv(() => { network++; return Promise.resolve(new Response('real')); });
    env.sendRules([rule({ mock: { mode: 'response', status: 200, headers: {}, body: '{"pure":true}', delayMs: 0 } })]);
    const res = await env.win.fetch('/api/login', { method: 'POST', body: '{}' });
    check('非透传规则不触碰网络', (await res.text()) === '{"pure":true}' && network === 0, 'network=' + network);
  }

  /* ============ 29. __REQ_MOCKER__.explain 诊断 ============ */
  {
    const bodyRule = rule({
      id: 'q-body',
      name: '带体条件',
      match: {
        method: 'POST', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [],
        body: { enabled: true, matchType: 'regex', pattern: '"role"\\s*:\\s*"admin"', path: '', ignoreCase: false }
      }
    });

    /* 规则未下发时：ready=false，诊断要如实反映 */
    {
      const env = makeEnv(() => Promise.resolve(new Response('real')));
      const early = env.win.__REQ_MOCKER__.explain('/api/login', { method: 'POST' });
      check('explain 未收到规则时 ready=false', early.ready === false && early.ruleCount === 0, JSON.stringify(early));
    }

    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([bodyRule, rule({ id: 'any-get', name: '任意 GET', match: { method: '*', url: '*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody } })]);

    const after = env.win.__REQ_MOCKER__.info();
    check('收到规则后 ready=true', after.ready === true && after.rules === 2, JSON.stringify(after));

    const pend = env.win.__REQ_MOCKER__.explain('/api/login', { method: 'POST' });
    const pendRule = pend.rules.find(r => r.id === 'q-body');
    check('explain 缺 body 时报 pending', pendRule.pending === true && pendRule.pass === false, JSON.stringify(pendRule));
    check('explain pending 时不误报命中', !pend.matched || pend.matched.id !== 'q-body', JSON.stringify(pend.matched));

    const hit = env.win.__REQ_MOCKER__.explain('/api/login', { method: 'POST', body: '{"role":"admin"}' });
    check('explain 传 body 后命中', hit.matched && hit.matched.id === 'q-body', JSON.stringify(hit.matched));
    check('explain 命中原因为命中', hit.matched && hit.matched.reason === '命中', hit.matched && hit.matched.reason);

    const missBody = env.win.__REQ_MOCKER__.explain('/api/login', { method: 'POST', body: '{"role":"user"}' });
    const mb = missBody.rules.find(r => r.id === 'q-body');
    check('explain 请求体不满足写明原因', mb.pass === false && /请求体不满足/.test(mb.reason), mb.reason);

    const missMethod = env.win.__REQ_MOCKER__.explain('/api/login', { method: 'GET' });
    const mm = missMethod.rules.find(r => r.id === 'q-body');
    check('explain 方法不匹配写明原因', mm.pass === false && /方法不匹配/.test(mm.reason), mm.reason);

    const missUrl = env.win.__REQ_MOCKER__.explain('/other/path', { method: 'POST' });
    const mu = missUrl.rules.find(r => r.id === 'q-body');
    check('explain URL 不匹配写明原因', mu.pass === false && /URL 不匹配/.test(mu.reason), mu.reason);
    check('explain 命中下一条兜底规则', missUrl.matched && missUrl.matched.id === 'any-get', JSON.stringify(missUrl.matched));

    const q = env.win.__REQ_MOCKER__.explain('/api/login?id=2', { method: 'POST', body: '{}' });
    const qrule = q.rules.find(r => r.id === 'q-body');
    check('explain 无 query 条件时不被误判', qrule.pass === true || /请求体/.test(qrule.reason), qrule.reason);

    const withQ = makeEnv(() => Promise.resolve(new Response('real')));
    withQ.sendRules([rule({ id: 'q-only', name: 'query 条件', match: { method: 'GET', url: '*', matchType: 'wildcard', queryLogic: 'and', query: [{ key: 'id', op: 'equals', value: '1' }], body: noBody } })]);
    const qmiss = withQ.win.__REQ_MOCKER__.explain('/x?id=2', { method: 'GET' });
    check('explain query 未满足写明原因', qmiss.rules[0].pass === false && /query 条件未满足/.test(qmiss.rules[0].reason), qmiss.rules[0].reason);
    const qhit = withQ.win.__REQ_MOCKER__.explain('/x?id=1', { method: 'GET' });
    check('explain query 满足即命中', qhit.matched && qhit.matched.id === 'q-only');

    /* 诊断接口不能改动真实请求行为 */
    check('explain 不发起网络请求', env.calls.length === 0, 'calls=' + env.calls.length);
  }

  /* ============ 26. 日志采集：请求参数与响应数据 ============ */
  {
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ id: 'cap', name: '采集', mock: { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"token":"mock-token"}', delayMs: 0 } })]);
    await env.win.fetch('/api/login?sign=1', { method: 'POST', body: '{"username":"admin"}' });
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('日志带请求体', !!hit && hit.payload.reqBody === '{"username":"admin"}', hit && hit.payload.reqBody);
    check('日志带 mock 响应体', !!hit && String(hit.payload.resBody).includes('mock-token'), hit && hit.payload.resBody);
    check('日志仍保留原 URL', !!hit && hit.payload.url.includes('/api/login?sign=1'), hit && hit.payload.url);
  }
  {
    // 改写请求体时，日志要记改写后的内容，而不是页面的原文
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({
      id: 'rw', name: '改请求',
      mock: { mode: 'both', status: 200, headers: {}, body: '{"ok":true}', delayMs: 0, requestBody: '{"userId":9527}' }
    })]);
    await env.win.fetch('/api/login', { method: 'POST', body: '{"userId":1}' });
    const hits = env.posts.filter(p => p.type === 'hit');
    const reqHit = hits.find(h => h.payload.kind === 'request');
    check('改写请求体后日志记录改写后的内容', !!reqHit && reqHit.payload.reqBody === '{"userId":9527}', reqHit && reqHit.payload.reqBody);
    const resHit = hits.find(h => h.payload.kind === 'response');
    check('响应日志也带上响应体', !!resHit && resHit.payload.resBody === '{"ok":true}', resHit && resHit.payload.resBody);
  }
  {
    // 透传保留真实响应时，日志记录真实响应体（clone 一份读取，不影响页面消费原响应）
    const env = makeEnv(() => Promise.resolve(new Response('real-200-body', { status: 200 })));
    env.sendRules([rule({
      id: 'pt2', name: '透传保留',
      match: { method: '*', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody },
      mock: { mode: 'response', passthrough: true, status: 200, headers: {}, body: '{"ok":true}', delayMs: 0, replaceOn: { enabled: true, statuses: '400-599' } }
    })]);
    const res = await env.win.fetch('/api/login', { method: 'GET' });
    const body = await res.text();
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('保留真实时页面仍读到真实 body', body === 'real-200-body', body);
    check('保留真实时日志记录真实响应体', !!hit && hit.payload.resBody === 'real-200-body', hit && hit.payload.resBody);
  }
  {
    // 超长 body 会被截断，避免把 storage 撑爆
    const big = 'x'.repeat(9000);
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ id: 'big', name: '大 body', mock: { mode: 'response', status: 200, headers: {}, body: big, delayMs: 0 } })]);
    await env.win.fetch('/api/login', { method: 'POST', body: big });
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('超长请求体被截断到 4096', hit.payload.reqBody.length === 4096, 'len=' + hit.payload.reqBody.length);
    check('超长响应体被截断到 4096', hit.payload.resBody.length === 4096, 'len=' + hit.payload.resBody.length);
  }
  {
    // XHR：请求体与响应体同样入日志
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ id: 'x1', name: 'XHR 采集', mock: { mode: 'response', status: 200, headers: { 'content-type': 'application/json' }, body: '{"xhr":true}', delayMs: 0 } })]);
    const xhr = new env.win.XMLHttpRequest();
    xhr.open('POST', '/api/login');
    const done = waitLoad(xhr);
    xhr.send('{"from":"xhr"}');
    await done;
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('XHR 日志带请求体', !!hit && hit.payload.reqBody === '{"from":"xhr"}', hit && hit.payload.reqBody);
    check('XHR 日志带响应体', !!hit && hit.payload.resBody === '{"xhr":true}', hit && hit.payload.resBody);
  }
  {
    // GET 没有请求体时不能塞入 undefined 之类的东西
    const env = makeEnv(() => Promise.resolve(new Response('real')));
    env.sendRules([rule({ id: 'g', name: 'GET', match: { method: 'GET', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: noBody }, mock: { mode: 'response', status: 200, headers: {}, body: '{}', delayMs: 0 } })]);
    await env.win.fetch('/api/login');
    const hit = env.posts.filter(p => p.type === 'hit').pop();
    check('无请求体时日志字段是空串', hit.payload.reqBody === '', JSON.stringify(hit.payload.reqBody));
  }

  let fail = 0;
  for (const r of results) {
    if (!r.ok) fail++;
    console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  → ' + (r.extra || '')));
  }
  console.log(fail === 0 ? '\nALL PASS (' + results.length + ')' : '\n' + fail + ' FAILED of ' + results.length);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => {
  console.error('测试运行异常：', e);
  process.exit(1);
});
