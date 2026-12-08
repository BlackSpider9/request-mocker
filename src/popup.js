const RULES_KEY = 'rm_rules';
const SETTINGS_KEY = 'rm_settings';
const HITS_KEY = 'rm_hits';

const el = {
  dot: document.getElementById('dot'),
  toggle: document.getElementById('globalToggle'),
  hint: document.getElementById('hint'),
  list: document.getElementById('ruleList'),
  listView: document.getElementById('listView'),
  diagView: document.getElementById('diagView'),
  diagTitle: document.getElementById('diagTitle'),
  diagItems: document.getElementById('diagItems'),
  diagMethod: document.getElementById('diagMethod'),
  diagUrl: document.getElementById('diagUrl'),
  diagBody: document.getElementById('diagBody'),
  diagVerdict: document.getElementById('diagVerdict')
};

/* 诊断状态：复制报告时要用 */
let diagState = { input: null, checks: [], verdict: null, tabId: null };

function modeTag(rule) {
  const mode = (rule.mock && rule.mock.mode) || 'response';
  if (mode === 'request') return { text: '改请求', cls: 'tag req' };
  if (mode === 'both') return { text: '请求+响应', cls: 'tag both' };
  return { text: '响应', cls: 'tag' };
}

async function load() {
  const data = await chrome.storage.local.get([RULES_KEY, SETTINGS_KEY]);
  const rules = Array.isArray(data[RULES_KEY]) ? data[RULES_KEY] : [];
  const settings = Object.assign({ enabled: true }, data[SETTINGS_KEY] || {});
  const on = settings.enabled !== false;

  el.toggle.checked = on;
  el.dot.className = on ? 'dot' : 'dot off';
  const active = rules.filter(r => r.enabled !== false).length;
  const withConds = rules.filter(r => {
    const M = window.__RM_MATCHER__;
    return M ? M.describe(r).length > 0 : false;
  }).length;
  el.hint.textContent = on
    ? `已启用 · ${active}/${rules.length} 条规则生效${withConds ? ` · ${withConds} 条带条件` : ''}`
    : '已暂停 · 所有请求走真实网络';

  el.list.innerHTML = '';
  if (!rules.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = '还没有规则，点下方「新建规则」。';
    el.list.appendChild(d);
    return;
  }
  for (const rule of rules) {
    const item = document.createElement('div');
    item.className = 'rule' + (rule.enabled === false ? ' disabled' : '');

    const main = document.createElement('div');
    main.className = 'rule-main';
    const title = document.createElement('div');
    title.className = 'rule-title';
    const tag = modeTag(rule);
    title.innerHTML = `<span class="${tag.cls}">${tag.text}</span><span>${escapeHtml(rule.name || '未命名规则')}</span>`;
    const url = document.createElement('div');
    url.className = 'rule-url';
    url.textContent = `${(rule.match && rule.match.method) || '*'}  ${(rule.match && rule.match.url) || '*'}`;
    const meta = document.createElement('div');
    meta.className = 'muted';
    meta.textContent = `命中 ${rule.hitCount || 0} 次`;
    main.append(title, url);
    const chips = window.__RM_MATCHER__ ? window.__RM_MATCHER__.describe(rule) : [];
    if (chips.length) {
      const box = document.createElement('div');
      box.className = 'chips';
      box.innerHTML = chips.map(c => `<span class="chip">${escapeHtml(c)}</span>`).join('');
      main.append(box);
    }
    main.append(meta);
    main.addEventListener('click', () => openEditor(rule.id));

    const sw = document.createElement('label');
    sw.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = rule.enabled !== false;
    cb.addEventListener('change', async () => {
      const { [RULES_KEY]: all = [] } = await chrome.storage.local.get(RULES_KEY);
      const target = all.find(r => r.id === rule.id);
      if (target) target.enabled = cb.checked;
      await chrome.storage.local.set({ [RULES_KEY]: all });
      await chrome.runtime.sendMessage({ type: 'broadcast' }).catch(() => {});
      load();
    });
    const span = document.createElement('span');
    sw.append(cb, span);
    item.append(main, sw);
    el.list.appendChild(item);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function openEditor(id) {
  const url = chrome.runtime.getURL('src/options.html' + (id ? `#rule=${id}` : '#new'));
  chrome.tabs.create({ url });
  window.close();
}

/* ---------------- 诊断 ---------------- */

/* 在页面世界读运行时状态；页面不是普通网页时这里会抛错 */
async function readPageState(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      const api = window.__REQ_MOCKER__;
      if (!api) return { injected: false };
      const info = api.info();
      return {
        injected: true,
        version: api.version,
        enabled: info.enabled,
        ruleCount: info.rules,
        ready: info.ready,
        readyAt: info.readyAt,
        serviceWorker: !!(navigator.serviceWorker && navigator.serviceWorker.controller)
      };
    }
  });
  return (results && results[0] && results[0].result) || null;
}

async function pingBridge(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
    return { alive: !!(res && res.ok) };
  } catch (e) {
    return { alive: false };
  }
}

async function gather() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const data = await chrome.storage.local.get([RULES_KEY, SETTINGS_KEY, HITS_KEY]);
  const rules = Array.isArray(data[RULES_KEY]) ? data[RULES_KEY] : [];
  const settings = Object.assign({ enabled: true }, data[SETTINGS_KEY] || {});
  const storage = {
    enabled: settings.enabled !== false,
    rulesTotal: rules.length,
    rulesActive: rules.filter(r => r.enabled !== false).length
  };
  const allHits = Array.isArray(data[HITS_KEY]) ? data[HITS_KEY] : [];
  const hits = tab && tab.id != null ? allHits.filter(h => h && h.tabId === tab.id) : [];

  let page = null;
  let bridge = null;
  let error = null;
  const restricted = window.__RM_DIAG__ ? window.__RM_DIAG__.restrictedPage(tab && tab.url) : null;

  if (tab && tab.id != null && !restricted) {
    try {
      page = await readPageState(tab.id);
    } catch (e) {
      error = (e && e.message) || String(e);
    }
    bridge = await pingBridge(tab.id);
  }

  const input = {
    tab: { id: tab && tab.id, url: tab && tab.url },
    storage,
    page,
    bridge,
    hits,
    error
  };
  return { input, tabId: tab && tab.id, lastHit: hits[0] || null };
}

