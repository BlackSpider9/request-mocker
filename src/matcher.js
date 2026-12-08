/* Request Mocker — 匹配内核（纯函数，无 DOM 依赖）
 *
 * 同一份代码被三处复用，保证「判定命中」的行为完全一致：
 *   1. src/inject.js   页面世界（MAIN），真正决定是否拦截
 *   2. 扩展页面        规则表单校验、条件摘要、导入时归一化
 *   3. test/*.js       Node vm 自动化测试
 *
 * 判定顺序（任一不满足即换下一条规则）：
 *   method → URL → query 条件 → 请求体条件
 */
(function (root) {
  'use strict';
  if (!root || root.__RM_MATCHER__) return;

  var VERSION = '1.6.0';
  var QUERY_OPS = ['equals', 'notEquals', 'contains', 'regex', 'exists', 'missing'];
  var TEXT_TYPES = ['wildcard', 'contains', 'regex'];
  var QUERY_OP_LABEL = { equals: '等于', notEquals: '不等于', contains: '包含', regex: '匹配正则', exists: '存在', missing: '不存在' };
  var TEXT_TYPE_LABEL = { regex: '正则', contains: '包含', wildcard: '通配符' };

  /* ---------------- 正则编译（带缓存） ---------------- */
  var cache = Object.create(null);
  var cacheCount = 0;

  function resetCache() {
    cache = Object.create(null);
    cacheCount = 0;
  }
  function escapeReg(s) {
    return String(s).replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  /* type: regex 原样 | wildcard 整串通配 | contains 字面子串 */
  function compile(type, pattern, ignoreCase) {
    var key = type + '|' + (ignoreCase ? 'i' : 's') + '|' + pattern;
    if (key in cache) return cache[key];
    var re = null;
    var flags = ignoreCase ? 'i' : '';
    try {
      if (type === 'regex') {
        re = new RegExp(pattern, flags);
      } else if (type === 'wildcard') {
        re = new RegExp('^' + escapeReg(pattern).replace(/\*/g, '.*').replace(/\?/g, '.') + '$', flags);
      } else {
        re = new RegExp(escapeReg(pattern), flags); // 字面包含：不解释元字符
      }
    } catch (e) {
      re = null;
    }
    if (cacheCount > 300) resetCache();
    cache[key] = re;
    cacheCount++;
    return re;
  }

  function textMatches(text, type, pattern, ignoreCase) {
    var t = text === undefined || text === null ? '' : String(text);
    var p = pattern === undefined || pattern === null ? '' : String(pattern);
    if (!p || p === '*') return true;
    var re = compile(TEXT_TYPES.indexOf(type) === -1 ? 'regex' : type, p, !!ignoreCase);
    return !!re && re.test(t);
  }

  function urlMatches(type, pattern, url) {
    if (!pattern || pattern === '*') return true;
    if (type === 'regex') {
      var re = compile('regex', pattern, false);
      return !!re && re.test(String(url));
    }
    if (type === 'contains') {
      var c = compile('contains', pattern, false);
      return !!c && c.test(String(url));
    }
    var w = compile('wildcard', pattern, false);
    return !!w && w.test(String(url));
  }

  /* ---------------- query 参数 ---------------- */
  function safeDecode(s) {
    try {
      return decodeURIComponent(String(s).replace(/\+/g, ' '));
    } catch (e) {
      return String(s);
    }
  }

  function parseQuery(url) {
    var pairs = [];
    var s = String(url == null ? '' : url);
    try {
      var u = new URL(s);
      u.searchParams.forEach(function (v, k) {
        pairs.push([k, v]);
      });
      return pairs;
    } catch (e) {}
    var qi = s.indexOf('?');
    if (qi === -1) return pairs;
    var rest = s.slice(qi + 1);
    var hi = rest.indexOf('#');
    if (hi !== -1) rest = rest.slice(0, hi);
    rest.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      pairs.push(i === -1 ? [safeDecode(kv), ''] : [safeDecode(kv.slice(0, i)), safeDecode(kv.slice(i + 1))]);
    });
    return pairs;
  }

  function queryValues(pairs, key) {
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === key) out.push(pairs[i][1]);
    }
    return out;
  }

  /* 单条 query 条件；空条件行视为不约束 */
  function condPass(cond, pairs) {
    if (!cond || !cond.key) return true;
    var key = String(cond.key);
    var op = QUERY_OPS.indexOf(cond.op) === -1 ? 'equals' : cond.op;
    var want = cond.value === undefined || cond.value === null ? '' : String(cond.value);
    var ic = !!cond.ignoreCase;
    var vals = queryValues(pairs, key);
    var i;

    if (op === 'exists') return vals.length > 0;
    if (op === 'missing') return vals.length === 0;
    if (!vals.length) return false;

    if (op === 'equals') {
      for (i = 0; i < vals.length; i++) {
        if (ic ? vals[i].toLowerCase() === want.toLowerCase() : vals[i] === want) return true;
      }
      return false;
    }
    if (op === 'notEquals') {
      for (i = 0; i < vals.length; i++) {
        if (ic ? vals[i].toLowerCase() === want.toLowerCase() : vals[i] === want) return false;
      }
      return true;
    }
    if (op === 'contains') {
      for (i = 0; i < vals.length; i++) {
        if (textMatches(vals[i], 'contains', want, ic)) return true;
      }
      return false;
    }
    if (op === 'regex') {
      for (i = 0; i < vals.length; i++) {
        if (textMatches(vals[i], 'regex', want, ic)) return true;
      }
      return false;
    }
    return false;
  }

  function queryPass(conds, logic, pairs) {
    var list = [];
    for (var i = 0; i < (conds || []).length; i++) {
      if (conds[i] && conds[i].key) list.push(conds[i]);
    }
    if (!list.length) return true;
    var j;
    if (logic === 'or') {
      for (j = 0; j < list.length; j++) if (condPass(list[j], pairs)) return true;
      return false;
    }
    for (j = 0; j < list.length; j++) if (!condPass(list[j], pairs)) return false;
    return true;
  }

  /* ---------------- 请求体 ---------------- */
  function pickPath(json, path) {
    if (!path) return json;
    var cur = json;
    var segs = String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(function (s) {
      return s !== '';
    });
    for (var i = 0; i < segs.length; i++) {
      if (cur === null || cur === undefined) return undefined;
      var seg = segs[i];
      if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
      else if (typeof cur === 'object') cur = cur[seg];
      else return undefined;
    }
    return cur;
  }

  /* 同步提取请求体文本；返回 null 表示需要异步读取（Blob / File / Document 等） */
  function bodyText(body) {
    if (body === undefined || body === null) return '';
    if (typeof body === 'string') return body;
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      var parts = [];
      try {
        body.forEach(function (v, k) {
          parts.push(k + '=' + (typeof v === 'string' ? v : (v && v.name) || ''));
        });
      } catch (e) {}
      return parts.join('&');
    }
    if (typeof ArrayBuffer !== 'undefined') {
      var isBuf = body instanceof ArrayBuffer;
      var isView = typeof ArrayBuffer.isView === 'function' && ArrayBuffer.isView(body);
      if (isBuf || isView) {
        try {
          return new TextDecoder().decode(body);
        } catch (e) {
          return null;
        }
      }
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) return null;
    if (typeof Document !== 'undefined' && body instanceof Document) return null;
    if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return null;
    try {
      return JSON.stringify(body);
    } catch (e) {
      return null;
    }
  }

  function bodyTextAsync(body) {
    if (body === undefined || body === null) return Promise.resolve('');
    var sync = bodyText(body);
    if (sync !== null) return Promise.resolve(sync);
    try {
      if (typeof Blob !== 'undefined' && body instanceof Blob && typeof body.text === 'function') {
        return body.text();
      }
    } catch (e) {}
    return Promise.resolve(null);
  }

  function bodySubject(spec, text) {
    var path = spec && spec.path ? String(spec.path).trim() : '';
    if (!path) return text;
    var json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      return null;
    }
    var v = pickPath(json, path);
    if (v === undefined) return null;
    if (v === null) return 'null';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }

  /* 返回 true / false / null（请求体未知，需异步） */
  function bodyPass(spec, text) {
    if (!spec || !spec.enabled) return true;
    var pattern = spec.pattern === undefined || spec.pattern === null ? '' : String(spec.pattern);
    if (!pattern) return true;
    if (typeof text !== 'string') return null;
    var subject = bodySubject(spec, text);
    if (subject === null) return false;
    return textMatches(subject, spec.matchType, pattern, !!spec.ignoreCase);
  }

  /* ---------------- 真实状态码过滤（透传模式下决定是否替换） ---------------- */
  /* 解析 "400,500-599" 之类的写法；非法片段忽略 */
  function parseStatusList(input) {
    var parts = Array.isArray(input) ? input : String(input === undefined || input === null ? '' : input).split(/[,，;；\s]+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = String(parts[i]).trim();
      if (!p) continue;
      var m = /^(\d{3})\s*[-~至]\s*(\d{3})$/.exec(p);
      if (m) {
        var a = Number(m[1]), b = Number(m[2]);
        if (a > b) { var t = a; a = b; b = t; }
        out.push([a, b]);
        continue;
      }
      if (/^\d{3}$/.test(p)) out.push([Number(p), Number(p)]);
    }
    return out;
  }

  function statusListMatches(list, status) {
    var s = Number(status);
    for (var i = 0; i < (list || []).length; i++) {
      if (s >= list[i][0] && s <= list[i][1]) return true;
    }
    return false;
  }

  /* 未开启过滤 / 未填状态码 → 总是替换 */
  function replaceOnMatch(mock, status) {
    var spec = mock && mock.replaceOn;
    if (!spec || !spec.enabled) return true;
    var list = parseStatusList(spec.statuses);
    if (!list.length) return true;
    return statusListMatches(list, status);
  }

  function hasBodyCond(rule) {
    var b = rule && rule.match && rule.match.body;
    return !!(b && b.enabled && b.pattern);
  }

  /* ---------------- 总判定 ---------------- */
  function evaluate(rule, method, url, bodyTextValue) {
    if (!rule || rule.enabled === false) return false;
    var m = rule.match || {};
    var mm = String(m.method || '*').toUpperCase();
    if (mm !== '*' && mm !== String(method || 'GET').toUpperCase()) return false;
    if (!urlMatches(m.matchType || 'wildcard', m.url || '*', url)) return false;
    if (!queryPass(m.query, m.queryLogic || 'and', parseQuery(url))) return false;
    return bodyPass(m.body, bodyTextValue);
  }

  /* ---------------- 逐条解释（诊断用） ---------------- */
  /* 返回 { pass, pending?, reason }：pass 为 true 表示命中；pending 表示需先读请求体 */
  function explain(rule, method, url, bodyTextValue) {
    if (!rule) return { pass: false, reason: '规则为空' };
    if (rule.enabled === false) return { pass: false, reason: '规则已停用' };
    var m = rule.match || {};
    var mm = String(m.method || '*').toUpperCase();
    var reqMethod = String(method || 'GET').toUpperCase();
    if (mm !== '*' && mm !== reqMethod) {
      return { pass: false, reason: '方法不匹配：规则是 ' + mm + '，请求是 ' + reqMethod };
    }
    var type = m.matchType || 'wildcard';
    var pattern = m.url || '*';
    if (!urlMatches(type, pattern, url)) {
      return {
        pass: false,
        reason: 'URL 不匹配：' + (TEXT_TYPE_LABEL[type] || '通配符') + '「' + String(pattern) + '」未匹配 ' + String(url)
      };
    }
    if (!queryPass(m.query, m.queryLogic || 'and', parseQuery(url))) {
      return { pass: false, reason: 'query 条件未满足：' + (queryText(m.query, m.queryLogic) || '（无条件）') };
    }
    var bp = bodyPass(m.body, bodyTextValue);
    if (bp === null) {
      return { pass: false, pending: true, reason: '请求体条件待判定：请求体还没读出来（传 body 后再看）' };
    }
    if (!bp) {
      return {
        pass: false,
        reason: '请求体不满足：' + (m.body && m.body.pattern ? String(m.body.pattern) : '')
      };
    }
    return { pass: true, reason: '命中' };
  }

  function describe(rule) {
    var m = (rule && rule.match) || {};
    var chips = [];
    var qs = [];
    for (var i = 0; i < (m.query || []).length; i++) {
      if (m.query[i] && m.query[i].key) qs.push(m.query[i]);
    }
    if (qs.length) chips.push('query ' + qs.length + ' 条' + (m.queryLogic === 'or' ? ' OR' : ' AND'));
    if (m.body && m.body.enabled && m.body.pattern) {
      chips.push('请求体' + (TEXT_TYPE_LABEL[m.body.matchType] || '正则') + (m.body.path ? '·' + m.body.path : ''));
    }
    var mock = (rule && rule.mock) || {};
    if (mock.passthrough) {
      var ro = mock.replaceOn;
      chips.push('透传' + (ro && ro.enabled && ro.statuses ? '·' + ro.statuses : ''));
    }
    return chips;
  }

  function queryText(conds, logic) {
    var list = (conds || []).filter(function (c) {
      return c && c.key;
    });
    if (!list.length) return '';
    return list
      .map(function (c) {
        return c.key + ' ' + (QUERY_OP_LABEL[c.op] || '等于') + ' ' + (c.value === undefined ? '' : c.value);
      })
      .join(logic === 'or' ? ' 或 ' : ' 且 ');
  }

  function normalize(rule) {
    var r = rule && typeof rule === 'object' ? JSON.parse(JSON.stringify(rule)) : {};
    var m = r.match || {};
    r.match = {
      method: m.method || '*',
      url: m.url || '',
      matchType: m.matchType || 'wildcard',
      queryLogic: m.queryLogic === 'or' ? 'or' : 'and',
      query: Array.isArray(m.query)
        ? m.query.filter(function (c) {
            return c && c.key;
          }).map(function (c) {
            return {
              key: String(c.key),
              op: QUERY_OPS.indexOf(c.op) === -1 ? 'equals' : c.op,
              value: c.value === undefined || c.value === null ? '' : String(c.value),
              ignoreCase: !!c.ignoreCase
            };
          })
        : [],
      body: {
        enabled: !!(m.body && m.body.enabled),
        matchType: TEXT_TYPES.indexOf(m.body && m.body.matchType) === -1 ? 'regex' : m.body.matchType,
        pattern: (m.body && m.body.pattern) || '',
        path: (m.body && m.body.path) || '',
        ignoreCase: !!(m.body && m.body.ignoreCase)
      }
    };
    var mock = r.mock || {};
    r.mock = Object.assign(
      {
        mode: 'response',
        status: 200,
        delayMs: 0,
        headers: { 'content-type': 'application/json' },
        body: '',
        requestHeaders: '',
        requestBody: '',
        passthrough: false,
        replaceOn: { enabled: false, statuses: '' }
      },
      mock
    );
    r.mock.replaceOn = {
      enabled: !!(mock.replaceOn && mock.replaceOn.enabled),
      statuses: mock.replaceOn && mock.replaceOn.statuses !== undefined ? String(mock.replaceOn.statuses) : ''
    };
    if (!r.id) r.id = 'rule-' + Date.now().toString(36);
    if (r.enabled === undefined) r.enabled = true;
    r.hitCount = r.hitCount || 0;
    return r;
  }

  root.__RM_MATCHER__ = {
    version: VERSION,
    QUERY_OPS: QUERY_OPS.slice(),
    TEXT_TYPES: TEXT_TYPES.slice(),
    QUERY_OP_LABEL: QUERY_OP_LABEL,
    TEXT_TYPE_LABEL: TEXT_TYPE_LABEL,
    compile: compile,
    resetCache: resetCache,
    textMatches: textMatches,
    urlMatches: urlMatches,
    parseQuery: parseQuery,
    queryValues: queryValues,
    condPass: condPass,
    queryPass: queryPass,
    pickPath: pickPath,
    bodyText: bodyText,
    bodyTextAsync: bodyTextAsync,
    bodySubject: bodySubject,
    bodyPass: bodyPass,
    hasBodyCond: hasBodyCond,
    parseStatusList: parseStatusList,
    statusListMatches: statusListMatches,
    replaceOnMatch: replaceOnMatch,
    evaluate: evaluate,
    explain: explain,
    describe: describe,
    queryText: queryText,
    normalize: normalize
  };
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
