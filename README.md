# Request Mocker — 指定请求 Mock 浏览器扩展

一个 Chrome / Edge（Manifest V3）扩展：按 **请求方法 + URL + query 参数 + 请求体正则** 匹配页面发出的
**fetch / XMLHttpRequest** 请求，返回你自定义的**响应数据**（状态码、响应头、响应体、延迟），也可以**改写请求数据**（请求头、请求体）。

## 1. 能力边界

| 能力 | 说明 |
| --- | --- |
| Mock 响应 | 状态码、响应头、响应体、模拟延迟；默认不真正发网络请求 |
| 透传模式 | 勾选「透传真实请求」后请求照常发出，只把返回结果替换成 mock（fetch 与 XHR 均支持） |
| 状态码过滤 | 透传时可限定「只在真实响应为 4xx/5xx 时才替换」，其余状态保留服务器原响应 |
| 改写请求 | 追加/覆盖请求头、替换请求体后再发出 |
| URL 匹配 | 通配符 `*`、包含字符串、正则表达式 |
| Query 条件 | 多条条件 + AND/OR；运算符：等于、不等于、包含、正则、存在、不存在 |
| 请求体条件 | 正则 / 包含 / 通配符；可选 JSON 字段路径（如 `user.name`、`data.items.0.id`）；可忽略大小写 |
| 生效范围 | 当前浏览器所有标签页，可按规则单独开关，也可全局暂停 |
| 观测 | 规则命中次数 + 最近 200 条命中日志（时间/方法/类型/URL/规则/命中条件） |

已知限制（设计取舍，见第 7 节）：只能覆盖页面上下文里 fetch / XHR 这类 JS 发起的请求，`<img>`、`<script>`、`<iframe>` 等文档级资源、主文档导航与 WebSocket 不在范围内；**Web Worker / Service Worker 里的请求也拦不到**，它们有独立的全局对象。

## 2. 架构

```
options.html / popup.html   规则编辑、日志展示（存储 chrome.storage.local）
        │  storage + runtime message
background.js (Service Worker)  规则持久化 · 状态广播 · 命中计数 · 角标
        │  chrome.tabs.sendMessage
bridge.js (content script, 隔离世界)  规则下发 / 命中回传
        │  window.postMessage
matcher.js + inject.js (content script, world: MAIN, document_start)
        │  matcher.js 判定是否命中；inject.js 改写 window.fetch、XMLHttpRequest
```

关键点：
- **为什么注入 MAIN world**：必须和页面共享 `window`，才能包住页面自己调用的 `fetch`/`XMLHttpRequest`；同时避免 CSP 对内联脚本的限制。
- **为什么 document_start**：保证在页面首个脚本执行前完成打补丁。
- **matcher.js 是唯一判定实现**：页面世界（拦截）、扩展页面（表单校验/条件摘要）和 Node 测试共用同一份纯函数，避免「UI 说命中、实际没命中」。
- **规则只下发启用的规则**，页面侧每次规则更新后清空正则编译缓存。

## 3. 规则模型

```json
{
  "id": "rule-m3x1-abcd",
  "name": "admin 登录返回管理员数据",
  "enabled": true,
  "match": {
    "method": "POST",                       // * | GET | POST | PUT | PATCH | DELETE
    "url": "*/api/login*",                  // URL 模式
    "matchType": "wildcard",                // wildcard | contains | regex
    "queryLogic": "and",                    // and | or
    "query": [                              // 空数组 = 不限制 query
      { "key": "id", "op": "regex", "value": "^\\d+$", "ignoreCase": false },
      { "key": "debug", "op": "exists", "value": "" }
    ],
    "body": {
      "enabled": true,                      // false = 不判定请求体
      "matchType": "regex",                 // regex | contains | wildcard
      "pattern": "\"username\"\\s*:\\s*\"admin\"",
      "path": "",                           // 留空 = 整个请求体；或 user.name / data.items.0.id
      "ignoreCase": false
    }
  },
  "mock": {
    "mode": "response",                     // response | request | both
    "status": 200,
    "delayMs": 300,
    "headers": { "content-type": "application/json" },
    "body": "{\"code\":0,\"data\":{\"token\":\"mock-token\"}}",
    "requestHeaders": {},                   // mode 含 request 时合并进请求头
    "requestBody": "",                      // mode 含 request 时替换请求体
    "passthrough": false,                   // true = 真实请求照发，只替换返回
    "replaceOn": {                          // 仅 passthrough 时生效
      "enabled": true,                      // true = 只在真实状态码匹配时替换
      "statuses": "400,500-599"             // 留空 = 总是替换
    }
  },
  "hitCount": 0
}
```

