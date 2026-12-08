const RULES_KEY = 'rm_rules';
const SETTINGS_KEY = 'rm_settings';
const HITS_KEY = 'rm_hits';
const RM = window.__RM_MATCHER__;

const $ = id => document.getElementById(id);
/* 编辑器节点在渲染时会被搬进规则详情，而 renderList 开头的 innerHTML 清空会把它
   从文档里摘掉，之后 getElementById 就返回 null（新建规则时表单“消失”的根因）。
   所以这里只在启动时抓一次引用，之后只搬动节点，不再重新查询。 */
const editorEl = document.getElementById('editorCard');
const state = {
  rules: [],
  settings: { enabled: true, logHits: true },
  hits: [],
  editingId: null,   // 当前表单里的规则 id（新建时不属于 rules）
  expandedId: null,  // 当前展开的规则 id，null = 全部折叠
  draftRule: null,   // 新建中的草稿
  tab: 'rules',
  dirty: false
};

/* 规则行右侧的删除图标（内联 SVG，避免额外网络请求与图标字体依赖） */
const TRASH_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">'
  + '<path fill="currentColor" d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6z"/>'
  + '<path fill="currentColor" d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1zM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118zM2.5 3h11V2h-11v1z"/></svg>';

function uid() {
  return 'rule-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}
function emptyRule() {
  return {
    id: uid(),
    name: '',
    enabled: true,
    match: {
      method: '*',
      url: '',
      matchType: 'wildcard',
      queryLogic: 'and',
      query: [],
      body: { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false }
    },
    mock: {
      mode: 'response',
      status: 200,
      delayMs: 0,
      headers: { 'content-type': 'application/json' },
      body: '{\n  "code": 0,\n  "message": "ok",\n  "data": {}\n}',
      requestHeaders: '',
      requestBody: '',
      passthrough: false,
      replaceOn: { enabled: false, statuses: '' }
    },
    hitCount: 0
  };
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
let toastTimer = null;
function toast(msg, isError) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isError ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2400);
}

/* ---------------- 页签 ---------------- */
function setTab(name) {
  const tab = name === 'logs' ? 'logs' : 'rules';
  state.tab = tab;
  $('panelRules').hidden = tab !== 'rules';
  $('panelLogs').hidden = tab !== 'logs';
  $('tabRules').className = 'tab' + (tab === 'rules' ? ' active' : '');
  $('tabLogs').className = 'tab' + (tab === 'logs' ? ' active' : '');
  if (tab === 'logs') renderLog();
}

/* ---------------- Query 条件行 ---------------- */
function syncQueryHint() {
  const n = $('queryRows').children.length;
  $('queryHint').textContent = n
    ? '多个条件之间按上面的关系判定；不满足时会继续尝试下一条规则。'
    : '不加条件表示不限制 query。';
}

function addQueryRow(cond) {
  const c = cond || { key: '', op: 'equals', value: '', ignoreCase: false };
  const row = document.createElement('div');
  row.className = 'cond-row';

  const key = document.createElement('input');
  key.type = 'text';
  key.className = 'q-key';
  key.placeholder = '参数名';
  key.value = c.key || '';

  const op = document.createElement('select');
  op.className = 'q-op';
  (RM ? RM.QUERY_OPS : ['equals']).forEach(o => {
    const opt = document.createElement('option');
    opt.value = o;
    opt.textContent = (RM && RM.QUERY_OP_LABEL[o]) || o;
    op.appendChild(opt);
  });
  op.value = RM && RM.QUERY_OPS.indexOf(c.op) !== -1 ? c.op : 'equals';

  const val = document.createElement('input');
  val.type = 'text';
  val.className = 'q-val';
  val.placeholder = '值，正则示例 ^\\d+$';
  val.value = c.value === undefined || c.value === null ? '' : String(c.value);

  const ic = document.createElement('input');
  ic.type = 'checkbox';
  ic.className = 'q-ic';
  ic.title = '忽略大小写';
  ic.checked = !!c.ignoreCase;

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn small danger q-del';
  del.textContent = '✕';
  del.title = '删除该条件';
  del.addEventListener('click', () => { row.remove(); syncQueryHint(); });

  function syncRow() {
    const needVal = op.value !== 'exists' && op.value !== 'missing';
    val.disabled = !needVal;
    ic.disabled = !needVal;
    if (!needVal) val.value = '';
  }
  op.addEventListener('change', syncRow);
  syncRow();

  row.append(key, op, val, ic, del);
  $('queryRows').appendChild(row);
  syncQueryHint();
  return row;
}

