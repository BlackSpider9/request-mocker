/* Request Mocker — 页面世界运行时（MAIN world，document_start）
 * 职责：按规则改写 window.fetch / XMLHttpRequest 的请求与响应
 * 判定交给 matcher.js；这里负责取请求体、命中后改写、伪造响应或透传真实响应
 */
(function () {
  'use strict';
  if (window.__REQ_MOCKER__) return;

  var M = window.__RM_MATCHER__;
  if (!M) {
    try { console.warn('[Request Mocker] matcher.js 未加载，拦截已跳过'); } catch (e) {}
    return;
  }

  var PAGE_SOURCE = 'req-mocker-page';
  var BRIDGE_SOURCE = 'req-mocker-bridge';
  /* ready=false 表示规则还没下发到位：此时的请求不会被拦截（诊断时会明确提示） */
  var state = { enabled: false, rules: [], ready: false, readyAt: 0 };

  /* 逐条解释某个请求命中哪条规则、其余规则为什么没中 */
  function diagnose(urlInput, opts) {
    opts = opts || {};
    var method = String(opts.method || 'GET').toUpperCase();
    var url = String(urlInput === undefined || urlInput === null ? '' : urlInput);
    try { url = new URL(url, location.href).href; } catch (e) {}
    var bodyText = null;
    if (typeof opts.body === 'string') bodyText = opts.body;
    else if (opts.body !== undefined && opts.body !== null) bodyText = M.bodyText(opts.body);
    var details = state.rules.map(function (rule) {
      var ex = M.explain(rule, method, url, bodyText);
      var mock = (rule.mock || {});
      return {
        id: rule.id,
        name: rule.name || '未命名规则',
        pass: ex.pass === true,
        pending: ex.pending === true,
        reason: ex.reason,
        mock: {
          mode: mock.mode || 'response',
          status: Number(mock.status) || 200,
          passthrough: mock.passthrough === true,
          replaceOn: (mock.replaceOn && mock.replaceOn.enabled) ? mock.replaceOn.statuses : ''
        }
      };
    });
    var first = null;
    for (var i = 0; i < details.length; i++) {
      if (details[i].pass) { first = details[i]; break; }
    }
    return {
      injected: true,
      ready: state.ready,
      readyAt: state.readyAt,
      enabled: state.enabled,
      ruleCount: state.rules.length,
      method: method,
      url: url,
      bodyProvided: typeof bodyText === 'string',
      matched: first,
      rules: details
    };
  }

  window.__REQ_MOCKER__ = {
    version: '1.6.0',
    info: function () {
      return { enabled: state.enabled, rules: state.rules.length, ready: state.ready, readyAt: state.readyAt };
    },
    /* 页面控制台可直接调用：__REQ_MOCKER__.explain('/api/login', {method:'POST', body:'...'}) */
    explain: diagnose,
    rules: function () { return JSON.parse(JSON.stringify(state.rules)); }
  };

  function post(type, payload) {
    try { window.postMessage({ source: PAGE_SOURCE, type: type, payload: payload || null }, '*'); } catch (e) {}
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || ev.data.source !== BRIDGE_SOURCE) return;
    if (ev.data.type === 'rules' && ev.data.payload) {
      state.enabled = ev.data.payload.enabled !== false;
      state.rules = Array.isArray(ev.data.payload.rules) ? ev.data.payload.rules : [];
      if (!state.ready) {
        state.ready = true;
        state.readyAt = Date.now();
      }
      M.resetCache();
    }
  });

  // 桥接脚本可能尚未就绪，多次握手
  [0, 60, 300, 1200].forEach(function (ms) { setTimeout(function () { post('ready'); }, ms); });

  /* ---------------- 规则选择 ---------------- */
  function selectRule(method, url, bodyText) {
    if (!state.enabled) return { rule: null, needBody: false };
    var needBody = false;
    for (var i = 0; i < state.rules.length; i++) {
      var verdict = M.evaluate(state.rules[i], method, url, bodyText);
      if (verdict === true) return { rule: state.rules[i], needBody: false };
      if (verdict === null) needBody = true;
    }
    return { rule: null, needBody: needBody };
  }

  /* ---------------- 通用工具 ---------------- */
  function wait(ms) {
    ms = Number(ms) || 0;
    return ms > 0 ? new Promise(function (r) { setTimeout(r, ms); }) : Promise.resolve();
  }
  /* 日志要带上请求体与响应体，但消息通道和 storage 都不适合塞大 body，统一限长 */
  var MAX_CAPTURE = 4096;
  function capText(text, max) {
    if (text === undefined || text === null) return '';
    if (typeof text !== 'string' || !text) return '';
    return text.length > max ? text.slice(0, max) : text;
  }
  /* 透传保留真实响应时，clone 一份读 body 给日志，不影响页面消费原响应 */
  function readRealBody(res) {
    try {
      if (!res || typeof res.clone !== 'function') return Promise.resolve('');
      return res.clone().text().then(
        function (t) { return capText(t, MAX_CAPTURE); },
        function () { return ''; }
      );
    } catch (e) {
      return Promise.resolve('');
    }
  }
  function report(rule, info, kind, status, captured) {
    var cap = captured || {};
    post('hit', {
      ruleId: rule.id,
      ruleName: rule.name || '未命名规则',
      method: String(info.method || 'GET').toUpperCase(),
      url: info.url,
      kind: kind,
      status: status || 0,
      conds: M.describe(rule),
      reqBody: capText(cap.reqBody, MAX_CAPTURE),
      resBody: capText(cap.resBody, MAX_CAPTURE),
      ts: Date.now()
    });
  }
  function mergeHeaders(base, extra) {
    var out = {};
    function absorb(h) {
      if (!h) return;
      if (typeof Headers !== 'undefined' && h instanceof Headers) h.forEach(function (v, k) { out[k] = v; });
      else if (Array.isArray(h)) h.forEach(function (p) { if (p && p.length === 2) out[p[0]] = p[1]; });
      else if (typeof h === 'object') Object.keys(h).forEach(function (k) { out[k] = h[k]; });
    }
    absorb(base); absorb(extra);
    return out;
  }
  function stringifyBody(body) {
    if (body === undefined || body === null) return '';
    if (typeof body === 'string') return body;
    try { return JSON.stringify(body); } catch (e) { return String(body); }
  }
  function responseConfig(mock) {
    var status = Number(mock.status) || 200;
    if (status < 200 || status > 599) status = 200;
    var headers = new Headers();
    var h = mock.headers;
    if (typeof h === 'string') { try { h = JSON.parse(h); } catch (e) { h = {}; } }
    Object.keys(h || {}).forEach(function (k) { try { headers.set(k, String(h[k])); } catch (e) {} });
    if (!headers.has('content-type')) headers.set('content-type', 'application/json;charset=UTF-8');
    return { status: status, headers: headers, body: stringifyBody(mock.body) };
  }
  function buildFetchResponse(status, statusText, headers, body) {
    var payload = (status === 204 || status === 304) ? null : body;
    try {
      return new Response(payload, { status: status, statusText: statusText || '', headers: headers });
    } catch (e) {
      return new Response(payload, { status: 200, headers: headers });
    }
  }
  function rewriteRequest(input, init, mock) {
    if (typeof Request !== 'undefined' && input instanceof Request) {
      var next = {};
      var merged = mergeHeaders(input.headers, mock.requestHeaders);
      if (Object.keys(merged).length) next.headers = merged;
      if (mock.requestBody !== undefined && mock.requestBody !== null && mock.requestBody !== '') {
        next.body = stringifyBody(mock.requestBody);
      }
      return [new Request(input, next)];
    }
    var nextInit = Object.assign({}, init || {});
    var merged2 = mergeHeaders(init && init.headers, mock.requestHeaders);
    if (Object.keys(merged2).length) nextInit.headers = merged2;
    if (mock.requestBody !== undefined && mock.requestBody !== null && mock.requestBody !== '') {
      nextInit.body = stringifyBody(mock.requestBody);
    }
    return [input, nextInit];
  }

  /* ---------------- fetch ---------------- */
  function describeFetch(input, init) {
    var method = 'GET', url = '';
    if (typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)) {
      url = String(input);
      try { url = new URL(url, location.href).href; } catch (e) {}
      method = (init && init.method) || 'GET';
    } else if (input && typeof input === 'object' && input.url) {
      url = String(input.url);
      try { url = new URL(url, location.href).href; } catch (e) {}
      method = input.method || (init && init.method) || 'GET';
    }
    return { method: method, url: url };
  }

  function bodySourceOf(input, init) {
    if (init && init.body !== undefined && init.body !== null) {
      var t = M.bodyText(init.body);
      if (t !== null) return { text: t, asyncText: null };
      return { text: null, asyncText: function () { return M.bodyTextAsync(init.body); } };
    }
    if (typeof Request !== 'undefined' && input instanceof Request && input.body !== null) {
      var p = null;
      try { p = input.clone().text(); } catch (e) { p = null; }
      if (p) {
        return {
          text: null,
          asyncText: function () { return p.then(null, function () { return null; }); }
        };
      }
      return { text: null, asyncText: null };
    }
    return { text: '', asyncText: null };
  }

  function runFetch(ctx, args, info, rule, reqText) {
    if (!rule) return nativeFetch.apply(ctx, args);

    var mock = rule.mock || {};
    var mode = mock.mode || 'response';
    var applyReq = mode === 'request' || mode === 'both';
    var applyRes = mode === 'response' || mode === 'both';
    var nextArgs = [args[0], args[1]];
    var captured = { reqBody: capText(reqText, MAX_CAPTURE), resBody: '' };

    if (applyReq) {
      try { nextArgs = rewriteRequest(args[0], args[1], mock); } catch (e) { nextArgs = [args[0], args[1]]; }
      if (mock.requestBody !== undefined && mock.requestBody !== null && mock.requestBody !== '') {
        captured.reqBody = capText(stringifyBody(mock.requestBody), MAX_CAPTURE);
      }
      report(rule, info, 'request', 0, captured);
    }

    // 不透明响应（no-cors）不能直接返回，需要真实发一次
    if (applyRes && !mock.passthrough) {
      return wait(mock.delayMs).then(function () {
        var cfg = responseConfig(mock);
        captured.resBody = capText(cfg.body, MAX_CAPTURE);
        report(rule, info, 'response', cfg.status, captured);
        return buildFetchResponse(cfg.status, String(mock.statusText || ''), cfg.headers, cfg.body);
      });
    }

    var promise = nativeFetch.apply(ctx, nextArgs);
    if (!applyRes) return promise;

    // 透传：真实请求照发，按状态码决定替换还是保留
    return promise.then(function (real) {
      return wait(mock.delayMs).then(function () {
        if (!M.replaceOnMatch(mock, real.status)) {
          return readRealBody(real).then(function (text) {
            captured.resBody = text;
            report(rule, info, 'passthrough', real.status, captured);
            return real;
          });
        }
        var cfg = responseConfig(mock);
        captured.resBody = capText(cfg.body, MAX_CAPTURE);
        report(rule, info, 'response', cfg.status, captured);
        return buildFetchResponse(cfg.status, String(mock.statusText || ''), cfg.headers, cfg.body);
      });
    });
  }

  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      var ctx = this;
      var args = arguments;
      if (!state.enabled) return nativeFetch.apply(ctx, args);

      var info = describeFetch(input, init);
      var src = bodySourceOf(input, init);
      var sel = selectRule(info.method, info.url, src.text);
      if (sel.rule) return runFetch(ctx, args, info, sel.rule, src.text);

      if (sel.needBody && src.asyncText) {
        // 只捕获「读取请求体」的失败；后续请求错误原样抛给页面，避免二次发送
        return Promise.resolve()
          .then(src.asyncText)
          .then(
            function (text) { return typeof text === 'string' ? text : null; },
            function () { return null; }
          )
          .then(function (text) {
            var again = selectRule(info.method, info.url, text);
            return runFetch(ctx, args, info, again.rule, text);
          });
      }
      return nativeFetch.apply(ctx, args);
    };
  }

  /* ---------------- XMLHttpRequest ---------------- */
  var XHRProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHRProto) {
    var nativeOpen = XHRProto.open;
    var nativeSend = XHRProto.send;
    var nativeSetHeader = XHRProto.setRequestHeader;
    var nativeAbort = XHRProto.abort;

    function lock(obj, key, value) {
      try {
        Object.defineProperty(obj, key, { configurable: true, get: function () { return value; }, set: function () {} });
      } catch (e) {}
    }

    XHRProto.open = function (method, url) {
      try {
        this.__rm = { method: method || 'GET', url: new URL(String(url), location.href).href };
        this.__rmh = {};
        this.__rmAborted = false;
      } catch (e) {}
      return nativeOpen.apply(this, arguments);
    };

    XHRProto.setRequestHeader = function (name, value) {
      try { (this.__rmh = this.__rmh || {})[String(name)] = String(value); } catch (e) {}
      return nativeSetHeader.apply(this, arguments);
    };

    XHRProto.abort = function () {
      try { this.__rmAborted = true; } catch (e) {}
      return nativeAbort.apply(this, arguments);
    };

    function xhrPayload(bodyText, responseType, contentType) {
      var rt = responseType || '';
      if (rt === 'json') { try { return JSON.parse(bodyText); } catch (e) { return null; } }
      if (rt === 'arraybuffer') return new TextEncoder().encode(bodyText).buffer;
      if (rt === 'blob') return new Blob([bodyText], { type: contentType || 'application/json' });
      return bodyText;
    }

    /* result: { status, statusText, headers, body, real, url } */
    function applyXhrResult(xhr, info, rule, result, reqText) {
      var rt = xhr.responseType || '';
      var mock = rule.mock || {};
      setTimeout(function () {
        if (xhr.__rmAborted) return;
        var headerText = '';
        try { result.headers.forEach(function (v, k) { headerText += k + ': ' + v + '\r\n'; }); } catch (e) {}
        var contentType = '';
        try { contentType = result.headers.get('content-type') || ''; } catch (e) {}
        lock(xhr, 'readyState', 4);
        lock(xhr, 'status', result.status);
        lock(xhr, 'statusText', result.statusText || 'OK');
        lock(xhr, 'responseURL', result.url || info.url);
        lock(xhr, 'responseText', (rt === '' || rt === 'text') ? result.body : '');
        lock(xhr, 'response', xhrPayload(result.body, rt, contentType));
        lock(xhr, 'getAllResponseHeaders', function () { return headerText; });
        lock(xhr, 'getResponseHeader', function (name) {
          var v = null;
          try { v = result.headers.get(String(name).toLowerCase()); } catch (e) {}
          return v === null || v === undefined ? null : v;
        });
        report(rule, info, result.real ? 'passthrough' : 'response', result.status, {
          reqBody: reqText,
          resBody: capText(result.body, MAX_CAPTURE)
        });
        try { xhr.dispatchEvent(new Event('readystatechange')); } catch (e) {}
        try { xhr.dispatchEvent(new ProgressEvent('load')); } catch (e) {}
        try { xhr.dispatchEvent(new ProgressEvent('loadend')); } catch (e) {}
      }, Number(mock.delayMs) || 0);
    }

    /* 透传：XHR 无法「先发后改」，改用 fetch 发出同一个真实请求，再按状态码决定响应 */
    function relayXhr(xhr, info, sendBody, rule, reqText) {
      var mock = rule.mock || {};
      var mode = mock.mode || 'response';
      var applyReq = mode === 'request' || mode === 'both';
      var method = String(info.method || 'GET').toUpperCase();
      var headers = {};
      var rt = xhr.responseType || '';

      Object.keys(xhr.__rmh || {}).forEach(function (k) { headers[k] = xhr.__rmh[k]; });
      var outBody = sendBody;
      var loggedReq = capText(reqText, MAX_CAPTURE);
      if (applyReq) {
        var rh = mock.requestHeaders || {};
        Object.keys(rh).forEach(function (k) { headers[k] = String(rh[k]); });
        if (mock.requestBody !== undefined && mock.requestBody !== null && mock.requestBody !== '') {
          outBody = stringifyBody(mock.requestBody);
          loggedReq = capText(outBody, MAX_CAPTURE);
        }
        report(rule, info, 'request', 0, { reqBody: loggedReq });
      }

      var init = { method: method, headers: headers, credentials: xhr.withCredentials ? 'include' : 'same-origin' };
      if (method !== 'GET' && method !== 'HEAD' && outBody !== undefined && outBody !== null) init.body = outBody;

      var fail = function (type) {
        if (xhr.__rmAborted) return;
        try { xhr.dispatchEvent(new ProgressEvent(type)); } catch (e) {}
      };

      nativeFetch.call(window, info.url, init)
        .then(function (res) {
          return res.text().then(function (text) { return { res: res, text: text }; });
        })
        .then(function (r) {
          if (xhr.__rmAborted) return;
          var realStatus = r.res.status;
          if (!M.replaceOnMatch(mock, realStatus)) {
            applyXhrResult(xhr, info, rule, {
              status: realStatus,
              statusText: r.res.statusText,
              headers: r.res.headers,
              body: r.text,
              real: true,
              url: r.res.url || info.url
            }, loggedReq);
            return;
          }
          var cfg = responseConfig(mock);
          applyXhrResult(xhr, info, rule, {
            status: cfg.status,
            statusText: String(mock.statusText || 'OK'),
            headers: cfg.headers,
            body: cfg.body,
            real: false
          }, loggedReq);
        })
        .catch(function () { fail('error'); });

      return undefined;
    }

    function runXhr(xhr, info, sendBody, rule, reqText) {
      var mock = rule.mock || {};
      var mode = mock.mode || 'response';
      var loggedReq = capText(reqText, MAX_CAPTURE);

      if (mock.passthrough) return relayXhr(xhr, info, sendBody, rule, reqText);

      if (mode === 'request' || mode === 'both') {
        var rh = mock.requestHeaders || {};
        Object.keys(rh).forEach(function (k) {
          try { nativeSetHeader.call(xhr, k, String(rh[k])); } catch (e) {}
        });
        if (mock.requestBody !== undefined && mock.requestBody !== null && mock.requestBody !== '') {
          sendBody = stringifyBody(mock.requestBody);
          loggedReq = capText(sendBody, MAX_CAPTURE);
        }
        report(rule, info, 'request', 0, { reqBody: loggedReq });
      }

      if (mode === 'request') return nativeSend.call(xhr, sendBody);

      var cfg = responseConfig(mock);
      applyXhrResult(xhr, info, rule, {
        status: cfg.status,
        statusText: String(mock.statusText || 'OK'),
        headers: cfg.headers,
        body: cfg.body,
        real: false
      }, loggedReq);
      return undefined;
    }

    XHRProto.send = function (body) {
      var xhr = this;
      var info = xhr.__rm;
      var args = arguments;
      if (!info || !state.enabled) return nativeSend.apply(this, args);

      var text = M.bodyText(body);
      var sel = selectRule(info.method, info.url, text);
      if (sel.rule) return runXhr(xhr, info, body, sel.rule, text);

      if (sel.needBody && text === null) {
        var fallback = function () {
          try { nativeSend.apply(xhr, args); } catch (e) {}
        };
        M.bodyTextAsync(body).then(
          function (t) {
            var again = selectRule(info.method, info.url, typeof t === 'string' ? t : null);
            if (!again.rule) return fallback();
            try { runXhr(xhr, info, body, again.rule, typeof t === 'string' ? t : null); } catch (e) { fallback(); }
          },
          fallback
        );
        return undefined;
      }

      return nativeSend.apply(this, args);
    };
  }
})();
