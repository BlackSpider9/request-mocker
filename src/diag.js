/* Request Mocker — 弹窗诊断逻辑（纯函数，不碰 DOM，Node 测试可直接跑）
 * 输入是各来源的原始事实（标签页、存储、页面世界、桥接、命中记录），
 * 输出是可直接渲染的检查项、汇总和报告文本。
 */
(function (root) {
  'use strict';

  var RESTRICTED = [
    ['chrome://', 'Chrome 内部页面（chrome://）'],
    ['edge://', 'Edge 内部页面（edge://）'],
    ['about:', '浏览器内部页面（about:）'],
    ['devtools://', '开发者工具页面'],
    ['chrome-extension://', '扩展自身的页面'],
    ['moz-extension://', '扩展自身的页面'],
    ['https://chromewebstore.google.com', 'Chrome 应用商店'],
    ['https://chrome.google.com/webstore', 'Chrome 应用商店']
  ];

  function restrictedPage(url) {
    var u = String(url || '');
    for (var i = 0; i < RESTRICTED.length; i++) {
      if (u.indexOf(RESTRICTED[i][0]) === 0) return RESTRICTED[i][1];
    }
    return null;
  }

  function isFilePage(url) {
    return String(url || '').indexOf('file://') === 0;
  }

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function fmtTime(ts) {
    if (!ts) return '未知时间';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '未知时间';
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function shortUrl(url) {
    var u = String(url || '');
    if (u.length <= 64) return u;
    return u.slice(0, 61) + '…';
  }

  var KIND_LABEL = {
    response: '返回 mock',
    request: '改写请求',
    passthrough: '透传后替换',
    keep: '保留真实',
    error: '已拦截'
  };

  function kindText(kind) {
    return KIND_LABEL[kind] || kind || '命中';
  }

  /* 把 mock 配置翻译成一句人话 */
  function mockSummary(mock) {
    mock = mock || {};
    var mode = mock.mode || 'response';
    var status = Number(mock.status) || 200;
    if (mode === 'request') return '只改写请求，响应仍走真实网络';
    var head;
    if (mock.passthrough) {
      var ro = mock.replaceOn;
      head =
        ro && ro.enabled && ro.statuses
          ? '透传真实请求，真实状态码为 ' + ro.statuses + ' 时替换成 ' + status
          : '透传真实请求，结果总是替换成 ' + status;
    } else {
      head = '直接返回 ' + status;
    }
    return mode === 'both' ? '改写请求 + ' + head : head;
  }

  /* 检查项 level：ok | warn | bad */
  function checks(input) {
    input = input || {};
    var tab = input.tab || {};
    var storage = input.storage || {};
    var page = input.page || null;
    var bridge = input.bridge || null;
    var out = [];

    function add(level, title, detail) {
      out.push({ level: level, title: title, detail: detail || '' });
    }

    var restricted = restrictedPage(tab.url);
    if (restricted) {
      add('bad', '当前标签页是受限页面', restricted + ' 不允许扩展注入脚本，请切到普通 http/https 网页再诊断。');
      return out;
    }
    if (!tab.url) {
      add('bad', '没有拿到当前标签页地址', '把要调试的网页切到前台，再点一次「运行诊断」。');
      return out;
    }

    var storageOn = storage.enabled !== false;
    var active = Number(storage.rulesActive || 0);
    var total = Number(storage.rulesTotal || 0);

    /* 1. 页面世界注入 */
    if (input.error && !page) {
      add('bad', '注入页面世界失败', '浏览器返回：' + String(input.error));
    } else if (!page || page.injected !== true) {
      add(
        'bad',
        '页面里没有 __REQ_MOCKER__',
        isFilePage(tab.url)
          ? '这是 file:// 页面。需要在扩展详情页打开「允许访问文件网址」，然后刷新页面。'
          : '常见原因：扩展安装或更新后页面没刷新；Chrome 低于 111 时 world:"MAIN" 会被忽略；页面在注入前就缓存了 fetch。先刷新页面重试。'
      );
    } else {
      add('ok', '页面世界已注入', '运行时版本 ' + (page.version || '未知'));
    }

    /* 2. 全局开关 */
    if (!storageOn) add('warn', '全局开关处于暂停状态', '所有请求都走真实网络，点弹窗顶部开关启用后重新诊断。');
    else add('ok', '全局开关已启用', '');

    /* 3. 规则数量 */
    if (active === 0) {
      add(
        'warn',
        '没有启用中的规则',
        total ? '共 ' + total + ' 条规则，但都被单独关掉了。' : '还没有创建规则，点「新建规则」添加。'
      );
    } else {
      add('ok', '启用中的规则 ' + active + ' 条', total > active ? '另有 ' + (total - active) + ' 条被单独关闭。' : '');
    }

    /* 4. 页面是否拿到规则 */
    if (page && page.injected === true) {
      if (page.ready !== true) {
        add(
          'bad',
          '页面还没拿到规则',
          '拦截脚本在页面里就绪前发生的请求不会被拦截，刷新标签页通常即可解决' +
            (page.readyAt ? '（上次就绪 ' + fmtTime(page.readyAt) + '）' : '') +
            '。'
        );
      } else {
        var pageRules = Number(page.ruleCount || 0);
        add('ok', '页面已拿到规则', '页面内规则 ' + pageRules + ' 条' + (page.readyAt ? '，就绪于 ' + fmtTime(page.readyAt) : ''));
        if (pageRules !== active) {
          add('warn', '页面规则数与已启用规则不一致', '页面 ' + pageRules + ' 条，存储 ' + active + ' 条。改完规则后需要刷新标签页。');
        }
        if (storageOn && page.enabled === false) {
          add('warn', '页面里仍是暂停状态', '页面内的开关状态是旧的，刷新标签页同步。');
        }
      }
    }

    /* 5. 桥接脚本 */
    if (bridge) {
      if (bridge.alive) add('ok', '桥接脚本正常', '隔离世界的 content script 有响应，规则改动能实时下发。');
      else {
        add(
          'warn',
          '桥接脚本没有响应',
          '规则靠它从存储下发到页面。扩展更新后没刷新的老标签页、或页面禁止内容脚本时会出现，刷新页面重试。'
        );
      }
    }

    /* 6. Service Worker 接管 */
    if (page && page.serviceWorker === true) {
      add(
        'warn',
        '该页面被 Service Worker 接管',
        '由 SW 发出的请求有独立全局对象，页面世界的拦截覆盖不到，也不会出现在命中记录里。'
      );
    }

    /* 7. 命中记录 */
    var hits = Array.isArray(input.hits) ? input.hits : [];
    if (hits.length) {
      var last = hits[0] || {};
      add(
        'ok',
        '该标签页最近拦截 ' + hits.length + ' 次',
        fmtTime(last.ts) +
          ' · ' +
          (last.method || '*') +
          ' ' +
          shortUrl(last.url) +
          ' · ' +
          kindText(last.kind) +
          (last.status ? ' · ' + last.status : '')
      );
    } else {
      add('warn', '该标签页还没有命中记录', '如果刚才的请求本该被 mock，用下面「判定目标请求」看规则为什么没命中。');
    }

    return out;
  }

  function summary(list) {
    var bad = 0;
    var warn = 0;
    for (var i = 0; i < (list || []).length; i++) {
      if (list[i].level === 'bad') bad++;
      else if (list[i].level === 'warn') warn++;
    }
    return {
      level: bad ? 'bad' : warn ? 'warn' : 'ok',
      text: bad ? '发现 ' + bad + ' 个问题' : warn ? warn + ' 项需要注意' : '未发现问题',
      bad: bad,
      warn: warn
    };
  }

  function report(input, list) {
    input = input || {};
    var s = summary(list);
    var lines = [
      'Request Mocker 诊断报告',
      '结论：' + s.text,
      '页面：' + String((input.tab && input.tab.url) || '未知'),
      ''
    ];
    var marks = { ok: '[正常]', warn: '[注意]', bad: '[问题]' };
    for (var i = 0; i < (list || []).length; i++) {
      var it = list[i];
      lines.push((marks[it.level] || '[记录]') + ' ' + it.title + (it.detail ? ' — ' + it.detail : ''));
    }
    var v = input.verdict;
    if (v) {
      lines.push('', '目标请求判定：' + v.title);
      for (var j = 0; j < (v.lines || []).length; j++) {
        var ln = v.lines[j];
        lines.push('- ' + ln.title + (ln.detail ? '：' + ln.detail : ''));
      }
    }
    lines.push('', '提示：DevTools Network 面板显示网络层真实响应，mock 发生在它之上，两边不一致属于正常。');
    return lines.join('\n');
  }

  /* 由页面里 __REQ_MOCKER__.explain() 的结果生成渲染数据 */
  function verdict(result) {
    if (!result || result.injected !== true) {
      return {
        level: 'bad',
        title: '页面世界没有响应，无法判定',
        lines: [{ title: '原因', detail: '页面里没有 __REQ_MOCKER__，先刷新页面或看上面的注入检查项。' }]
      };
    }
    var lines = [];
    var rules = Array.isArray(result.rules) ? result.rules : [];
    if (result.matched) {
      lines.push({ level: 'ok', title: '处理方式', detail: mockSummary(result.matched.mock) });
      return { level: 'ok', title: '命中规则「' + (result.matched.name || '未命名规则') + '」', lines: lines };
    }
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      lines.push({ level: r.pending ? 'warn' : 'info', title: r.name || '未命名规则', detail: r.reason || '' });
    }
    if (!rules.length) {
      lines.push({ level: 'warn', title: '页面内没有规则', detail: '规则没有下发到页面，先刷新标签页。' });
    }
    return { level: 'warn', title: '没有规则命中该请求', lines: lines };
  }

  var api = {
    restrictedPage: restrictedPage,
    checks: checks,
    summary: summary,
    report: report,
    verdict: verdict,
    mockSummary: mockSummary,
    kindText: kindText,
    fmtTime: fmtTime,
    shortUrl: shortUrl
  };

  root.__RM_DIAG__ = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