`query` 和 `body` 都可省略（老版本规则文件直接可用，导入时会自动补齐默认值）。

## 4. 条件匹配语义

判定顺序：**方法 → URL → query 条件 → 请求体条件**，全部满足才命中。规则按列表顺序**先匹配先生效**；
某条规则的 URL/方法匹配但**条件不满足时，会继续尝试下一条规则**——所以「带条件的特殊规则」放在上面，
「不带条件的通用规则」放在下面，就是常见的覆盖写法（扩展内置示例规则正是这么排的）。

### Query 运算符

| 运算符 | 含义 | 示例 |
| --- | --- | --- |
| `equals` | 值完全相等 | `tab` = `info` |
| `notEquals` | 没有任一值等于 | `from` ≠ `test` |
| `contains` | 值包含子串（字面匹配） | `q` 包含 `订单` |
| `regex` | 值匹配正则（部分匹配，`^…$` 需自己写） | `id` 匹配 `^\d+$` |
| `exists` | 参数存在（任意值） | `debug` 存在 |
| `missing` | 参数不存在 | `token` 不存在 |

- 多个条件默认 **AND**，可切到 **OR**；条件行为空则忽略。
- 同名多值参数（`?tag=a&tag=b`）：`equals`/`regex`/`contains` 任一值满足即可，`notEquals` 要求没有一个值相等。
- 值自动 URL 解码，`+` 视作空格。

### 请求体匹配

| 匹配方式 | 语义 |
| --- | --- |
| `regex` | 正则部分匹配（推荐写法，例如 `"role"\s*:\s*"admin"`） |
| `contains` | 字面子串，不解释正则元字符 |
| `wildcard` | 整串通配，`*` 任意字符、`?` 单字符，如 `*"type":"a"*` |

- **字段路径**：留空匹配整段请求体文本；填写 `user.phone` / `data.items.0.id` / `data.items[0].id` 时，
  先解析 JSON 再取该字段的值来匹配。解析失败或字段不存在 → 视为不匹配。
- 请求体如何取得（尽量保持原请求不被破坏）：

| 请求体类型 | 处理 |
| --- | --- |
| 字符串 / `URLSearchParams` / 普通对象 | 同步读取 |
| `FormData` | 同步展开为 `k=v&k2=v2`（文件字段取文件名） |
| `ArrayBuffer` / TypedArray | 同步按 UTF-8 解码 |
| `Blob` / `File` | 异步 `blob.text()`（不消耗原对象） |
| `Request` 对象 | 异步 `clone().text()`（clone 不消耗原请求） |
| 已被消费的 `Request`、`ReadableStream` 直传 | 无法判定 → **跳过该规则**，请求按原样发出 |

  XHR 的请求体需要异步读取时，`send()` 不会立即返回响应，原生发送会推迟到读取完成——对页面透明，但
  在 Network 面板里看起来会晚几十毫秒。

### 把 4xx/5xx 换成 200 + mock 数据

常见需求：真实接口报错时，让页面拿到一份正常的假数据继续跑。做法是**透传 + 状态码过滤**：

1. 规则填好 URL / 方法（也可加 query、请求体条件）。
2. 勾选「透传真实请求」——请求仍然发到服务器，页面拿到的是替换后的结果。
3. 勾选「只替换指定状态码的响应」，状态码填 `400,500-599`（支持逗号、区间，也可写 `400-401,500`）。
4. 响应用 `200` + 你要的 mock JSON。

效果：真实返回 400/500 → 页面拿到 200 + mock 数据；真实返回 200/304 等 → 原样返回服务器响应。
配合日志里的「保留真实」标记，能看出哪些请求被放过。

要点与限制：
- 过滤只在 `passthrough` 打开时才有意义（否则根本没有真实状态码）。
- 状态码留空 = 总是替换，等同于以前的透传行为；也可以写 `500-599` 只兜住服务端错误。
- `xhr.timeout`、上传进度事件在 XHR 透传下不生效：XHR 无法「先发后改」，扩展改用 fetch 中继，
  以 `withCredentials ? include : same-origin` 发送，因此跨域凭据取决于服务端 CORS 与 SameSite 设置。

## 4.5 控制台布局（1.5.0 / 1.5.1）

控制台改成了单列，不再左右分栏：

