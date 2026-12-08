/* 弹窗诊断测试
 * 1) src/diag.js 纯函数：检查项、汇总、报告、规则判定
 * 2) popup.html 静态：诊断控件齐全、脚本顺序正确、manifest 有 scripting 权限
 * 3) 集成：用 DOM 桩运行真实 popup.js，点击「运行诊断」「判定」「复制报告」
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const results = [];
function check(name, ok, extra) {
  results.push({ name, ok: !!ok, extra: extra === undefined ? '' : String(extra) });
}

/* ---------------- 极简 DOM ---------------- */
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [],
    _listeners: {},
    className: '',
    style: {},
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    textContent: '',
    title: '',
    type: '',
    placeholder: '',
    parentNode: null,
    append() {
      for (const n of arguments) if (n) { el.children.push(n); n.parentNode = el; }
    },
    appendChild(n) { el.append(n); return n; },
    remove() {
      if (!el.parentNode) return;
      const i = el.parentNode.children.indexOf(el);
      if (i >= 0) el.parentNode.children.splice(i, 1);
    },
    select() {},
    addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
    fire(t, ev) { (el._listeners[t] || []).forEach(fn => fn(ev || { target: el })); },
    click() { el.fire('click'); }
  };
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) { html = String(v); if (html === '') el.children.length = 0; }
  });
  return el;
}

function textOf(node) {
  if (!node) return '';
  let s = node.textContent || '';
  for (const c of node.children || []) s += ' ' + textOf(c);
  return s;
}

/* ---------------- 1. diag.js 纯函数 ---------------- */
const D = require(path.join(ROOT, 'src/diag.js'));

const okInput = {
  tab: { id: 7, url: 'https://shop.test/page' },
  storage: { enabled: true, rulesTotal: 3, rulesActive: 2 },
  page: { injected: true, version: '1.6.0', enabled: true, ruleCount: 2, ready: true, readyAt: Date.now(), serviceWorker: false },
  bridge: { alive: true },
  hits: [{ ts: Date.now(), tabId: 7, method: 'POST', url: 'https://shop.test/api/login', kind: 'response', status: 200 }],
  error: null
};

const goodList = D.checks(okInput);
const goodSummary = D.summary(goodList);
check('全部正常时汇总为未发现问题', goodSummary.level === 'ok' && goodSummary.text === '未发现问题', goodSummary.text);
check('正常时没有 bad/warn 项', goodList.every(i => i.level === 'ok'), JSON.stringify(goodList.map(i => i.level)));

function has(list, level, kw) {
  return list.some(i => i.level === level && String(i.title).indexOf(kw) !== -1);
}

/* 受限页面 */
const restricted = D.checks({ tab: { id: 1, url: 'chrome://extensions/' }, storage: {}, page: null, bridge: null, hits: [] });
check('受限页面直接判为问题并停止', restricted.length === 1 && restricted[0].level === 'bad', JSON.stringify(restricted));
check('受限页面写明具体来源', /Chrome 内部页面/.test(restricted[0].detail));

/* 注入失败 */
const injectFail = D.checks({
  tab: { id: 2, url: 'https://a.test/' },
  storage: { enabled: true, rulesTotal: 1, rulesActive: 1 },
  page: null, bridge: { alive: false }, hits: [], error: 'Cannot access contents of the page'
});
check('注入失败判为问题', injectFail[0].level === 'bad' && /注入页面世界失败/.test(injectFail[0].title));
check('注入失败带浏览器原始错误', /Cannot access contents of the page/.test(injectFail[0].detail));

/* 没有 __REQ_MOCKER__ */
const noApi = D.checks({ tab: { id: 3, url: 'https://a.test/' }, storage: { enabled: true, rulesTotal: 1, rulesActive: 1 }, page: { injected: false }, bridge: { alive: true }, hits: [] });
check('页面没有运行时判为问题', noApi[0].level === 'bad' && /__REQ_MOCKER__/.test(noApi[0].title));
check('非 file 页面给出刷新提示', /刷新/.test(noApi[0].detail));