function collectQuery() {
  const rows = Array.from($('queryRows').children);
  const out = [];
  rows.forEach((row, i) => {
    const key = row.querySelector('.q-key').value.trim();
    const op = row.querySelector('.q-op').value;
    const rawVal = row.querySelector('.q-val').value;
    const ic = row.querySelector('.q-ic').checked;
    const needVal = op !== 'exists' && op !== 'missing';
    if (!key) {
      if (needVal && rawVal.trim()) throw new Error(`第 ${i + 1} 行 Query 条件缺少参数名`);
      return;
    }
    if (needVal && op === 'regex' && rawVal) {
      try {
        new RegExp(rawVal, ic ? 'i' : '');
      } catch (e) {
        throw new Error(`第 ${i + 1} 行 Query 正则无效`);
      }
    }
    out.push({ key: key, op: op, value: needVal ? rawVal : '', ignoreCase: !!ic });
  });
  return out;
}

/* ---------------- 存储 ---------------- */
async function load() {
  const data = await chrome.storage.local.get([RULES_KEY, SETTINGS_KEY, HITS_KEY]);
  state.rules = Array.isArray(data[RULES_KEY]) ? data[RULES_KEY] : [];
  state.settings = Object.assign({ enabled: true, logHits: true }, data[SETTINGS_KEY] || {});
  state.hits = Array.isArray(data[HITS_KEY]) ? data[HITS_KEY] : [];

  const on = state.settings.enabled !== false;
  $('globalToggle').checked = on;
  $('dot').className = on ? 'dot' : 'dot off';
  if (state.expandedId && !state.rules.some(r => r.id === state.expandedId)) {
    if (!(state.draftRule && state.draftRule.id === state.expandedId)) {
      state.expandedId = null;
      state.editingId = null;
    }
  }
  renderList();
  renderLog();
}

async function persistRules() {
  await chrome.storage.local.set({ [RULES_KEY]: state.rules });
  await chrome.runtime.sendMessage({ type: 'broadcast' }).catch(() => {});
}

/* ---------------- 折叠式规则列表 ---------------- */
function modeBadge(rule) {
  const mode = (rule.mock && rule.mock.mode) || 'response';
  if (mode === 'request') return '<span class="tag req">改请求</span>';
  if (mode === 'both') return '<span class="tag both">请求+响应</span>';
  return '<span class="tag">响应</span>';
}

function buildRuleItem(rule, isDraft) {
  const expanded = state.expandedId === rule.id;
  const item = document.createElement('div');
  item.className = 'rule acc'
    + (rule.enabled === false ? ' disabled' : '')
    + (expanded ? ' open' : '')
    + (isDraft ? ' draft' : '');

  const head = document.createElement('div');
  head.className = 'rule-head';

  const caret = document.createElement('span');
  caret.className = 'caret';
  caret.textContent = expanded ? '▾' : '▸';

  const main = document.createElement('div');
  main.className = 'rule-main';
  const chips = (RM ? RM.describe(rule) : []).map(c => `<span class="chip">${escapeHtml(c)}</span>`).join('');
  const badge = isDraft ? '<span class="tag draft">草稿</span>' : modeBadge(rule);
  const nameText = String(rule.name || '').trim();
  const nameLabel = nameText || (isDraft ? '未保存的新规则' : '未命名规则');
  main.title = '规则名称：' + nameLabel;
  main.innerHTML =
    `<div class="rule-title">${badge}<span class="rule-name${nameText ? '' : ' unnamed'}">${escapeHtml(nameLabel)}</span></div>` +
    `<div class="rule-url">${escapeHtml((rule.match && rule.match.method) || '*')}  ${escapeHtml((rule.match && rule.match.url) || '*')}</div>` +
    (chips ? `<div class="chips">${chips}</div>` : '') +
    `<div class="muted">命中 ${rule.hitCount || 0} 次</div>`;

  const sw = document.createElement('label');
  sw.className = 'switch';
  sw.title = '启用 / 停用';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = rule.enabled !== false;
  cb.addEventListener('change', async () => {
    rule.enabled = cb.checked;
    if (!isDraft) await persistRules();
    renderList();
  });
  const span = document.createElement('span');
  sw.append(cb, span);
  sw.addEventListener('click', ev => {
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
  });

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'icon-btn del';
  del.title = '删除这条规则';
  del.innerHTML = TRASH_SVG;
  del.addEventListener('click', async ev => {
    // 删除图标在可展开的行里，必须拦住冒泡，否则会先触发展开/折叠
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    await deleteRule(rule.id, isDraft);
  });

  head.append(caret, main, del, sw);
  head.addEventListener('click', () => toggleRule(rule.id, isDraft));

  const detail = document.createElement('div');
  detail.className = 'rule-detail';
  detail.hidden = !expanded;
  item.append(head, detail);
  if (expanded && editorEl) detail.appendChild(editorEl);
  return item;
}