- **规则详情折叠在规则里，默认全部收起。** 每条规则一行摘要（模式标签、名称、方法 + URL、条件芯片、命中次数），点这一行才在规则内部展开编辑器，展开时带 ▾，收起时带 ▸。同时只展开一条，切换规则会自动收起上一条。
- **未保存的改动有保护。** 编辑状态下切到别的规则，会先确认，避免静默丢改动；「还原表单」把表单恢复成已保存的内容。
- **新建走草稿。** 点「新建规则」会在列表顶部展开一条虚线草稿条目，草稿不进 `rm_rules`，保存后才成为正式规则。
- **命中日志独立页签。** 顶栏两个页签「规则 / 命中日志」，日志页签是黑底绿字的终端样式，一行一次命中：序号 · 时间 · 方法 · 类型 · 状态 · URL · 规则（含命中条件）。2xx 绿色、4xx/5xx 红色，透传后保留真实响应的行标 `保留真实`。页签上有条数角标，最多保留 200 条。
- **日志带表头。** 表头 `# / 时间 / 方法 / 类型 / 状态 / URL / 规则` 固定在日志行上方（不随滚动消失），和日志行共用同一套 grid 列宽，逐列对齐；窄屏下两侧同步隐藏「时间」「规则」列。
- **长内容可展开。** URL 或规则名太长时行内用省略号截断，**点击任意一行**就在该行下方展开完整信息：完整 URL、规则名称、规则 ID、全部命中条件、处理方式、方法 / 状态、完整日期时间、标签页 ID。展开区用 `overflow-wrap: anywhere` 折行，超长 query 或签名参数不会被裁掉；再点一次收起，多行之间互不影响。

深链：`options.html#rule=<id>` 直接展开某条规则，`options.html#tab=logs` 直接打开日志页签，`#new` 打开草稿。

## 4.6 规则行与命中日志的细节（1.6.0）

- **规则行直接显示名称。** 名称是独立的 `rule-name` 元素（加粗），没有名称时显示「未命名规则」并改用弱化斜体，悬停整行提示「规则名称：…」。
- **规则行右侧有删除图标。** 内联 SVG 垃圾桶，悬停变红；点击先弹确认再删除，删除会写回 `rm_rules`。图标上的点击做了冒泡拦截，不会顺带把规则展开。草稿状态下的删除不写库，直接丢弃草稿。
- **日志里的 query 参数会解码。** `?q=%E4%B8%AD%E6%96%87&tag=a+b` 在行内显示为 `q=中文&tag=a b`；解码后和原始不一致时，展开区会额外补一行「原始 URL」便于对照（一致时不重复占屏）。
- **日志记录请求参数与响应数据。** 每次命中都会带上请求体（被规则改写时记改写后的内容）与响应体（`透传 + 保留真实` 时记录真实响应体，用 `clone()` 读取，不影响页面消费原响应）。展开任意一行即可看到「解码后 URL / 原始 URL / 查询参数 / 请求体 / 响应数据」，JSON 自动格式化，多行内容用等宽块显示并限高滚动。
- **采集上限 4096 字符。** 单条日志的请求体 / 响应体各截断到 4096 字符，达到上限时展开区会明确写明「日志只保留前 4096 字符」，避免误以为数据丢了。200 条日志最坏情况约 1.6 MB，仍在 `chrome.storage.local` 的 10 MB 配额内。

## 5. 安装

1. 解压 `request-mocker-1.6.0.zip`。
2. Chrome 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选择解压后的 `request-mocker` 目录。
4. 需要 Chrome 111+（使用了 content script `world: "MAIN"`）。
5. 从 1.0.x / 1.1.0 / 1.2.0 / 1.3.0 升级：加载新目录后规则自动兼容，无需重新录入；**必须刷新已打开的页面**，扩展脚本不会注入到已加载的文档里。1.4.0 新增 `scripting` 权限，重载扩展时浏览器会重新提示权限。1.5.1 修复新建规则不显示表单、日志缺表头与长文本看不全的问题。1.6.0 给规则行加删除图标与名称、日志解码 query 参数、日志记录请求参数与响应数据（旧日志照常显示，缺的字段标「无」）。

## 6. 验证

```bash
cd request-mocker/demo && python3 -m http.server 8080
# 浏览器打开 http://localhost:8080
```

内置三条示例规则，演示页上对应四组按钮：

| 操作 | 预期 |
| --- | --- |
| `username = admin` | 命中「请求体正则」规则，返回 `admin-token-999` |
| `username = bob` | 请求体不匹配 → 回退到兜底规则，返回 `mock-token-123` |
| `GET /api/user/profile?id=9527` | query `id` 匹配 `^\d+$`，返回按 id 的用户数据 |
| `?id=abc` 或无 id | 条件不满足 → 真实 404 |
| `GET /api/flaky` | 真实 404，规则「透传 + 仅替换 400-599」→ 返回 200 + mock（日志标记「响应」） |

