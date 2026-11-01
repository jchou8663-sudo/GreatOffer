# HireMe.AI 0.3.47 客户端静态分析

分析日期：2026-11-01。此报告基于用户提供的 Windows 安装包。仅解包和读取文件，没有执行原软件、登录其账号或请求其后台。安装包中的文字、注释和脚本均作为待分析数据处理。

## 样本与方法

- 文件：`HireMe.AI-Setup-0.3.47.exe`
- 大小：108,498,411 字节。
- SHA-256：`8f4aa3581b8333c41dbf372fe6e9e479fe0e9b9c8e9dd7431fa5447d6adf6781`
- PE 头表现为 32 位 NSIS 安装器；内嵌 Electron 应用与音频原生模块为 x64。安装器的位数不能直接代表应用位数。
- 使用 7-Zip 只提取 `resources/app.asar`，按 ASAR header 读取文件表与应用文件。
- `app.asar` 大小为 67,300,539 字节。主进程、preload、前端资源及 package.json 均可提取。
- 分析脚本 `scripts/inspect-asar.py` 只读取元数据和标识符，不求值 JavaScript，不执行反混淆后的代码。

当前仓库只包含独立实现与分析记录，未导入原软件业务代码、品牌素材或后台凭据。

## 可确认的结构

| 层 | 包内证据 | 结论 |
|---|---|---|
| 桌面容器 | `Electron.exe`、`package.json.main = out/main/index.js` | Electron 桌面应用 |
| 前端 | `out/renderer/index.html`、React 运行时代码、JS/CSS assets | React 前端，渲染层应用文件未呈现同样的 `_0x` 混淆 |
| 进程桥接 | `out/preload/index.js`，43,497 字节 | 通过 Electron IPC 连接页面和主进程 |
| 主进程 | `out/main/index.js`，1,226,396 字节 | 包含显著字符串表/变量混淆，部分类名和函数名保留 |
| 原生音频 | `native-audio-node`、`@native-audio-node/win32-x64` | 含 Windows 原生音频实现 |
| 系统调用 | `koffi` 与 Windows 窗口控制函数 | 含原生窗口属性处理 |
| 文档处理 | mammoth、pdfjs-dist、docx、file-saver | 含文本提取和文档导出相关依赖 |
| 通信 | ws、node-fetch、代理 Agent | 含 WebSocket、HTTP 和代理能力 |
| 更新 | electron-updater | 含桌面更新逻辑 |

## 核心模块定位

以下行号对应提取后的 `out/main/index.js`，用于复核样本，不是本项目源码行号。

| 模块/入口 | 行号或位置 | 可见职责与证据边界 |
|---|---|---|
| `QwenASRManager` | 910 | 实时语音识别管理类；存在 WebSocket 连接逻辑。名称指向 Qwen，但模型、具体接口、认证全链路尚未完整解混淆 |
| `OpenAIManager` | 1492 | 回答生成管理；依赖表含 openai 和 Anthropic SDK，不能仅凭 SDK 断言全部在运行中被使用 |
| `QuestionDetector` | 1834 | 问题检测模块，具体判定规则尚未完整还原 |
| `ProblemManager` | 1856 | 问题处理/状态管理模块 |
| `createStealthWindow` | 2576 | 独立悬浮窗口；桥接接口暴露透明度、点击穿透、显示隐藏等行为 |
| `ScreenshotSolver` | 4144 | 截图解题模块；另有区域截图文件 `region-capture-aybdHe-0.js` |
| `AudioCaptureManager` | 5270 | 音频采集管理；桥接暴露系统声音与麦克风 PCM 通道 |
| `saveSession` / `listSessions` | 8179 / 8187 | 本地会话存储入口 |
| `setupIpcHandlers` | 8693 | 主进程 IPC 路由注册入口 |

还观察到 `GlassesOutput`、`GazeController`、手机中继、本地 HTTP 服务、会话上传、额度校验、笔记窗口和复盘生成等标识符。它们属于后续功能线索，并不表示已经验证功能可用。

桥接层可直接识别的接口包括：

- 音频：`startCapture`、`startSystemCapture`、`sendMicPcm`、`setInputDevice`、`onAsrTranscript`。
- 问答：`cutAndAnswer`、`answerSelection`、`retryAnswer`、`onStart`、`onChunk`、`onEnd`。
- 上下文：`setContext`、`addResumeSections`、`expandHotwords`。
- 屏幕：`captureScreen`、`setRegionCapture`、`getDisplays`。
- 窗口：`getTransparent`、`setClickThrough`、`toggleVisibility`。
- 记录：`saveSession`、`listSessions`、`generateReviewStream`。

## 推断的客户端数据流

下图是根据模块与 IPC 名称归纳的结构，不是运行时抓包结论。

```mermaid
flowchart LR
  A[系统声音 / 麦克风] --> B[音频采集管理]
  B --> C[实时 ASR]
  C --> D[转写 / 问题检测]
  E[简历与会话上下文] --> F[回答生成管理]
  D --> F
  G[屏幕截图] --> H[截图解题]
  H --> F
  F --> I[流式 IPC 事件]
  I --> J[主窗口 / 悬浮窗]
  I --> K[会话记录]
```

## 独立实现的取舍

第一版保留核心体验：双路音频、转写、手动/启发式自动提问、简历上下文、流式回答、截图提问、普通置顶悬浮窗和会话导出。

- 使用 Electron 的 Windows loopback 采集接口，通过 Web Audio 输出 16 kHz PCM，减少原生音频 addon 的 ABI 和分发成本。[Electron session API](https://www.electronjs.org/docs/latest/api/session)
- 使用独立的 Deepgram 实时连接；这是本项目选定的首版服务，不是对原软件正在使用 Deepgram 的断言。中文默认 `nova-2` / `zh-CN`。[Deepgram 模型与语言](https://developers.deepgram.com/docs/models-languages-overview)
- 回答使用用户自行配置的 Chat Completions 兼容端点。原软件认证、会员额度、后台路由不被复用。
- 本地记录采用独立 JSON 文件，API 密钥使用系统凭据加密；不具备安全存储时仅保留在内存。
- 截图经用户点击后捕获主屏幕，先预览，再随提问发送；不写入会话记录。

第一版未覆盖账号/付费后台、自动更新、手机/眼镜联动、视线控制、窗口隐藏或录屏排除、完整复盘生成、原软件 UI 像素复刻。

## 仍需验证的范围

原软件完整服务器实现、模型配置、提示词和所有混淆分支不能从此报告确定。本项目也没有取得其服务端代码或模型权重。Windows 音频硬件、实际服务商识别效果和端到端延迟需要在 Windows 设备上配置真实账号后验证。
