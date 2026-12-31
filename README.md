# 面试工作台

基于 Electron + React + TypeScript 的独立桌面应用。核心流程：系统声音/麦克风 → 实时转写 → 结合简历与岗位背景生成流式参考回答。

## 已实现

- 支持 Windows 系统声、双路和外部麦克风三种模式，可选麦克风设备。
- 会前自检、阿里云实时语音识别（默认）和 Deepgram 实时转写、分路暂停、断线重连与手动恢复。
- 默认使用智谱 GLM-5.2 的 Anthropic Messages 接口，保留 OpenAI 兼容 Chat Completions 接口。支持取消流式回答和中英文输出。
- 手动输入、截断提问、多段合并、重新生成、自动识别追问和排队。
- TXT、Markdown、DOCX、文本型 PDF 简历导入，以及岗位描述。
- 主屏幕截图预览与多模态提问；所选模型需支持图片。
- 普通置顶悬浮窗、全局快捷键。
- 会话自动保存、耗时统计、历史查看与删除、Markdown 导出。
- 明确标注的离线演示。无需密钥即可查看界面，但演示不会调用模型。

原应用的静态分析与证据边界见 [逆向分析报告](docs/reverse-engineering.md)。

![首版工作台演示界面](docs/screenshots/workspace-demo.png)

## 开发运行

需要 **Node.js 22.12+**，建议 Node 22 LTS。当前机器自带的 Node 18 不满足要求。

```bash
nvm install
nvm use
npm ci
npm run dev
```

`npm run dev` 启动 Vite 和 Electron。前端支持热更新；修改 `electron/` 主进程代码后重启命令。

```bash
npm run dev:web    # 仅浏览器界面预览，桌面功能不可用
npm run build      # 类型检查 + 生产构建
npm start          # 启动已构建的桌面应用
```

Linux 下可以运行桌面界面、麦克风、模型问答和记录功能。**系统声音采集仅支持 Windows**。

## 第一次使用

