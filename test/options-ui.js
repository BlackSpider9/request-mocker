/* options 页面表单逻辑测试：用极简 DOM 桩运行真实的 options.js
 * 覆盖：query 条件行的读写、校验报错、请求体条件、老规则兼容、保存后的规则结构
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.join(__dirname, '..');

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
    files: [],
    parentNode: null,
    _detached: false,
    append() {
      for (const n of arguments) {
        if (!n) continue;
        el.children.push(n);
        n.parentNode = el;
        if (n._detachTree && !el._detached) n._detachTree(false);  // 挂回文档的子树重新可达
        else if (n._detachTree) n._detachTree(true);
      }
    },
    appendChild(n) { el.append(n); return n; },
    remove() {
      if (!el.parentNode) return;
      const i = el.parentNode.children.indexOf(el);
      if (i >= 0) el.parentNode.children.splice(i, 1);
      el._detachTree(true);
    },
    _detachTree(flag) { el._detached = flag; for (const c of el.children) c._detachTree(flag); },
    addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
    fire(t, ev) { (el._listeners[t] || []).forEach(fn => fn(ev || { target: el })); },
    click() { el.fire('click'); },
    querySelector(sel) { return findAll(el, sel)[0] || null; },
    querySelectorAll(sel) { return findAll(el, sel); }
  };
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) {
      html = String(v);
      if (html === '') { el.children.forEach(c => c._detachTree(true)); el.children.length = 0; }
    }
  });
  return el;
}

function matches(el, sel) {
  const cls = sel.split(',').map(s => s.trim().replace(/^\./, ''));
  return cls.some(c => String(el.className).split(/\s+/).indexOf(c) !== -1);
}
function findAll(root, sel) {
  const out = [];
  (function walk(node) {
    for (const child of node.children || []) {
      if (matches(child, sel)) out.push(child);
      walk(child);
    }
  })(root);
  return out;
}

/* 从 options.html 里抽出所有带 id 的元素 */
function buildRegistry() {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'options.html'), 'utf8');
  const registry = {};
  const re = /<(\w+)([^>]*\bid="([^"]+)"[^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1];
    const attrs = m[2];
    const id = m[3];
    const el = makeEl(tag);
    const val = /value="([^"]*)"/.exec(attrs);
    if (val) el.value = val[1];
    if (/\bchecked\b/.test(attrs)) el.checked = true;
    if (/\bhidden\b/.test(attrs)) el.hidden = true;
    if (/type="(checkbox|number|file|text)"/.test(attrs)) el.type = RegExp.$1;
    registry[id] = el;
  }
  return registry;
}

const registry = buildRegistry();
const stored = {};
const chromeStub = {
  storage: {
    local: {
      async get(keys) {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach(k => { if (k in stored) out[k] = stored[k]; });
        return out;
      },
      async set(obj) { Object.assign(stored, obj); }
    },
    onChanged: { addListener() {} }
  },
  runtime: { async sendMessage() { return {}; }, getURL: p => p }
};