const fileApi = D.checks({ tab: { id: 3, url: 'file:///tmp/demo.html' }, storage: { enabled: true, rulesTotal: 1, rulesActive: 1 }, page: { injected: false }, bridge: { alive: true }, hits: [] });
check('file 页面给出「允许访问文件网址」提示', /允许访问文件网址/.test(fileApi[0].detail), fileApi[0].detail);

/* 未就绪 / 数量不一致 / 暂停 */
const notReady = D.checks(Object.assign({}, okInput, { page: Object.assign({}, okInput.page, { ready: false }), hits: [] }));
check('页面未就绪判为问题', has(notReady, 'bad', '页面还没拿到规则'));
check('未就绪提示刷新', /刷新标签页/.test(notReady.find(i => /还没拿到规则/.test(i.title)).detail));

const mismatch = D.checks(Object.assign({}, okInput, { page: Object.assign({}, okInput.page, { ruleCount: 5 }) }));
check('页面规则数与存储不一致给出注意项', has(mismatch, 'warn', '规则数与已启用规则不一致'));

const paused = D.checks(Object.assign({}, okInput, { storage: Object.assign({}, okInput.storage, { enabled: false }) }));
check('全局暂停给出注意项', has(paused, 'warn', '全局开关'));

const noneActive = D.checks(Object.assign({}, okInput, { storage: { enabled: true, rulesTotal: 2, rulesActive: 0 } }));
check('没有启用规则给出注意项', has(noneActive, 'warn', '没有启用中的规则'));

const noBridge = D.checks(Object.assign({}, okInput, { bridge: { alive: false } }));
check('桥接无响应给出注意项', has(noBridge, 'warn', '桥接脚本没有响应'));

const swPage = D.checks(Object.assign({}, okInput, { page: Object.assign({}, okInput.page, { serviceWorker: true }) }));
check('Service Worker 接管给出提示', has(swPage, 'warn', 'Service Worker'));

const noHit = D.checks(Object.assign({}, okInput, { hits: [] }));
check('无命中记录时引导用「判定目标请求」', has(noHit, 'warn', '还没有命中记录'));

const hitItem = goodList.find(i => /最近拦截/.test(i.title));
check('命中项写明时间/方法/URL/方式', hitItem && /POST/.test(hitItem.detail) && /返回 mock/.test(hitItem.detail));

/* mockSummary */
check('直接返回摘要', D.mockSummary({ status: 200 }) === '直接返回 200');
check('透传+状态码过滤摘要', /400-599/.test(D.mockSummary({ passthrough: true, replaceOn: { enabled: true, statuses: '400-599' }, status: 200 })));
check('透传无条件摘要', /总是替换成 200/.test(D.mockSummary({ passthrough: true, replaceOn: { enabled: false, statuses: '400-599' }, status: 200 })));
check('只改请求摘要', /只改写请求/.test(D.mockSummary({ mode: 'request', status: 200 })));
check('改请求+响应摘要', /改写请求 \+ 直接返回 200/.test(D.mockSummary({ mode: 'both', status: 200 })));

/* verdict */
const vNoApi = D.verdict({ injected: false });
check('无运行时判定为问题', vNoApi.level === 'bad' && /没有响应/.test(vNoApi.title));

const vHit = D.verdict({ injected: true, matched: { id: 'r1', name: '登录规则', mock: { status: 200 } }, rules: [] });
check('命中时标题带规则名', /登录规则/.test(vHit.title) && vHit.level === 'ok');
check('命中时说明处理方式', /直接返回 200/.test(vHit.lines[0].detail));

const vMiss = D.verdict({
  injected: true, matched: null,
  rules: [
    { name: 'A', pass: false, reason: '方法不匹配：规则是 POST，请求是 GET' },
    { name: 'B', pass: false, pending: true, reason: '请求体条件待判定' }
  ]
});
check('未命中时逐条列出原因', vMiss.level === 'warn' && vMiss.lines.length === 2);
check('未命中保留 matcher 原始原因', /方法不匹配/.test(vMiss.lines[0].detail));
check('待判定原因标为 warn', vMiss.lines[1].level === 'warn');

