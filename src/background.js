/* Request Mocker — Service Worker
 * 职责：规则持久化、状态广播、命中统计与图标角标
 * 规则结构见 README 第 3 节；条件判定在 matcher.js，页面侧执行
 */
const STORAGE_RULES = 'rm_rules';
const STORAGE_SETTINGS = 'rm_settings';
const STORAGE_HITS = 'rm_hits';
const MAX_HITS = 200;
/* 单条日志里请求体 / 响应体的上限，和 inject.js 的 MAX_CAPTURE 保持一致 */
const MAX_CAPTURE = 4096;

function capText(text, max) {
  if (typeof text !== 'string' || !text) return '';
  return text.length > max ? text.slice(0, max) : text;
}

function demoRules() {
  const stamp = Date.now().toString(36);
  return [
    {
      id: 'demo-admin-' + stamp,
      name: '示例：admin 登录返回管理员数据（请求体正则）',
      enabled: true,
      match: {
        method: 'POST',
        url: '*/api/login*',
        matchType: 'wildcard',
        queryLogic: 'and',
        query: [],
        body: { enabled: true, matchType: 'regex', pattern: '"username"\\s*:\\s*"admin"', path: '', ignoreCase: false }
      },
      mock: {
        mode: 'response',
        status: 200,
        delayMs: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          { code: 0, message: 'ok', data: { token: 'admin-token-999', user: { id: 1, name: '管理员', role: 'admin' } } },
          null,
          2
        ),
        requestHeaders: '',
        requestBody: '',
        passthrough: false
      },
      hitCount: 0
    },
    {
      id: 'demo-login-' + stamp,
      name: '示例：登录接口返回自造数据（条件不满足时的兜底）',
      enabled: true,
      match: { method: 'POST', url: '*/api/login*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false } },
      mock: {
        mode: 'response',
        status: 200,
        delayMs: 300,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          { code: 0, message: 'ok', data: { token: 'mock-token-123', user: { id: 2, name: 'Mock 用户' } } },
          null,
          2
        ),
        requestHeaders: '',
        requestBody: '',
        passthrough: false
      },
      hitCount: 0
    },
    {
      id: 'demo-user-' + stamp,
      name: '示例：query 里 id 为数字时返回用户详情',
      enabled: true,
      match: {
        method: 'GET',
        url: '*/api/user/profile*',
        matchType: 'wildcard',
        queryLogic: 'and',
        query: [{ key: 'id', op: 'regex', value: '^\\d+$', ignoreCase: false }],
        body: { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false }
      },
      mock: {
        mode: 'response',
        status: 200,
        delayMs: 0,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0, data: { id: 9527, name: '按 id 命中的 Mock 用户' } }, null, 2),
        requestHeaders: '',
        requestBody: '',
        passthrough: false
      },
      hitCount: 0
    },
    {
      id: 'demo-flaky-' + stamp,
      name: '示例：真实 4xx/5xx 时替换成 200 + mock 数据',
      enabled: true,
      match: { method: '*', url: '*/api/flaky*', matchType: 'wildcard', queryLogic: 'and', query: [], body: { enabled: false, matchType: 'regex', pattern: '', path: '', ignoreCase: false } },
      mock: {
        mode: 'response',
        passthrough: true,
        replaceOn: { enabled: true, statuses: '400-599' },
        status: 200,
        delayMs: 0,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 0, message: '真实请求失败，已由 Mock 兜底', data: { source: 'fallback-after-error' } }, null, 2),
        requestHeaders: '',
        requestBody: ''
      },
      hitCount: 0
    }
  ];
}

async function readSettings() {
  const { [STORAGE_SETTINGS]: settings } = await chrome.storage.local.get(STORAGE_SETTINGS);
  return Object.assign({ enabled: true, logHits: true }, settings || {});
}

async function readRules() {
  const { [STORAGE_RULES]: rules } = await chrome.storage.local.get(STORAGE_RULES);
  return Array.isArray(rules) ? rules : [];
}

function toPageRule(rule) {
  return { id: rule.id, name: rule.name, enabled: rule.enabled !== false, match: rule.match, mock: rule.mock };
}

async function getPageState() {
  const [settings, rules] = await Promise.all([readSettings(), readRules()]);
  return { enabled: settings.enabled !== false, rules: rules.filter(r => r.enabled !== false).map(toPageRule) };
}

async function broadcast() {
  const state = await getPageState();
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(tab =>
      tab.id
        ? chrome.tabs.sendMessage(tab.id, { type: 'rules', payload: state }).catch(() => {})
        : Promise.resolve()
    )
  );
  await updateBadge();
}

async function updateBadge() {
  const settings = await readSettings();
  const on = settings.enabled !== false;
  try {
    await chrome.action.setBadgeText({ text: on ? '' : 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ color: on ? '#22c55e' : '#9ca3af' });
    if (on) await chrome.action.setBadgeText({ text: '' });
  } catch (e) {}
}

async function recordHit(hit, sender) {
  if (!hit || !hit.ruleId) return;
  const settings = await readSettings();
  if (settings.logHits === false) return;
  const { [STORAGE_HITS]: hits = [], [STORAGE_RULES]: rules = [] } = await chrome.storage.local.get([
    STORAGE_HITS,
    STORAGE_RULES
  ]);
  const entry = {
    ts: hit.ts || Date.now(),
    ruleId: hit.ruleId,
    ruleName: hit.ruleName || '',
    method: hit.method || '',
    url: hit.url || '',
    kind: hit.kind || 'response',
    status: hit.status || 0,
    tabId: (sender && sender.tab && sender.tab.id) || hit.tabId || 0,
    conds: Array.isArray(hit.conds) ? hit.conds.slice(0, 4) : [],
    reqBody: capText(hit.reqBody, MAX_CAPTURE),
    resBody: capText(hit.resBody, MAX_CAPTURE)
  };
  const nextHits = [entry].concat(hits).slice(0, MAX_HITS);
  const target = rules.find(r => r.id === entry.ruleId);
  if (target) target.hitCount = (target.hitCount || 0) + 1;
  await chrome.storage.local.set({ [STORAGE_HITS]: nextHits, [STORAGE_RULES]: rules });
}

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get([STORAGE_RULES, STORAGE_SETTINGS]);
  if (!Array.isArray(cur[STORAGE_RULES])) {
    await chrome.storage.local.set({ [STORAGE_RULES]: demoRules() });
  }
  if (!cur[STORAGE_SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_SETTINGS]: { enabled: true, logHits: true } });
  }
  broadcast();
});

chrome.runtime.onStartup.addListener(() => { broadcast(); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'getState') {
    getPageState().then(state => sendResponse({ state })).catch(() => sendResponse({ state: null }));
    return true;
  }
  if (msg.type === 'hit') {
    recordHit(msg.payload, sender).catch(() => {});
    return false;
  }
  if (msg.type === 'broadcast') {
    broadcast().catch(() => {});
    return false;
  }
  return false;
});