自测清单：
- 新建规则 `POST */api/login*`，「按请求体匹配」选正则填 `"username"\s*:\s*"admin"` → 只有 admin 请求被 mock。
- 同一条 URL 加 query 条件 `env` = `dev` → `?env=dev` 才生效，`?env=prod` 走真实请求。
- 请求体条件填路径 `user.role` + 正则 `^admin$` → 只有在 JSON 嵌套字段命中时生效。
- 把规则改成「仅改请求」→ Network 里可见改后的请求体，条件判定仍按**原始**请求体进行。
- 目标站点把请求体放在 `Blob` 或 `Request` 对象里 → 规则仍能命中（异步读取）。

### 弹窗里的「运行诊断」（1.4.0，不用开控制台）

点弹窗中间的「运行诊断」，会对**当前标签页**做一次检查，直接给结论「未发现问题 / N 项需要注意 / 发现 N 个问题」：

| 检查项 | 说明 |
| --- | --- |
| 页面世界注入 | 页面里有没有 `__REQ_MOCKER__`，运行时版本是多少 |
| 页面是否拿到规则 | `ready` 为 false 说明脚本就绪前的请求没被拦截，刷新即可 |
| 全局开关 / 规则数量 | 存储里的状态，含「规则全被单独关闭」这种坑 |
| 页面规则 vs 存储规则 | 数量不一致 = 改完规则没刷新页面 |
| 桥接脚本 | 隔离世界 content script 是否响应（老标签页常见） |
| Service Worker 接管 | SW 发出的请求不经过页面世界，无法拦截 |
| 该标签页命中记录 | 最近拦截了多少次、最后一次的时间/方法/URL/方式 |

下半部分「判定目标请求」是 `explain()` 的图形版：填方法 + URL（默认已填最近命中的请求）+ 可选请求体，点「判定」会逐条列出每条规则的判定结果与原因（命中 / 方法不匹配 / URL 不匹配 / query 条件未满足 / 请求体不满足 / 请求体条件待判定），命中时还会写明处理方式，例如「透传真实请求，真实状态码为 400-599 时替换成 200」。

「复制报告」把结论、所有检查项和判定结果整段复制成文本，方便贴进 issue 或存档。

实现上弹窗用 `chrome.scripting.executeScript({ world: "MAIN" })` 直接读页面运行时，因此**不需要**打开 DevTools；判定逻辑放在 `src/diag.js` 的纯函数里，由 `test/diag.js` 覆盖。

### 请求没被替换？按这个顺序查

先明确一件事：**DevTools 的 Network 面板显示的是网络层的真实响应，不是页面 JS 拿到的响应。** Mock 发生在网络层之下、页面逻辑之上，所以两者本来就可能不一样：

| 你的配置 | Network 面板显示 | 页面 JS 收到 |
| --- | --- | --- |
| 直接返回（未勾透传） | 该请求不出现，或显示为 canceled / pending | mock 响应 |
| 透传 + 只替换 4xx/5xx | 真实状态码（如 500）原样显示 | 被替换成 200 + mock 数据 |
| 透传 + 状态码不在范围 | 真实响应 | 真实响应（原样） |

所以「Network 里还是 500」在第二种配置下是**正常的**。要确认是否生效，请打印页面实际拿到的状态码：

```js
fetch('/api/flaky').then(r => console.log('页面收到的 status =', r.status));
```

需要更细的输出时，也可以在页面 Console 里跑内置诊断（1.3.0 新增）：

```js
__REQ_MOCKER__.info()                     // {enabled, rules, ready, readyAt}
__REQ_MOCKER__.explain('/api/login', { method: 'POST', body: '{"username":"admin"}' })
__REQ_MOCKER__.rules()                    // 当前下发到页面的规则快照
```

`explain()` 会逐条列出每个请求的判定结果和确切原因：`命中` / `方法不匹配` / `URL 不匹配` / `query 条件未满足` / `请求体不满足` / `请求体条件待判定`。`info().ready === false` 表示规则还没下发到页面（页面加载瞬间发出的请求会因此漏拦）。

如果连 `__REQ_MOCKER__` 都是 `undefined`，说明脚本压根没注入，按可能性排查：

