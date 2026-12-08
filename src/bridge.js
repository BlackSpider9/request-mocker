/* Request Mocker — 桥接脚本（隔离世界）
 * 职责：把后台的规则下发给页面世界，把页面命中事件回传后台
 */
(function () {
  'use strict';
  var PAGE_SOURCE = 'req-mocker-page';
  var BRIDGE_SOURCE = 'req-mocker-bridge';
  var lastState = null;

  function send(msg) {
    try {
      var p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(function () {});
      return p || Promise.resolve(null);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function push(payload) {
    if (!payload) return;
    lastState = payload;
    try { window.postMessage({ source: BRIDGE_SOURCE, type: 'rules', payload: payload }, '*'); } catch (e) {}
  }

  /* 直接读 storage：不必唤醒 service worker，首屏下发快得多 */
  function localState() {
    return new Promise(function resolve_(resolve) {
      try {
        chrome.storage.local.get(['rm_rules', 'rm_settings'], function (data) {
          if (chrome.runtime.lastError) return resolve(null);
          var settings = (data && data.rm_settings) || {};
          var rules = data && data.rm_rules;
          if (!Array.isArray(rules)) rules = [];
          resolve({
            enabled: settings.enabled !== false,
            rules: rules
              .filter(function (r) { return r && r.enabled !== false; })
              .map(function (r) {
                return { id: r.id, name: r.name, enabled: r.enabled !== false, match: r.match, mock: r.mock };
              })
          });
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || ev.data.source !== PAGE_SOURCE) return;
    if (ev.data.type === 'ready') {
      if (lastState) push(lastState);
      localState().then(function (st) {
        if (st) push(st);
      }).catch(function () {});
      send({ type: 'getState' }).then(function (res) {
        if (res && res.state) push(res.state);
      }).catch(function () {});
    } else if (ev.data.type === 'hit') {
      send({ type: 'hit', payload: ev.data.payload });
    }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return false;
    if (msg.type === 'rules') {
      push(msg.payload);
      return false;
    }
    /* 弹窗诊断用来确认隔离世界的 content script 还活着 */
    if (msg.type === 'ping') {
      sendResponse({
        ok: true,
        ready: !!lastState,
        ruleCount: lastState && lastState.rules ? lastState.rules.length : 0,
        enabled: !!(lastState && lastState.enabled)
      });
      return false;
    }
    return false;
  });
})();