const vEmpty = D.verdict({ injected: true, matched: null, rules: [] });
check('页面内无规则时给出提示', /没有下发/.test(vEmpty.lines[0].detail));

/* report */
const rep = D.report(Object.assign({}, okInput, { verdict: vHit }), goodList);
check('报告含标题与结论', /Request Mocker 诊断报告/.test(rep) && /结论：未发现问题/.test(rep));
check('报告含页面地址', /https:\/\/shop\.test\/page/.test(rep));
check('报告含每条检查项标记', /\[正常\]/.test(rep));
check('报告含目标请求判定', /目标请求判定：命中规则「登录规则」/.test(rep));
check('报告带 Network 面板说明', /Network 面板/.test(rep));
const repBad = D.report(Object.assign({}, injectFail, {}), injectFail);
check('有问题的报告用 [问题] 标记', /\[问题\]/.test(repBad));

/* ---------------- 2. popup.html / manifest 静态校验 ---------------- */
const html = fs.readFileSync(path.join(ROOT, 'src/popup.html'), 'utf8');
const ids = [];
html.replace(/<([a-zA-Z]+)([^>]*)>/g, (m, tag, attrs) => {
  const hit = /id="([^"]+)"/.exec(attrs);
  if (hit) ids.push({ id: hit[1], hidden: /\shidden(\s|$)/.test(attrs), tag });
  return m;
});
for (const need of ['diagBtn', 'diagView', 'diagTitle', 'diagItems', 'diagRun', 'diagCopy', 'diagMethod', 'diagUrl', 'diagBody', 'diagVerdict', 'diagClose', 'diagAgain']) {
  check('popup.html 含 #' + need, ids.some(i => i.id === need));
}
const scripts = [];
html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => { scripts.push(src); return m; });
check('脚本顺序 matcher → diag → popup', JSON.stringify(scripts) === JSON.stringify(['matcher.js', 'diag.js', 'popup.js']), JSON.stringify(scripts));

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
check('manifest 有 scripting 权限', manifest.permissions.includes('scripting'), JSON.stringify(manifest.permissions));
check('manifest 有 clipboardWrite 权限', manifest.permissions.includes('clipboardWrite'));
check('manifest 版本已升级', manifest.version === '1.6.0', manifest.version);

/* 运行时上报的版本必须与 manifest 一致，否则诊断里显示的版本会误导 */
const injectSrc = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
const matcherSrc = fs.readFileSync(path.join(ROOT, 'src/matcher.js'), 'utf8');
const injectVer = /version:\s*'([\d.]+)'/.exec(injectSrc);
const matcherVer = /var VERSION = '([\d.]+)'/.exec(matcherSrc);
check('inject 运行时版本与 manifest 一致', !!injectVer && injectVer[1] === manifest.version, injectVer && injectVer[1]);
check('matcher 版本与 manifest 一致', !!matcherVer && matcherVer[1] === manifest.version, matcherVer && matcherVer[1]);