1. **页面没刷新**：安装或重载扩展后必须刷新标签页。
2. **用 `file://` 打开了 demo**：扩展默认不注入本地文件，需在扩展详情页开启「允许访问文件网址」，或改用 `python3 -m http.server`。
3. **Chrome 版本低于 111**：`world: "MAIN"` 会被静默忽略，脚本落到隔离世界，改的是隔离世界的 `fetch`，页面完全感知不到且不报错。
4. **DevTools 执行上下文选错**：确保 Console 的上下文是页面本身（top），而不是某个 content script 或 iframe。
5. **请求来自 Web Worker / Service Worker**：拿不到页面世界的覆盖（见第 1 节）。
6. **扩展被停用 / 无痕窗口未授权**：检查 `chrome://extensions` 的开关和无痕权限。

另外两个高频配置错误：

- **两处开关**：规则单条「启用」+ 弹窗里的全局开关，任一关闭都不拦截。
- **通配符是整串匹配**：`/api/login` 匹配不到 `https://example.com/api/login`，要写成 `*/api/login*`；不想纠结就用「包含」。

### 自动化测试

```bash
cd request-mocker && node test/smoke.js
```

```bash
node test/smoke.js      # 114 项：拦截、判定、日志采集与页面内诊断
node test/options-ui.js # 120 项：规则表单读写、校验、控制台布局、日志解码与展开
node test/diag.js       # 71 项：弹窗诊断检查项、报告与界面流程
```

`smoke.js` 在 Node 的 `vm` 里模拟页面世界，加载真实的 `matcher.js` + `inject.js`，覆盖 matcher 运算符与路径解析、
fetch/XHR 拦截、query 条件、请求体正则/包含/通配/路径、AND-OR 逻辑、条件不满足时的规则回退、`Request`/`Blob`/
`FormData` 请求体、不可读请求体的放行、204、延迟、透传与状态码过滤（真实 500 → 200、真实 200 保留）、
XHR 透传中继（方法/头/体透传、网络错误 → `error` 事件）、`explain()` 诊断输出（未就绪、待判定、各类不匹配原因）等。
`options-ui.js` 用极简 DOM 桩跑真实 `options.js`，覆盖条件行增删读写、各项校验报错、老规则兼容与保存结构，以及控制台的页签切换、折叠展开、编辑器挂载位置和终端日志渲染。
`diag.js` 测试覆盖 `src/diag.js` 的每类检查项（受限页面、注入失败、未就绪、数量不一致、暂停、无命中…）、
`mockSummary` 文案、`verdict` 判定映射与报告文本，并用 DOM + `chrome` 桩运行真实 `popup.js`，验证点击诊断、
判定、复制报告、返回列表的完整流程（含 `world:"MAIN"` 注入参数与桥接 ping）。

## 7. 可以继续做的扩展

- **全量拦截**：用 `chrome.debugger` 的 CDP `Fetch` 域，可以 mock 图片/脚本/导航请求，也能返回真实二进制体；代价是调试横幅与更高权限。
- **本地代理方案**：起一个 localhost 代理，用 `chrome.proxy` 指向它，最通用但需额外进程。
- **状态码兜底增强**：按路径/规则分组设定兜底数据、命中后自动记录真实响应便于回填。
- **规则增强**：响应体模板变量（`$random`、`$timestamp`、引用请求参数）、HAR 录制导入、分组与环境切换、团队规则共享（导出 JSON 已支持）。
- **协议级 mock**：WebSocket 消息 mock。

## 8. 文件结构

```
request-mocker/
├── manifest.json
├── src/
│   ├── matcher.js      匹配内核（方法/URL/query/请求体，纯函数，三处复用）
│   ├── diag.js         弹窗诊断逻辑（检查项/汇总/报告，纯函数）
│   ├── background.js   规则存储 / 广播 / 命中统计 / 内置示例规则
│   ├── bridge.js       内容脚本（隔离世界）消息中转
│   ├── inject.js       页面世界 fetch / XHR 拦截、请求体获取与响应伪造
│   ├── popup.html/js   弹窗：总开关 + 规则列表 + 运行诊断面板
│   ├── options.html/js 控制台：单列折叠规则编辑、导入导出、黑色终端命中日志页签
│   └── ui.css          两者共用样式
├── demo/index.html     本地验证页面
├── package.json        npm test = 三套测试
└── test/
    ├── smoke.js        114 项：拦截、条件判定与日志字段采集
    ├── options-ui.js   120 项：规则表单逻辑 + 控制台布局（页签/折叠/删除/日志）
    └── diag.js         71 项：弹窗诊断逻辑与界面流程
```