1. 打开「服务与设置」，默认使用智谱 `glm-5.2`，填写可用于该服务的 API 密钥并保存。若已保存过其他模型设置，升级后仍会沿用。点击「glm-5.2 · 默认」可切回智谱，也可选「glm-5.1-air · 轻量」。切换服务地址需重新填写对应密钥。
2. 在「实时语音转写」选择「阿里云实时语音识别（NLS）」，填写项目 AppKey 和临时 Token，点击「保存设置」。以下[转写服务配置](#转写服务配置)说明如何获取凭据及更新 Token。
3. 在「个人背景」导入或粘贴简历，补充岗位描述，并点击保存。PDF 只提取前 30 页的文字，不提供扫描件 OCR。
4. 在工作台选择采集模式。电脑会议选「电脑系统声」，需要同时记录自己说的话选「双路采集」。两者均通过 Windows 获取系统回放，耳机和会议软件应使用同一输出设备。「外部麦克风」可能收到双方声音，建议手动提问。
5. 打开「会前自检」。设备检测只在本地测量音量。语音检测验证转写服务握手，模型检测使用固定文本测量首字耗时，两项均需主动点击，可能产生费用，不发送简历、对话或截图。
6. 点击「开始采集」。首次连接期间会在内存暂存最多 12 秒音频，握手成功后发送。已连接的转写服务掉线会尝试重连三次，期间的音频不重放。单路故障时可单独恢复。切换采集模式或应用新的转写参数前先暂停，再开始。
7. 点击方形按钮结束并保存。点击当前会话可回到工作台。演示和历史会话只读，点「新建会话提问」后可以继续使用。

### 转写服务配置

- 阿里云使用「智能语音交互」的[实时语音识别](https://help.aliyun.com/zh/isi/user-guide/websocket)，连接上海公网网关。在控制台[创建或配置项目](https://help.aliyun.com/zh/isi/user-guide/manage-projects)，选择与面试语言匹配的 16 kHz 实时识别模型，复制项目 AppKey。双路采集会同时启动两个独立识别任务。
- 使用同一阿里云账号[获取临时 Token](https://help.aliyun.com/zh/isi/user-guide/obtain-an-access-token-1/)。请勿填写 AccessKey Secret。工作台不自动续期，建议在面试前核对有效期并进行自检。更新 Token 时留空 AppKey 可沿用原项目。更换 AppKey 时需一起填写 Token。
- 会前自检等待阿里云确认任务已就绪，然后关闭连接，不上传音频。截断提问遇到中间结果时，会先结束该路识别任务并等待最终文字。接着启动新任务，切换期间最多缓存 12 秒音频。未收到最终文字时可手动选段或输入问题。
- 升级时保留已保存的 Deepgram 凭据。可在暂停采集后切换转写服务，保存时将移除原服务的凭据。使用 Deepgram 时可填写 API 密钥、选择模型和识别语言，默认 `nova-3` 和中文普通话（`zh-CN`）。

### 模型接口

- 智谱预设使用 `https://open.bigmodel.cn/api/anthropic`，自动追加 `/v1/messages`。普通回答的请求超时为 3,000,000 毫秒（50 分钟），可手动停止。会前检测仍限时 15 秒。
- 其他地址按 OpenAI Chat Completions 协议请求，填写基础地址，程序自动追加 `/chat/completions`。本机接口可以使用 HTTP，其他地址使用 HTTPS。
- 工作台直接请求所选模型，不读取 Claude Code 的配置或密钥。请确认账户有权在本应用使用所选接口和模型。截图提问还要求模型支持图片输入。

### 提问与查看耗时

- 每题只发起一次流式请求。工作台和悬浮窗先显示一行关键词，再逐步显示可以直接口述的回答。旧记录或没有单独关键词行的回答仍按原文显示。
- 直接输入文字，或勾选转写并点击「选段提问」。多段按原始顺序拼接。输入框为空时可用「截断提问」提交当前题，仍在识别的语音会先请求服务确认。已回答的文字题可以重新生成，截图题请重新截图。
- 自动回答默认关闭。开启后按停顿合并片段，使用本地规则判断问题和短追问。双路模式只通过系统声提问。待答问题按顺序处理，可单独移除。暂停采集时当前回答可继续，待答列表冻结，恢复原模式的提问通道后继续。切换模式会清空原队列。点击「停止生成」后若仍有排队问题，可点「继续回答」。
- 每道题显示各阶段耗时。工作台右上角的统计按钮展示完整回答的中位数和 P95。词尾时间通过转写服务给出的末词时间与本机音频帧估算，未提供词时间时留空。手动耗时从主进程收到提问算起，首字按第一个非空文本片段计算。

### 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+Enter` | 默认在工作台输入框内提交文本或截断提问 |
| `Ctrl+Shift+Space` | 显示/隐藏悬浮窗 |
| `Ctrl+Shift+PageUp` / `Ctrl+Shift+PageDown` | 悬浮窗切换上一题 / 下一题，窗口有焦点时也可直接按 `←` / `→` |
| `Ctrl+Shift+End` | 悬浮窗回到最新回答，恢复自动跟随 |

悬浮窗默认跟随最新回答。翻看历史时，新题在后台继续生成，当前题目和滚动位置保持不变。点击「回到最新」或翻到最后一题即可恢复跟随。切换会话后默认显示新会话的最新回答。

翻题和回到最新的全局快捷键仅在悬浮窗可见且有至少两条回答时启用，会议软件有焦点时也能使用。若组合键被占用，可用悬浮窗底部按钮操作，悬停查看快捷键状态。

采集时可勾选「本次采集全局 Ctrl+Enter」，仅在工作台页面、提问通道在线时响应。暂停整场采集或结束后自动释放。后台有待发文字或工作台有截图时不会通过全局快捷键提交。截图需点击「生成回答」。macOS 对应 `Command`。

## 数据与密钥

- 设置和会话写入 Electron `userData` 目录（应用名 `interview-assistant`）。Windows 通常为 `%APPDATA%/interview-assistant`，Linux 通常为 `~/.config/interview-assistant`。
- 模型密钥绑定服务基础地址，更改域名、端口或路径后需重新填写，留空保存会清除旧密钥。Windows 使用 Electron `safeStorage` 的系统加密；Linux 若只有 `basic_text` 后端，则密钥仅存内存，退出后需重新输入。
- 简历、岗位描述与会话记录以 JSON 明文保存在本机。生成回答会将相关内容发送到你配置的模型服务，采集的音频只发送给所选转写服务。转写凭据绑定服务商，按上述系统加密或仅内存方式保存。
- 不保存原始录音或截图；导出中只记录“包含截图”，不写入图片字节。
- 临时转写只显示在界面，服务端确认的最终转写才保存。
- 每个会话保留最近 3,000 段最终转写和 300 个回答，超过后丢弃最旧记录；模型上下文使用最近 35 段转写（最多 12,000 字符）及最近 3 个完整回答。

## 检查与构建

```bash
npm test          # 协议、持久化、状态机、音频与文档导入测试
npm run test:ui   # 浏览器交互与 375px 布局检查
npm run test:desktop  # 真实 Electron 窗口、IPC、流式接口、截图与导出检查
npm run dist:win  # Windows x64 NSIS 安装包，输出 release/
npm run dist:win:zip  # Windows x64 解压运行包，不需要 Wine
```

浏览器测试在 Linux 默认使用 `/opt/google/chrome/chrome`，可以用 `CHROME_PATH` 指定其他路径；未指定路径的其他平台使用 Playwright Chromium（先执行 `npx playwright install chromium`）。桌面测试在 Linux 需要图形会话或 `xvfb-run`；测试使用临时数据目录和本机模拟模型服务，不读取真实密钥、不调用收费模型。

在 Linux 跨平台打包时，构建钩子会按已锁定的 canvas 依赖版本补齐 Windows x64 原生模块；包校验脚本会检查该模块确实已分发。NSIS 安装器的跨平台生成还需要 Wine。ZIP 解压后可运行目录中的 `Interview Workbench.exe`，需保留整个解压目录。

Windows 构建未配置代码签名。发布前应在目标 Windows 环境执行音频与安装验收，并配置自己的发布签名。已知验收缺口见[项目知识](docs/PROJECT.md#windows-验收缺口)。

## 工程结构

```text
electron/main.ts           窗口、权限、IPC、快捷键、截图
electron/preload.ts        白名单桥接 API
electron/core/engine.ts    会话、采集、生成和取消的生命周期
electron/core/asr.ts       转写服务选择与 Deepgram WebSocket 协议
electron/core/aliyun.ts    阿里云 NLS 实时语音识别、断句和任务切换
electron/core/questions.ts 分路组题、过滤与追问关联
electron/core/probes.ts    语音和模型服务自检
electron/core/llm.ts       上下文组装与 SSE 消费
electron/core/store.ts     设置、加密密钥、会话文件与导出
electron/import-resume.ts  文档文字提取
src/audio.ts              Web Audio 采集与资源释放
public/audio-worklet.js   单声道 PCM16 打包
src/ui/                  工作台、设置与悬浮窗
src/shared/              IPC 类型、增量更新、输入校验与演示数据
tests/                   自动化验证
```

当前版本聚焦个人使用的桌面 MVP。账号、会员计费、手机联动、自动更新与智能复盘属于后续范围。