function renderList() {
  const list = $('ruleList');
  parkEditor();      // 先把编辑器收回停靠位，避免被下面的 innerHTML 清空连带摘出文档
  list.innerHTML = '';
  const active = state.rules.filter(r => r.enabled !== false).length;
  $('listHint').textContent =
    `${state.rules.length} 条规则，${active} 条生效（按顺序先匹配先生效）· 点击规则展开详情，默认折叠`;

  const draftOpen = state.draftRule && state.expandedId === state.draftRule.id;
  if (draftOpen) list.appendChild(buildRuleItem(state.draftRule, true));

  if (!state.rules.length) {
    if (!draftOpen) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '还没有规则，用上方「新建规则」或「导入 JSON」。';
      list.appendChild(empty);
    }
  } else {
    for (const rule of state.rules) list.appendChild(buildRuleItem(rule, false));
  }

  if (state.expandedId) revealEditor();
  else parkEditor();
}

function parkEditor() {
  const host = $('editorHost');
  if (!host) return;
  if (editorEl) host.appendChild(editorEl);
  host.hidden = true;
}

function revealEditor() {
  if (!editorEl || !editorEl.parentNode) return;
  if (typeof editorEl.scrollIntoView === 'function') editorEl.scrollIntoView({ block: 'nearest' });
}

/* ---------------- 删除 ---------------- */
async function deleteRule(id, isDraft) {
  if (isDraft) {
    // 草稿还没落库，直接丢弃，不必确认
    collapseEditor();
    return;
  }
  const target = state.rules.find(r => r.id === id);
  if (!target) return;
  if (typeof confirm === 'function' && !confirm(`删除规则「${target.name || '未命名规则'}」？`)) return;
  state.rules = state.rules.filter(r => r.id !== id);
  await persistRules();
  if (state.expandedId === id || state.editingId === id) {
    state.expandedId = null;
    state.editingId = null;
    state.draftRule = null;
    state.dirty = false;
    parkEditor();
  }
  renderList();
  toast('已删除');
}

/* ---------------- 展开 / 折叠 ---------------- */
function toggleRule(id, isDraft) {
  if (state.expandedId === id) return collapseEditor();
  if (state.dirty) {
    const ok = typeof confirm === 'function' ? confirm('当前规则有未保存的修改，切换后会丢失，继续？') : true;
    if (!ok) return;
  }
  if (isDraft && state.draftRule && state.draftRule.id === id) {
    state.expandedId = id;
    state.dirty = false;
    fillForm(state.draftRule);
    renderList();
    return;
  }
  openRule(id);
}

function openRule(id) {
  const rule = state.rules.find(r => r.id === id)
    || (state.draftRule && state.draftRule.id === id ? state.draftRule : null);
  if (!rule) return;
  state.expandedId = id;
  state.dirty = false;
  fillForm(rule);
  renderList();
}

/* 兼容弹窗里的 #rule=<id> 深链 */
function selectRule(id) {
  openRule(id);
}

function collapseEditor() {
  state.expandedId = null;
  state.editingId = null;
  state.draftRule = null;
  state.dirty = false;
  parkEditor();
  renderList();
}

function startNew() {
  const hadDrafts = !!state.draftRule;
  if (state.dirty && state.expandedId && typeof confirm === 'function'
    && !confirm('当前规则有未保存的修改，新建会丢失，继续？')) return;
  const draft = (!state.dirty && hadDrafts && state.draftRule) ? state.draftRule : emptyRule();
  state.draftRule = draft;
  state.expandedId = draft.id;
  state.dirty = false;
  fillForm(draft);
  renderList();
}