const sandbox = {
  console, setTimeout, clearTimeout, Promise, JSON, Math, Date, RegExp, URL,
  Blob: class Blob { constructor(parts) { this.parts = parts; } },
  URLSearchParams, TextDecoder, TextEncoder, FormData, Request, Response, Headers,
  confirm: () => true,
  alert: () => {},
  location: { hash: '' },
  document: {
    // 真实浏览器里，脱离文档的节点 getElementById 取不到；桩里保持一致，才能测出这类 bug
    getElementById: id => { const el = registry[id]; return el && !el._detached ? el : null; },
    createElement: tag => makeEl(tag)
  },
  chrome: chromeStub
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'matcher.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'options.js'), 'utf8'), sandbox);

const results = [];
const check = (name, cond, extra) => results.push({ name, ok: !!cond, extra });
const $ = id => registry[id];
const get = fn => sandbox[fn];
const run = code => vm.runInContext(code, sandbox);

(async () => {
  await new Promise(r => setTimeout(r, 20));

  check('matcher 在页面里可用', !!sandbox.__RM_MATCHER__);
  check('初始化进入新建态', get('emptyRule') && $('queryRows').children.length === 0 && $('fName').value === '');

  /* query 条件行 */
  get('addQueryRow')({ key: 'id', op: 'regex', value: '^\\d+$', ignoreCase: false });
  get('addQueryRow')({ key: 'debug', op: 'exists', value: 'x', ignoreCase: false });
  check('添加两行条件', $('queryRows').children.length === 2);
  check('exists 行禁用值输入', $('queryRows').children[1].querySelector('.q-val').disabled === true);

  let qs = get('collectQuery')();
  check('collectQuery 读取 key/op/value', qs.length === 2 && qs[0].key === 'id' && qs[0].op === 'regex' && qs[0].value === '^\\d+$', JSON.stringify(qs));
  check('exists 行 value 清空', qs[1].key === 'debug' && qs[1].value === '' , JSON.stringify(qs[1]));

  /* 校验：缺参数名 */
  get('addQueryRow')({ key: '', op: 'equals', value: 'x' });
  let err = null;
  try { get('collectQuery')(); } catch (e) { err = e.message; }
  check('缺参数名时报错', !!err && err.includes('缺少参数名'), err);
  $('queryRows').children[$('queryRows').children.length - 1].remove();

  /* 校验：非法 query 正则 */
  get('addQueryRow')({ key: 'a', op: 'regex', value: '(' });
  err = null;
  try { get('collectQuery')(); } catch (e) { err = e.message; }
  check('非法 query 正则报错', !!err && err.includes('Query 正则无效'), err);
  $('queryRows').children[$('queryRows').children.length - 1].remove();

  /* 完整表单 → readForm */
  $('fName').value = 'id 为数字';
  $('fMethod').value = 'GET';
  $('fUrl').value = '*/api/user/profile*';
  $('fMatchType').value = 'wildcard';
  $('fQueryLogic').value = 'or';
  $('fBodyEnabled').checked = true;
  $('fBodyMatchType').value = 'regex';
  $('fBodyPattern').value = '"role"\\s*:\\s*"admin"';
  $('fBodyPath').value = 'user.role';
  $('fBodyIgnoreCase').checked = true;
  $('fStatus').value = '200';
  $('fHeaders').value = '{"content-type":"application/json"}';
  $('fBody').value = '{"ok":true}';
  $('fReqHeaders').value = '';
  $('fReqBody').value = '';
  $('fEnabled').checked = true;

  const rule = get('readForm')();
  check('readForm 产出 query', rule.match.query.length === 2 && rule.match.query[0].key === 'id', JSON.stringify(rule.match.query));
  check('readForm 产出 queryLogic=or', rule.match.queryLogic === 'or');
  check('readForm 产出 body 条件', rule.match.body.enabled === true && rule.match.body.path === 'user.role' && rule.match.body.ignoreCase === true, JSON.stringify(rule.match.body));
  check('readForm 保留 mock 字段', rule.mock.status === 200 && typeof rule.mock.headers === 'object' && rule.mock.body === '{"ok":true}', JSON.stringify(rule.mock));

  /* 校验：开启请求体但模式为空 / 正则非法 */
  $('fBodyPattern').value = '';
  err = null;
  try { get('readForm')(); } catch (e) { err = e.message; }
  check('请求体模式为空时报错', !!err && err.includes('必须填写模式'), err);

  $('fBodyPattern').value = '(';
  err = null;
  try { get('readForm')(); } catch (e) { err = e.message; }
  check('请求体正则非法时报错', !!err && err.includes('请求体正则'), err);

  $('fBodyEnabled').checked = false;
  const ruleNoBody = get('readForm')();
  check('关闭请求体条件后 enabled=false', ruleNoBody.match.body.enabled === false);

  /* 保存流程 */
  $('saveBtn').click();
  await new Promise(r => setTimeout(r, 40));
  const saved = stored['rm_rules'] || [];
  check('保存写入 storage', saved.length === 1 && saved[0].name === 'id 为数字', JSON.stringify(saved.map(r => r.name)));
  check('保存结构含 match.query/body', !!(saved[0] && saved[0].match.query && saved[0].match.body));

  /* 老规则兼容（v1.0 结构：没有 query/body 字段） */
  const legacy = {
    id: 'legacy-1', name: '老规则', enabled: true,
    match: { method: 'POST', url: '*/api/login*', matchType: 'wildcard' },
    mock: { mode: 'response', status: 200, delayMs: 300, headers: { 'content-type': 'application/json' }, body: '{"code":0}', requestHeaders: '', requestBody: '', passthrough: false },
    hitCount: 5
  };
  let legacyOk = true;
  try {
    run('state.rules = ' + JSON.stringify([legacy]));
    get('fillForm')(legacy);
  } catch (e) { legacyOk = false; }
  check('老规则可以载入编辑器', legacyOk);
  check('老规则无条件下 queryRows 为空', $('queryRows').children.length === 0);
  check('老规则请求体面板默认关闭', $('fBodyEnabled').checked === false && $('bodyPanel').hidden === true);
  const back = get('readForm')();
  check('老规则回写不变', back.match.method === 'POST' && back.match.url === '*/api/login*' && back.mock.delayMs === 300 && back.hitCount === 5, JSON.stringify(back.match) + ' hit=' + back.hitCount);

  /* 透传 + 真实状态码过滤 */
  $('fPassthrough').checked = true;
  $('fPassthrough').fire('change');
  check('勾选透传后展开状态码面板', $('passthroughPanel').hidden === false);

  $('fReplaceOnEnabled').checked = true;
  $('fReplaceStatuses').value = '400,500-599';
  const ptRule = get('readForm')();
  check('readForm 产出 replaceOn', ptRule.mock.passthrough === true && ptRule.mock.replaceOn.enabled === true && ptRule.mock.replaceOn.statuses === '400,500-599', JSON.stringify(ptRule.mock.replaceOn));

  $('fReplaceStatuses').value = 'abc';
  err = null;
  try { get('readForm')(); } catch (e) { err = e.message; }
  check('状态码写法非法时报错', !!err && err.includes('状态码写法无效'), err);

  $('fReplaceStatuses').value = '';
  const ptNoRange = get('readForm')();
  check('留空状态码 = 总是替换（enabled 仍为 true）', ptNoRange.mock.replaceOn.enabled === true && ptNoRange.mock.replaceOn.statuses === '');

  $('fReplaceOnEnabled').checked = false;
  $('fPassthrough').checked = false;
  $('fPassthrough').fire('change');
  check('取消透传后收起面板', $('passthroughPanel').hidden === true);
  check('取消过滤后 enabled=false', get('readForm')().mock.replaceOn.enabled === false);

  /* 条件摘要包含透传标记 */
  const ptForChips = {
    id: 'pt2', name: '透传规则', enabled: true,
    match: { method: '*', url: '*/api/x*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false } },
    mock: { mode: 'response', passthrough: true, replaceOn: { enabled: true, statuses: '400-599' }, status: 200, headers: {}, body: '{}', delayMs: 0, requestHeaders: '', requestBody: '' },
    hitCount: 0
  };
  const chips = sandbox.__RM_MATCHER__.describe(ptForChips);
  check('摘要显示透传 + 状态码范围', chips.join('|').includes('透传') && chips.join('|').includes('400-599'), JSON.stringify(chips));

  /* 列表渲染（含条件摘要）不抛错 */
  let listOk = true;
  try {
    run('state.rules = ' + JSON.stringify([ruleNoBody, legacy]));
    get('renderList')();
  } catch (e) { listOk = false; }
  check('规则列表渲染带条件摘要', listOk && $('listHint').textContent.includes('条规则'));

  /* 导入归一化 */
  const M = sandbox.__RM_MATCHER__;
  const norm = M.normalize({ name: 'x', match: { method: 'POST', url: '/a' }, mock: {} });
  check('normalize 补齐 query/body/默认值', Array.isArray(norm.match.query) && norm.match.query.length === 0 && norm.match.body.enabled === false && norm.match.queryLogic === 'and');
  const norm2 = M.normalize({ match: { url: '/a', query: [{ key: 'id', op: '存在', value: '1' }], body: { enabled: true, matchType: 'xxx', pattern: 'p' } }, mock: {} });
  check('normalize 修正非法 op 与 matchType', norm2.match.query[0].op === 'equals' && norm2.match.body.matchType === 'regex', JSON.stringify(norm2.match));

  /* ---------------- 控制台布局：单列 / 折叠详情 / 日志页签 ---------------- */
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'options.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui.css'), 'utf8');
  check('不再是左右两栏结构', !/class="cols"/.test(htmlSrc) && !/\.cols\s*\{/.test(cssSrc), '残留 .cols');
  check('顶栏有「规则 / 命中日志」两个页签', /id="tabRules"/.test(htmlSrc) && /id="tabLogs"/.test(htmlSrc));
  check('两个页签各有独立面板', /id="panelRules"/.test(htmlSrc) && /id="panelLogs"/.test(htmlSrc));
  check('清空日志按钮在日志页签内', /id="clearLogBtn"/.test(htmlSrc));
  check('编辑器有收起按钮', /id="collapseBtn"/.test(htmlSrc));
  check('编辑器默认停放在隐藏的 editorHost', $('editorHost').hidden === true && $('editorHost').children.includes($('editorCard')));

  /* 折叠：默认全部收起 */
  const M2 = sandbox.__RM_MATCHER__;
  const ruleX = M2.normalize({ id: 'rx', name: '规则X', match: { method: 'GET', url: '*/a*' }, mock: { status: 200 } });
  const ruleY = M2.normalize({ id: 'ry', name: '规则Y', match: { method: 'POST', url: '*/b*' }, mock: { status: 200 } });
  run('state.rules = ' + JSON.stringify([ruleX, ruleY]));
  run('state.expandedId = null');
  run('state.draftRule = null');
  get('renderList')();
  let items = $('ruleList').children;
  check('规则默认全部折叠', items.length === 2 && items.every(it => it.children[1].hidden === true), String(items.length));
  check('折叠状态下详情里没有编辑器', items.every(it => it.children[1].children.indexOf($('editorCard')) === -1));
  check('折叠时编辑器留在 editorHost', $('editorHost').children.includes($('editorCard')));
  check('折叠态带 ▸ 标记', items[0].children[0].children[0].textContent === '▸', items[0].children[0].children[0].textContent);

  /* 展开一条：编辑器挂到该规则内部 */
  get('openRule')('rx');
  items = $('ruleList').children;
  check('点击后该条展开', items[0].children[1].hidden === false && items[0].className.includes('open'));
  check('编辑器被挂进展开的规则里', items[0].children[1].children.includes($('editorCard')));
  check('同时只有一条展开', items[1].children[1].hidden === true);
  check('展开后填入该规则内容', $('fUrl').value === '*/a*' && $('editorTitle').textContent === '编辑规则', $('fUrl').value);
  check('展开态带 ▾ 标记', items[0].children[0].children[0].textContent === '▾');

  /* 再点一次收起 */
  get('toggleRule')('rx');
  items = $('ruleList').children;
  check('再点一次收起', items[0].children[1].hidden === true);
  check('收起后编辑器回到 editorHost', $('editorHost').children.includes($('editorCard')) && $('editorHost').hidden === true);
  check('收起后清空编辑态', run('state.editingId') === null && run('state.expandedId') === null);

  /* 点击另一条时自动切换 */
  get('openRule')('rx');
  get('toggleRule')('ry');
  items = $('ruleList').children;
  check('展开另一条时前一条收起', items[0].children[1].hidden === true && items[1].children[1].hidden === false);
  check('切换后表单换成新规则', $('fUrl').value === '*/b*');

  /* 新建走草稿条目，不污染已保存规则 */
  const beforeCount = run('state.rules.length');
  get('startNew')();
  items = $('ruleList').children;
  check('新建时列表顶部出现草稿条目', items[0].className.includes('draft') && items[0].children[1].hidden === false);
  check('草稿条目标题写明未保存', items[0].children[0].children[1].innerHTML.includes('未保存的新规则'));
  check('草稿不写入已保存规则', run('state.rules.length') === beforeCount);

  /* 回归：新建时必须有可填写的表单（编辑器节点曾被 innerHTML 清空摘出文档，导致只剩空条目） */
  const editorCardEl = registry.editorCard;
  check('新建后草稿详情里挂着编辑器', items[0].children[1].hidden === false
    && items[0].children[1].children.includes(editorCardEl), '详情子节点数=' + items[0].children[1].children.length);
  check('新建后编辑器仍可达（getElementById 不是 null）', sandbox.document.getElementById('editorCard') === editorCardEl);
  check('新建后表单可填写', $('fUrl').value === '' && $('editorTitle').textContent === '新建规则');

  /* 反复渲染不应把编辑器弄丢 */
  for (let i = 0; i < 3; i++) get('renderList')();
  check('反复渲染后编辑器仍可取到', sandbox.document.getElementById('editorCard') === editorCardEl);
  check('反复渲染后编辑器仍在展开的草稿里', $('ruleList').children[0].children[1].children.includes(editorCardEl));

  /* 新建后再展开已有规则：编辑器要跟着过去 */
  get('openRule')('rx');
  check('新建后再展开已有规则，编辑器仍显示', $('ruleList').children[0].children[1].children.includes(editorCardEl)
    && sandbox.document.getElementById('editorCard') === editorCardEl);

  /* 保存新建的规则后，编辑器留在新规则内部 */
  get('startNew')();
  $('fUrl').value = '*/api/new-one*';
  $('fName').value = '新规则一';
  $('saveBtn').click();
  await new Promise(r => setTimeout(r, 40));
  const savedNew = (stored['rm_rules'] || []).find(r => r.match && r.match.url === '*/api/new-one*');
  check('新建的规则已落库', !!savedNew, JSON.stringify((stored['rm_rules'] || []).map(r => r.match.url)));
  check('保存后编辑器留在新规则详情里', $('ruleList').children[0].children[1].children.includes(editorCardEl)
    && $('ruleList').children[0].children[1].hidden === false);
  check('保存后标题切到编辑规则', $('editorTitle').textContent === '编辑规则');

  /* 页签切换 */
  get('setTab')('logs');
  check('切到命中日志页签', $('panelLogs').hidden === false && $('panelRules').hidden === true);
  check('日志页签高亮、规则页签取消高亮', $('tabLogs').className.includes('active') && !$('tabRules').className.includes('active'));
  get('setTab')('rules');
  check('切回规则页签', $('panelRules').hidden === false && $('panelLogs').hidden === true);

  /* 终端日志渲染 */
  check('hidden 属性有全局兜底（页签角标/面板能藏住）', /\[hidden\]\s*\{\s*display:\s*none !important/.test(cssSrc));
  check('日志区黑底绿字', /\.term-body\s*\{[^}]*background:\s*#050806/.test(cssSrc) && /\.log-line\s*\{[^}]*color:\s*#4ade80/.test(cssSrc));
  run('state.hits = ' + JSON.stringify([
    { ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'GET', url: 'https://shop.test/api/user?id=1', kind: 'response', status: 200, ruleName: '规则X', conds: ['query id=1'] },
    { ts: Date.UTC(2026, 0, 2, 3, 4, 6), method: 'POST', url: 'https://shop.test/api/flaky', kind: 'passthrough', status: 500, ruleName: '兜底规则', conds: [] }
  ]));
  get('renderLog')();
  const logBox = $('logBox');
  const logRows = logBox.children;
  const logHtml = logRows.map(it => it.children[0].innerHTML).join('');
  check('日志渲染成终端行', logBox.className === 'term-lines' && logRows.length === 2, String(logRows.length));
  check('日志行含时间/方法/状态/URL/规则', ['l-time', 'l-method', 'l-status', 'l-url', 'l-rule'].every(c => logHtml.includes(c)));
  check('2xx 用绿色状态类', logHtml.includes('s2'));
  check('5xx 用红色状态类', logHtml.includes('s5'));
  check('保留真实类型单独标记', logHtml.includes('k-pass') && logHtml.includes('保留真实'));
  check('命中条件带在日志行里', logHtml.includes('query id=1'));

  /* 表头 */
  check('有命中时显示表头', $('logHead').hidden === false);
  check('表头七列齐全', ['#', '时间', '方法', '类型', '状态', 'URL', '规则'].every(t => htmlSrc.includes('<span>' + t + '</span>')), '表头缺列');
  check('表头与日志行共用同一套列宽', (function () {
    const line = /\.log-line\s*\{[^}]*grid-template-columns:\s*([^;]+);/.exec(cssSrc);
    const head = /\.log-head\s*\{[^}]*grid-template-columns:\s*([^;]+);/.exec(cssSrc);
    return !!(line && head && line[1].trim() === head[1].trim());
  })(), '列宽不一致会错位');
  check('窄屏下表头也隐藏时间与规则列', /\.log-line, \.log-head \{ grid-template-columns/.test(cssSrc));

  /* 长内容：行内截断，点击展开看完整信息 */
  const longUrl = 'https://shop.test/api/user/profile?with=a-very-long-query-string&sign=' + 'x'.repeat(90);
  run('state.hits = ' + JSON.stringify([
    { ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'GET', url: longUrl, kind: 'response', status: 200, ruleId: 'rule-long', ruleName: '长 URL 很长的规则名称用来测试截断', conds: ['query id=1', 'body role=admin'] }
  ]));
  get('renderLog')();
  const item = $('logBox').children[0];
  const rowEl = item.children[0];
  const detailEl = item.children[1];
  check('详情默认收起', detailEl.hidden === true && !item.className.includes('open'));
  check('详情区存在且是独立节点', !!detailEl && detailEl.className === 'log-detail');
  rowEl.fire('click');
  check('点击行展开详情', detailEl.hidden === false && item.className.includes('open'));
  const detailDecoded = detailEl.innerHTML.replace(/&amp;/g, '&');   // & 在 HTML 里会被转义，解码后再比对
  check('详情里是完整 URL（不被省略号截断）', detailDecoded.includes(longUrl), detailDecoded.slice(0, 120));
  check('超长参数在 URL 与查询参数两处都完整', (detailDecoded.match(/x{90}/g) || []).length === 2, 'count=' + (detailDecoded.match(/x{90}/g) || []).length);
  check('详情里带规则 ID', detailEl.innerHTML.includes('rule-long'));
  check('详情里带全部命中条件', detailEl.innerHTML.includes('query id=1') && detailEl.innerHTML.includes('body role=admin'));
  check('详情里带完整日期时间', /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(detailEl.innerHTML));
  check('展开区长文本可折行', /\.log-detail \.d-v\s*\{[^}]*overflow-wrap:\s*anywhere/.test(cssSrc));
  rowEl.fire('click');
  check('再点一次收起详情', detailEl.hidden === true && !item.className.includes('open'));

  /* 多行时各自独立展开 */
  run('state.hits = ' + JSON.stringify([
    { ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'GET', url: 'https://a.test/1', kind: 'response', status: 200, ruleName: 'A', conds: [] },
    { ts: Date.UTC(2026, 0, 2, 3, 4, 6), method: 'POST', url: 'https://a.test/2', kind: 'response', status: 201, ruleName: 'B', conds: [] }
  ]));
  get('renderLog')();
  const two = $('logBox').children;
  two[1].children[0].fire('click');
  check('只展开被点击的那一行', two[1].children[1].hidden === false && two[0].children[1].hidden === true);
  check('行内无截断时仍显示序号', two[0].children[0].innerHTML.includes('l-idx'));

  /* 页签角标 */
  check('日志条数显示在页签角标', $('tabLogCount').textContent === '2' && $('tabLogCount').hidden === false, $('tabLogCount').textContent);

  run('state.hits = []');
  get('renderLog')();
  check('无命中时为终端空态', $('logBox').className === 'term-empty' && $('logBox').textContent.includes('暂无命中记录'));
  check('无命中时隐藏表头', $('logHead').hidden === true);
  check('空态不残留日志行', $('logBox').children.length === 0);
  check('无命中时角标隐藏', $('tabLogCount').hidden === true);

  /* ---------------- 规则行：名称 + 删除图标 ---------------- */
  const ruleNamed = M2.normalize({ id: 'rn', name: '登录接口 mock', match: { method: 'POST', url: '*/api/login*' }, mock: { status: 200 } });
  const ruleUnnamed = M2.normalize({ id: 'ru', name: '', match: { method: 'GET', url: '*/api/x*' }, mock: { status: 200 } });
  run('state.rules = ' + JSON.stringify([ruleNamed, ruleUnnamed]));
  run('state.expandedId = null');
  run('state.draftRule = null');
  get('renderList')();
  const namedHead = $('ruleList').children[0].children[0];
  const unnamedHead = $('ruleList').children[1].children[0];
  const namedHtml = namedHead.children[1].innerHTML;
  const unnamedHtml = unnamedHead.children[1].innerHTML;
  check('规则行显示规则名称（独立 rule-name 元素）', namedHtml.includes('rule-name') && namedHtml.includes('登录接口 mock'), namedHtml);
  check('规则名称不再是裸 span', !/<span>登录接口 mock<\/span>/.test(namedHtml), namedHtml);
  check('没有名称时兜底显示未命名规则', unnamedHtml.includes('未命名规则') && unnamedHtml.includes('unnamed'), unnamedHtml);
  check('名称为空时用弱化样式区分', /\.rule-name\.unnamed\s*\{[^}]*color:\s*var\(--muted\)/.test(cssSrc));
  check('规则上有删除图标', namedHead.children.some(c => String(c.className).indexOf('icon-btn del') !== -1));
  check('删除图标带无障碍标题', String(namedHead.children.find(c => String(c.className).indexOf('del') !== -1).title).includes('删除'));
  check('删除图标用内联 SVG', namedHead.children.find(c => String(c.className).indexOf('del') !== -1).innerHTML.includes('<svg'));

  /* 点击删除图标：删掉规则、落库、且不能触发展开 */
  const delBtnEl = namedHead.children.find(c => String(c.className).indexOf('del') !== -1);
  delBtnEl.fire('click');
  await new Promise(r => setTimeout(r, 30));
  check('删除图标移除对应规则', run('state.rules').length === 1 && !run('state.rules').some(r => r.id === 'rn'),
    JSON.stringify(run('state.rules').map(r => r.id)));
  check('删除已写入 storage', Array.isArray(stored['rm_rules']) && !stored['rm_rules'].some(r => r.id === 'rn'));
  check('点删除不会把规则展开', run('state.expandedId') === null && $('ruleList').children[0].children[1].hidden === true);

  /* 草稿上的删除：直接丢弃，不落库 */
  get('startNew')();
  const draftDel = $('ruleList').children[0].children[0].children.find(c => String(c.className).indexOf('del') !== -1);
  draftDel.fire('click');
  await new Promise(r => setTimeout(r, 20));
  check('草稿上的删除直接丢弃草稿', run('state.draftRule') === null && !$('ruleList').children[0].className.includes('draft')
    && $('ruleList').children.length === 1, String($('ruleList').children.length));

  /* 静态：options.js 里 $('x') 引用的 ID 必须都在 options.html 里存在 */
  const jsSrc = fs.readFileSync(path.join(ROOT, 'src', 'options.js'), 'utf8');
  const refIds = new Set((jsSrc.match(/\$\('([^']+)'\)/g) || []).map(m => m.slice(3, -2)));
  const missingIds = Array.from(refIds).filter(id => !registry[id]);
  check('options.js 引用的元素 ID 都存在于 HTML', missingIds.length === 0, missingIds.join(','));

  /* ---------------- 日志：query 解码 + 请求参数 / 响应数据 ---------------- */
  const encUrl = 'https://shop.test/api/search?q=%E4%B8%AD%E6%96%87&tag=a+b&page=2';
  run('state.hits = ' + JSON.stringify([
    {
      ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'POST', url: encUrl, kind: 'response', status: 200,
      ruleId: 'enc', ruleName: '解码规则', conds: ['query q=中文'],
      reqBody: '{"q":"中文","page":2}', resBody: '{"code":0,"data":{"total":3}}'
    }
  ]));
  get('renderLog')();
  const encItem = $('logBox').children[0];
  const encRowHtml = encItem.children[0].innerHTML;
  check('行内 URL 的 query 参数已解码', encRowHtml.includes('q=中文') && encRowHtml.includes('tag=a b'), encRowHtml);
  check('行内 URL 不再出现百分号编码', !encRowHtml.includes('%E4%B8%AD'), encRowHtml);

  const encDetail = encItem.children[1].innerHTML.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  check('展开区有解码后 URL 一行', encDetail.includes('解码后 URL') && encDetail.includes('q=中文'));
  check('URL 被解码过时额外保留原始 URL', encDetail.includes('原始 URL') && encDetail.includes('%E4%B8%AD%E6%96%87'));
  check('展开区逐行列出 query 键值（已解码）', encDetail.includes('q = 中文') && encDetail.includes('tag = a b') && encDetail.includes('page = 2'), encDetail);
  check('展开区有请求参数（请求体）', encDetail.includes('请求体') && encDetail.includes('"q": "中文"') && encDetail.includes('"page": 2'));
  check('展开区有响应数据', encDetail.includes('响应数据') && encDetail.includes('"total": 3'));
  check('请求体响应数据用等宽块样式', /\.log-detail \.d-v\.code\s*\{[^}]*font-family:\s*ui-monospace/.test(cssSrc));
  check('长 body 块可滚动，不会把页面撑开', /\.log-detail \.d-v\.code\s*\{[^}]*max-height:\s*\d+px/.test(cssSrc) && /\.log-detail \.d-v\.code\s*\{[^}]*overflow:\s*auto/.test(cssSrc));

  /* URL 没有需要解码的内容时不重复显示原始 URL；旧日志没有 body 时给出占位 */
  run('state.hits = ' + JSON.stringify([
    { ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'GET', url: 'https://a.test/x', kind: 'response', status: 200, ruleId: 'p', ruleName: 'P', conds: [] }
  ]));
  get('renderLog')();
  const plainDetail = $('logBox').children[0].children[1].innerHTML;
  check('URL 无需解码时不重复显示原始 URL', !plainDetail.includes('原始 URL'), plainDetail);
  check('旧日志缺 body 时显示占位说明', plainDetail.includes('（无请求体）') && plainDetail.includes('（无响应数据）'), plainDetail);
  check('无 query 参数时也给出说明', plainDetail.includes('（无 query 参数）'), plainDetail);

  /* body 达到采集上限时提示可能被截断，避免误以为日志丢了数据 */
  run('state.hits = ' + JSON.stringify([
    { ts: Date.UTC(2026, 0, 2, 3, 4, 5), method: 'POST', url: 'https://a.test/x', kind: 'response', status: 200, ruleId: 'big', ruleName: 'B', conds: [], reqBody: 'y'.repeat(4096), resBody: 'z'.repeat(4096) }
  ]));
  get('renderLog')();
  const bigDetail = $('logBox').children[0].children[1].innerHTML;
  check('body 达到上限时提示已截断', bigDetail.includes('日志只保留前 4096 字符'), bigDetail.slice(-160));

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