/* ---------------- 3. 集成：运行真实 popup.js ---------------- */
(async () => {
  const elements = {};
  for (const it of ids) {
    const el = makeEl(it.tag);
    el.id = it.id;
    el.hidden = it.hidden;
    elements[it.id] = el;
  }
  const body = makeEl('body');
  const document = {
    body,
    getElementById: id => elements[id] || null,
    createElement: makeEl,
    execCommand: () => false
  };

  const storage = {
    rm_rules: [
      { id: 'r1', name: '登录规则', enabled: true, match: { method: 'POST', url: '*/api/login*' }, mock: { status: 200 }, hitCount: 1 },
      { id: 'r2', name: '关闭的规则', enabled: false, match: { method: 'GET', url: '*/x*' }, mock: { status: 200 }, hitCount: 0 }
    ],
    rm_settings: { enabled: true, logHits: true },
    rm_hits: [{ ts: Date.now(), ruleId: 'r1', tabId: 7, method: 'POST', url: 'https://shop.test/api/login', kind: 'response', status: 200 }]
  };
  newFunction();

  let copied = '';
  let execCalls = [];
  let sentMessages = [];
  const chrome = {
    storage: {
      local: {
        get: keys => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) if (k in storage) out[k] = storage[k];
          return Promise.resolve(out);
        },
        set: async obj => Object.assign(storage, obj)
      },
      onChanged: { addListener() {} }
    },
    tabs: {
      query: async () => [{ id: 7, url: 'https://shop.test/page' }],
      sendMessage: async (id, msg) => {
        sentMessages.push(msg);
        return { ok: true };
      },
      create: async () => {}
    },
    runtime: {
      sendMessage: async () => {},
      getURL: p => 'chrome-extension://rm/' + p
    },
    scripting: {
      executeScript: async opts => {
        execCalls.push(opts);
        if (opts.args) {
          return [{ result: { injected: true, matched: { id: 'r1', name: '登录规则', mock: { status: 200, passthrough: true, replaceOn: { enabled: true, statuses: '400-599' } } }, rules: [] } }];
        }
        return [{ result: { injected: true, version: '1.6.0', enabled: true, ruleCount: 1, ready: true, readyAt: Date.now(), serviceWorker: false } }];
      }
    }
  };

  const sandbox = {
    document,
    chrome,
    navigator: { clipboard: { writeText: async t => { copied = t; } } },
    setTimeout,
    console,
    Promise,
    JSON,
    URL
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ['matcher.js', 'diag.js', 'popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'), sandbox, { filename: f });
  }
  const flush = () => new Promise(r => setTimeout(r, 5));

  await flush();
  check('弹窗加载后渲染规则列表', elements.ruleList.children.length === 2, elements.ruleList.children.length);
  check('初始为列表视图', elements.diagView.hidden === true && elements.listView.hidden === false);

  /* 运行诊断 */
  elements.diagBtn.click();
  await flush();
  check('点击诊断后切到诊断视图', elements.diagView.hidden === false && elements.listView.hidden === true);
  check('诊断项已渲染', elements.diagItems.children.length >= 4, elements.diagItems.children.length);
  check('诊断标题给出结论', /未发现问题|需要注意|问题/.test(elements.diagTitle.textContent), elements.diagTitle.textContent);
  check('诊断先读页面世界', execCalls.length === 1 && execCalls[0].world === 'MAIN' && !execCalls[0].args, JSON.stringify(execCalls[0] && Object.keys(execCalls[0])));
  check('诊断 ping 了桥接脚本', sentMessages.some(m => m.type === 'ping'));
  check('诊断预填最近命中的 URL', elements.diagUrl.value === 'https://shop.test/api/login', elements.diagUrl.value);
  check('诊断预填最近命中的方法', elements.diagMethod.value === 'POST', elements.diagMethod.value);

  /* 判定目标请求 */
  elements.diagRun.click();
  await flush();
  const verdictEl = elements.diagVerdict;
  check('判定调用 explain 并带参数', execCalls.length === 2 && Array.isArray(execCalls[1].args) && execCalls[1].args[0] === 'https://shop.test/api/login');
  check('判定结果渲染到弹窗', verdictEl.children.length >= 2, verdictEl.children.length);
  check('判定标题显示命中规则', /命中规则「登录规则」/.test(textOf(verdictEl)), textOf(verdictEl).slice(0, 80));
  check('判定显示状态码过滤方式', /400-599/.test(textOf(verdictEl)), textOf(verdictEl).slice(0, 120));

  /* 复制报告 */
  elements.diagCopy.click();
  await flush();
  check('复制报告写入剪贴板', copied.indexOf('Request Mocker 诊断报告') === 0, copied.slice(0, 40));
  check('复制的报告含判定段落', /目标请求判定：命中规则「登录规则」/.test(copied));
  check('复制的报告含检查项', /\[正常\]/.test(copied));

  /* 返回列表 */
  elements.diagClose.click();
  await flush();
  check('返回后回到列表视图', elements.diagView.hidden === true && elements.listView.hidden === false);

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

function newFunction() {}