/* ---------------- 命中日志（终端风格） ---------------- */
function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}
function statusClass(status) {
  const n = Number(status) || 0;
  if (n >= 500) return 's5';
  if (n >= 400) return 's4';
  if (n >= 300) return 's3';
  if (n >= 200) return 's2';
  return 'sx';
}
function kindInfo(kind) {
  if (kind === 'request') return { text: '改请求', cls: 'k-req' };
  if (kind === 'passthrough') return { text: '保留真实', cls: 'k-pass' };
  return { text: '响应', cls: 'k-res' };
}

function logTime(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function logStamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${logTime(ts)}`;
}

/* ---------------- URL 与 body 的展示辅助 ---------------- */
/* query 里的 %E4%B8%AD 与 + 都解出来，日志才看得懂；解不开就原样保留 */
function safeDecode(s) {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, ' '));
  } catch (e) {
    return String(s);
  }
}

/* 拆出 origin / 解码后的 path / 解码后的 query 键值对；畸形 URL 退化成手工拆分 */
function splitUrl(url) {
  const raw = String(url === undefined || url === null ? '' : url);
  try {
    const u = new URL(raw);
    const pairs = [];
    u.searchParams.forEach((v, k) => pairs.push([k, v]));
    return { origin: u.origin, path: safeDecode(u.pathname), pairs: pairs, hash: u.hash || '' };
  } catch (e) {
    const qi = raw.indexOf('?');
    const base = qi === -1 ? raw : raw.slice(0, qi);
    const qs = (qi === -1 ? '' : raw.slice(qi + 1)).split('#')[0];
    const pairs = qs
      ? qs.split('&').filter(Boolean).map(part => {
          const i = part.indexOf('=');
          return i === -1
            ? [safeDecode(part), '']
            : [safeDecode(part.slice(0, i)), safeDecode(part.slice(i + 1))];
        })
      : [];
    return { origin: '', path: safeDecode(base), pairs: pairs, hash: '' };
  }
}

/* 行内显示用的 URL：路径与 query 参数都解码 */
function displayUrl(url) {
  const parts = splitUrl(url);
  if (!parts.path && !parts.pairs.length) return '';
  const q = parts.pairs.length
    ? '?' + parts.pairs.map(([k, v]) => (v === '' ? k : k + '=' + v)).join('&')
    : '';
  return (parts.origin ? parts.origin + parts.path : parts.path) + q;
}

/* 查询参数逐行列出（已解码），多值各占一行 */
function queryLines(url) {
  const parts = splitUrl(url);
  return parts.pairs.map(([k, v]) => k + ' = ' + v).join('\n');
}

/* JSON 就格式化，其它原样；空 body 返回空串 */
function prettyBody(text) {
  const raw = String(text === undefined || text === null ? '' : text);
  if (!raw.trim()) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch (e) {
    return raw;
  }
}

/* inject.js / background.js 采集 body 时的上限，用于提示「可能被截断」 */
const CAPTURE_LIMIT = 4096;
/* 展开区里这几行都是多行内容，用等宽块展示 */
const LOG_BLOCK_ROWS = ['解码后 URL', '原始 URL', '查询参数', '请求体', '响应数据', '命中条件'];

/* body 单元格：JSON 格式化；达到采集上限时明确提示可能被截断 */
function bodyCell(text, emptyLabel) {
  const pretty = prettyBody(text);
  if (!pretty) return emptyLabel;
  if (String(text).length >= CAPTURE_LIMIT) {
    return pretty + '\n\n… 超过 ' + CAPTURE_LIMIT + ' 字符，日志只保留前 ' + CAPTURE_LIMIT + ' 字符';
  }
  return pretty;
}

function logDetailHtml(h) {
  const kind = kindInfo(h.kind);
  const conds = Array.isArray(h.conds) && h.conds.length ? h.conds.join('\n') : '（无条件）';
  const decoded = displayUrl(h.url);
  const query = queryLines(h.url);
  const reqBody = bodyCell(h.reqBody, '（无请求体）');
  const resBody = bodyCell(h.resBody, '（无响应数据）');
  const rows = [
    ['解码后 URL', decoded || '—'],
    ['查询参数', query || '（无 query 参数）'],
    ['请求体', reqBody],
    ['响应数据', resBody],
    ['规则名称', h.ruleName || '—'],
    ['规则 ID', h.ruleId || '—'],
    ['命中条件', conds],
    ['处理方式', kind.text],
    ['方法 / 状态', `${h.method || '*'} / ${h.status ? h.status : '—'}`],
    ['时间', logStamp(h.ts)],
    ['标签页 ID', String(h.tabId || 0)]
  ];
  // 解码后与原始一致时就不重复占屏，只有真正发生变化才补一行原始 URL
  if (h.url && decoded !== h.url) rows.splice(1, 0, ['原始 URL', h.url]);
  return rows
    .map(([k, v]) => {
      const cls = LOG_BLOCK_ROWS.indexOf(k) === -1 ? 'd-v' : 'd-v code';
      return `<div class="d-k">${escapeHtml(k)}</div><div class="${cls}">${escapeHtml(v)}</div>`;
    })
    .join('');
}

function buildLogLine(h, i) {
  const wrap = document.createElement('div');
  wrap.className = 'log-item';

  const row = document.createElement('div');
  row.className = 'log-line';
  row.title = '点击展开：完整 URL（已解码）、查询参数、请求体与响应数据';
  const idx = pad2(state.hits.length - i);
  const kind = kindInfo(h.kind);
  const conds = Array.isArray(h.conds) && h.conds.length ? h.conds.join(' · ') : '';
  const status = h.status ? `<span class="l-status ${statusClass(h.status)}">${escapeHtml(h.status)}</span>` : '<span class="l-status sx">—</span>';
  row.innerHTML = `<span class="l-idx">${idx}</span>`
    + `<span class="l-time">${logTime(h.ts)}</span>`
    + `<span class="l-method">${escapeHtml(h.method || '*')}</span>`
    + `<span class="l-kind ${kind.cls}">${kind.text}</span>`
    + status
    + `<span class="l-url">${escapeHtml(displayUrl(h.url) || h.url || '')}</span>`
    + `<span class="l-rule">${escapeHtml(h.ruleName || '—')}${conds ? ` <em>${escapeHtml(conds)}</em>` : ''}</span>`;

  const detail = document.createElement('div');
  detail.className = 'log-detail';
  detail.hidden = true;
  detail.innerHTML = logDetailHtml(h);

  row.addEventListener('click', () => {
    detail.hidden = !detail.hidden;
    wrap.className = 'log-item' + (detail.hidden ? '' : ' open');
  });

  wrap.appendChild(row);
  wrap.appendChild(detail);
  return wrap;
}

function renderLog() {
  const box = $('logBox');
  const head = $('logHead');
  updateLogBadge();
  if (!box) return;
  box.innerHTML = '';
  if (!state.hits.length) {
    if (head) head.hidden = true;
    box.className = 'term-empty';
    box.textContent = '暂无命中记录 · 命中一次后这里会按终端样式逐行输出';
    return;
  }
  if (head) head.hidden = false;
  box.className = 'term-lines';
  state.hits.slice(0, 200).forEach((h, i) => box.appendChild(buildLogLine(h, i)));
}

function updateLogBadge() {
  const badge = $('tabLogCount');
  if (!badge) return;
  const n = state.hits.length;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n === 0;
}

/* ---------------- 表单 ---------------- */
function fillForm(rule) {
  state.editingId = rule.id;
  const exists = state.rules.some(r => r.id === rule.id);
  $('editorTitle').textContent = exists ? '编辑规则' : '新建规则';
  $('fName').value = rule.name || '';
  const match = rule.match || {};
  $('fMethod').value = match.method || '*';
  $('fMatchType').value = match.matchType || 'wildcard';
  $('fUrl').value = match.url || '';

  $('fQueryLogic').value = match.queryLogic === 'or' ? 'or' : 'and';
  $('queryRows').innerHTML = '';
  (Array.isArray(match.query) ? match.query : []).forEach(c => addQueryRow(c));
  syncQueryHint();

  const body = match.body || {};
  $('fBodyEnabled').checked = !!body.enabled;
  $('bodyPanel').hidden = !body.enabled;
  $('fBodyMatchType').value = RM && RM.TEXT_TYPES.indexOf(body.matchType) !== -1 ? body.matchType : 'regex';
  $('fBodyPath').value = body.path || '';
  $('fBodyPattern').value = body.pattern || '';
  $('fBodyIgnoreCase').checked = !!body.ignoreCase;

  const mock = rule.mock || {};
  $('fMode').value = mock.mode || 'response';
  $('fStatus').value = mock.status || 200;
  $('fDelay').value = mock.delayMs || 0;
  $('fHeaders').value = typeof mock.headers === 'string'
    ? mock.headers
    : JSON.stringify(mock.headers || {}, null, 2);
  $('fBody').value = typeof mock.body === 'string' ? mock.body : JSON.stringify(mock.body || {}, null, 2);
  $('fReqHeaders').value = typeof mock.requestHeaders === 'string'
    ? mock.requestHeaders
    : JSON.stringify(mock.requestHeaders || {}, null, 2);
  $('fReqBody').value = typeof mock.requestBody === 'string' ? mock.requestBody : '';
  $('fPassthrough').checked = !!mock.passthrough;
  $('passthroughPanel').hidden = !mock.passthrough;
  const replaceOn = mock.replaceOn || {};
  $('fReplaceOnEnabled').checked = !!replaceOn.enabled;
  $('fReplaceStatuses').value = replaceOn.statuses || '';
  $('fEnabled').checked = rule.enabled !== false;
  $('deleteBtn').style.display = exists ? '' : 'none';
  $('dupBtn').style.display = exists ? '' : 'none';
}

function parseJsonField(id, fallback) {
  const raw = $(id).value.trim();
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(id);
  }
}

function readForm() {
  const name = $('fName').value.trim();
  const url = $('fUrl').value.trim();
  if (!url) throw new Error('请填写 URL 模式');
  if ($('fMatchType').value === 'regex') {
    try { new RegExp(url); } catch (e) { throw new Error('URL 正则表达式无效'); }
  }

  const query = collectQuery();
  const queryLogic = $('fQueryLogic').value === 'or' ? 'or' : 'and';

  const bodyEnabled = $('fBodyEnabled').checked;
  const bodySpec = {
    enabled: bodyEnabled,
    matchType: $('fBodyMatchType').value,
    pattern: $('fBodyPattern').value,
    path: $('fBodyPath').value.trim(),
    ignoreCase: $('fBodyIgnoreCase').checked
  };
  if (bodyEnabled) {
    if (!bodySpec.pattern) throw new Error('开启请求体匹配后必须填写模式');
    if (bodySpec.matchType === 'regex') {
      try {
        new RegExp(bodySpec.pattern, bodySpec.ignoreCase ? 'i' : '');
      } catch (e) {
        throw new Error('请求体正则表达式无效');
      }
    }
  }

  const replaceOn = {
    enabled: $('fReplaceOnEnabled').checked,
    statuses: $('fReplaceStatuses').value.trim()
  };
  if (replaceOn.enabled && replaceOn.statuses && !RM.parseStatusList(replaceOn.statuses).length) {
    throw new Error('状态码写法无效，示例：400,500-599');
  }

  let headers, reqHeaders;
  try { headers = parseJsonField('fHeaders', {}); } catch (e) { throw new Error('响应头不是合法 JSON'); }
  try { reqHeaders = parseJsonField('fReqHeaders', {}); } catch (e) { throw new Error('请求头不是合法 JSON'); }

  return {
    id: state.editingId || uid(),
    name: name || (url.length > 34 ? url.slice(0, 34) + '…' : url),
    enabled: $('fEnabled').checked,
    match: {
      method: $('fMethod').value,
      url: url,
      matchType: $('fMatchType').value,
      queryLogic: queryLogic,
      query: query,
      body: bodySpec
    },
    mock: {
      mode: $('fMode').value,
      status: Number($('fStatus').value) || 200,
      delayMs: Number($('fDelay').value) || 0,
      headers: headers,
      body: $('fBody').value,
      requestHeaders: reqHeaders,
      requestBody: $('fReqBody').value,
      passthrough: $('fPassthrough').checked,
      replaceOn: replaceOn
    },
    hitCount: (state.rules.find(r => r.id === state.editingId) || {}).hitCount || 0
  };
}

/* ---------------- 事件 ---------------- */
$('tabRules').addEventListener('click', () => setTab('rules'));
$('tabLogs').addEventListener('click', () => setTab('logs'));
$('addQueryBtn').addEventListener('click', () => addQueryRow(null));
$('collapseBtn').addEventListener('click', () => collapseEditor());
$('fBodyEnabled').addEventListener('change', () => {
  $('bodyPanel').hidden = !$('fBodyEnabled').checked;
});
$('fPassthrough').addEventListener('change', () => {
  $('passthroughPanel').hidden = !$('fPassthrough').checked;
});

/* 有任何输入就算脏，切换规则前提示，避免静默丢改动 */
['input', 'change'].forEach(type => {
  if (editorEl) editorEl.addEventListener(type, () => { state.dirty = true; });
});

$('saveBtn').addEventListener('click', async () => {
  let rule;
  try {
    rule = readForm();
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const idx = state.rules.findIndex(r => r.id === rule.id);
  if (idx >= 0) state.rules[idx] = rule;
  else state.rules.unshift(rule);
  await persistRules();
  state.editingId = rule.id;
  state.expandedId = rule.id;
  state.draftRule = null;
  state.dirty = false;
  fillForm(rule);
  renderList();
  toast('已保存，刷新页面后生效');
});

$('deleteBtn').addEventListener('click', async () => {
  const id = state.editingId;
  if (!id) return;
  await deleteRule(id, false);
});

$('dupBtn').addEventListener('click', () => {
  let base;
  try { base = readForm(); } catch (e) { base = state.rules.find(r => r.id === state.editingId); }
  if (!base) return;
  const copy = JSON.parse(JSON.stringify(base));
  copy.id = uid();
  copy.name = (base.name || '未命名规则') + ' 副本';
  copy.hitCount = 0;
  state.rules.unshift(copy);
  persistRules();
  state.expandedId = copy.id;
  state.draftRule = null;
  state.dirty = false;
  fillForm(copy);
  renderList();
  toast('已复制一份');
});

$('resetBtn').addEventListener('click', () => {
  const existing = state.rules.find(r => r.id === state.editingId);
  if (existing) {
    fillForm(existing);
    state.dirty = false;
    toast('已还原为已保存的内容');
    return;
  }
  const fresh = emptyRule();
  fresh.id = state.editingId || fresh.id;
  if (state.draftRule) state.draftRule = fresh;
  fillForm(fresh);
  state.dirty = false;
  toast('表单已清空');
});

$('newBtn').addEventListener('click', () => startNew());

$('globalToggle').addEventListener('change', async () => {
  state.settings.enabled = $('globalToggle').checked;
  await chrome.storage.local.set({ [SETTINGS_KEY]: state.settings });
  await chrome.runtime.sendMessage({ type: 'broadcast' }).catch(() => {});
  $('dot').className = state.settings.enabled ? 'dot' : 'dot off';
  toast(state.settings.enabled ? 'Mock 已启用' : 'Mock 已暂停');
});

$('exportBtn').addEventListener('click', () => {
  const payload = { format: 'request-mocker/v2', exportedAt: new Date().toISOString(), rules: state.rules };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'request-mocker-rules.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
});

$('importBtn').addEventListener('click', () => $('importInput').click());
$('importInput').addEventListener('change', async ev => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const incoming = Array.isArray(parsed) ? parsed : parsed.rules;
    if (!Array.isArray(incoming)) throw new Error('文件里没有 rules 数组');
    const cleaned = incoming
      .filter(r => r && r.mock && (r.match || r.url))
      .map(r => {
        const norm = RM.normalize(r.match ? r : { match: { url: r.url }, mock: r.mock, name: r.name, id: r.id });
        norm.hitCount = 0;
        return norm;
      });
    state.rules = cleaned.concat(state.rules);
    await persistRules();
    renderList();
    toast(`已导入 ${cleaned.length} 条规则`);
  } catch (e) {
    toast('导入失败：' + e.message, true);
  }
  ev.target.value = '';
});

$('clearLogBtn').addEventListener('click', async () => {
  await chrome.storage.local.set({ [HITS_KEY]: [] });
  state.hits = [];
  await chrome.storage.local.set({ [RULES_KEY]: state.rules.map(r => Object.assign({}, r, { hitCount: 0 })) });
  renderLog();
  renderList();
  toast('日志已清空');
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[RULES_KEY] || changes[SETTINGS_KEY] || changes[HITS_KEY]) {
    load();
  }
});

(async function init() {
  if (!RM) {
    toast('matcher.js 未加载，条件匹配不可用', true);
  }
  parkEditor();
  await load();
  const hash = location.hash || '';
  const tabMatch = hash.match(/tab=(\w+)/);
  const ruleMatch = hash.match(/rule=([^&]+)/);
  if (tabMatch) setTab(tabMatch[1]);
  if (ruleMatch) selectRule(decodeURIComponent(ruleMatch[1]));
  else if (/^#new/.test(hash)) startNew();
})();