function renderChecks(list) {
  const D = window.__RM_DIAG__;
  const s = D.summary(list);
  el.diagTitle.textContent = s.text;
  el.diagTitle.className = 'diag-title ' + s.level;
  el.diagItems.innerHTML = '';
  const marks = { ok: '✓', warn: '!', bad: '✕' };
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'diag-item ' + item.level;
    const mark = document.createElement('div');
    mark.className = 'mark';
    mark.textContent = marks[item.level] || '·';
    const body = document.createElement('div');
    body.className = 'd-body';
    const t = document.createElement('div');
    t.className = 'd-title';
    t.textContent = item.title;
    body.appendChild(t);
    if (item.detail) {
      const d = document.createElement('div');
      d.className = 'd-detail';
      d.textContent = item.detail;
      body.appendChild(d);
    }
    row.append(mark, body);
    el.diagItems.appendChild(row);
  }
}

function renderVerdict(v) {
  el.diagVerdict.innerHTML = '';
  if (!v) return;
  const head = document.createElement('div');
  head.className = 'v-title ' + v.level;
  head.textContent = v.title;
  el.diagVerdict.appendChild(head);
  for (const line of v.lines || []) {
    const row = document.createElement('div');
    row.className = 'v-line';
    const name = document.createElement('span');
    name.className = 'v-name';
    name.textContent = line.title;
    const reason = document.createElement('span');
    reason.className = 'v-reason';
    reason.textContent = line.detail || '';
    row.append(name, reason);
    el.diagVerdict.appendChild(row);
  }
}

async function runDiag() {
  diagState = { input: null, checks: [], verdict: null, tabId: null };
  el.diagTitle.textContent = '诊断中…';
  el.diagTitle.className = 'diag-title';
  el.diagItems.innerHTML = '';
  el.diagVerdict.innerHTML = '';
  el.listView.hidden = true;
  el.diagView.hidden = false;

  const { input, tabId, lastHit } = await gather();
  const list = window.__RM_DIAG__.checks(input);
  diagState = { input, checks: list, verdict: null, tabId };
  renderChecks(list);
  if (lastHit && !el.diagUrl.value) {
    el.diagUrl.value = lastHit.url || '';
    if (lastHit.method) el.diagMethod.value = lastHit.method;
  }
}

async function runVerdict() {
  const url = el.diagUrl.value.trim();
  if (!url) {
    renderVerdict({ level: 'warn', title: '先填一个要判定的 URL', lines: [] });
    return;
  }
  const tabId = diagState.tabId;
  if (tabId == null) {
    renderVerdict({ level: 'bad', title: '拿不到当前标签页', lines: [] });
    return;
  }
  renderVerdict({ level: 'warn', title: '判定中…', lines: [] });
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [url, el.diagMethod.value, el.diagBody.value],
      func: (u, m, b) => {
        const api = window.__REQ_MOCKER__;
        if (!api) return { injected: false };
        return api.explain(u, { method: m, body: b === '' ? undefined : b });
      }
    });
    const result = results && results[0] && results[0].result;
    const v = window.__RM_DIAG__.verdict(result);
    diagState.verdict = v;
    renderVerdict(v);
  } catch (e) {
    const v = {
      level: 'bad',
      title: '判定失败',
      lines: [{ title: '原因', detail: (e && e.message) || String(e) }]
    };
    diagState.verdict = v;
    renderVerdict(v);
  }
}

async function copyReport() {
  if (!diagState.input) {
    await runDiag();
  }
  const reportInput = Object.assign({}, diagState.input, { verdict: diagState.verdict });
  const text = window.__RM_DIAG__.report(reportInput, diagState.checks);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      ok = document.execCommand('copy');
    } catch (_) {}
    ta.remove();
  }
  const btn = document.getElementById('diagCopy');
  const old = btn.textContent;
  btn.textContent = ok ? '已复制' : '复制失败';
  setTimeout(() => {
    btn.textContent = old;
  }, 1200);
}

el.toggle.addEventListener('change', async () => {
  const { [SETTINGS_KEY]: settings = {} } = await chrome.storage.local.get(SETTINGS_KEY);
  await chrome.storage.local.set({
    [SETTINGS_KEY]: Object.assign({ logHits: true }, settings, { enabled: el.toggle.checked })
  });
  await chrome.runtime.sendMessage({ type: 'broadcast' }).catch(() => {});
  load();
});

document.getElementById('addBtn').addEventListener('click', () => openEditor(null));
document.getElementById('manageBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html') });
  window.close();
});
document.getElementById('diagBtn').addEventListener('click', () => {
  runDiag().catch(async e => {
    renderVerdict({ level: 'bad', title: '诊断异常', lines: [{ title: '原因', detail: (e && e.message) || String(e) }] });
  });
});
document.getElementById('diagClose').addEventListener('click', () => {
  el.diagView.hidden = true;
  el.listView.hidden = false;
  load();
});
document.getElementById('diagRun').addEventListener('click', () => runVerdict());
document.getElementById('diagAgain').addEventListener('click', () => runDiag());
document.getElementById('diagCopy').addEventListener('click', () => copyReport());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[RULES_KEY] || changes[SETTINGS_KEY])) load();
});
load();
