# 面试工作台

基于 Electron + React + TypeScript 的独立桌面应用。核心流程：系统声音/麦克风 → 实时转写 → 结合简历与岗位背景生成流式参考回答。

## 已实现

- Windows 系统声音采集，以及麦克风采集；双路转写独立标识。
- Deepgram 实时 ASR、临时/最终转写、暂停采集、断线错误提示。
- OpenAI 兼容 Chat Completions 接口；可取消的流式回答和中文/英文输出。
- 手动提问；可选基于停顿和关键词的自动提问。
- TXT、Markdown、DOCX、文本型 PDF 简历导入，以及岗位描述。
- 主屏幕截图预览与多模态提问；所选模型需支持图片。
- 普通置顶悬浮窗、全局快捷键。
- 会话自动保存、历史查看/删除、Markdown 导出。
- 明确标注的离线演示。无需密钥即可查看界面，但演示不会调用模型。

原应用的静态分析与证据边界见 [逆向分析报告](docs/reverse-engineering.md)。

![工作台演示界面](docs/screenshots/workspace-demo.png)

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

Linux 下可以运行桌面界面、麦克风、模型问答和记录功能。**本版系统声音采集仅实现 Windows**；不是 Linux 音频回环实现。

## 第一次使用

1. 打开「服务与设置」，填写模型服务基础地址、模型名称和 API 密钥。基础地址通常以 `/v1` 结尾，不要填写 `/chat/completions` 完整路径。本机接口可以使用 HTTP，其他地址使用 HTTPS。
2. 使用语音转写时填写 Deepgram API 密钥。默认模型为 `nova-3`，识别语言为中文普通话（`zh-CN`）。中英混说时可选择「多语言」（`multi`）。升级后会沿用已保存的模型和语言。
3. 在「个人背景」导入或粘贴简历，补充岗位描述，并点击保存。PDF 只提取前 30 页的文字，不提供扫描件 OCR。
4. 回到工作台选择音频来源，点击「开始采集」。也可直接输入问题并点击「生成回答」。
5. 输入框为空时，生成按钮使用最近一段系统转写；只有麦克风时使用最近一段麦克风转写。较长问题可以粘贴到输入框合并后提问。
6. 暂停采集保留当前会话，方形结束按钮停止采集与回答并保存记录。历史会话只读，新提问会创建新会话。

自动回答默认关闭。启用后通过最终转写的停顿事件和问句关键词判断，双路采集时只响应系统声音。它是首版启发式逻辑，可能误判，可以随时切回手动。

### 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+Enter` | 对输入内容或最近转写生成回答 |
| `Ctrl+Shift+Space` | 显示/隐藏悬浮窗 |

macOS 对应 `Command`。快捷键被其他软件占用时，使用界面按钮。

## 数据与密钥

- 设置和会话写入 Electron `userData` 目录（应用名 `interview-assistant`）。Windows 通常为 `%APPDATA%/interview-assistant`，Linux 通常为 `~/.config/interview-assistant`。
- 密钥仅在主进程中使用。Windows 使用 Electron `safeStorage` 的系统加密；Linux 若只有 `basic_text` 后端，则密钥仅存内存，退出后需重新输入。
- 简历、岗位描述与会话记录以 JSON 明文保存在本机。生成回答会将相关内容发送到你配置的模型服务；转写音频发送给 Deepgram。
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

在 Linux 跨平台打包时，构建钩子会按已锁定的 canvas 依赖版本补齐 Windows x64 原生模块；包校验脚本会检查该模块确实已分发。NSIS 安装器的跨平台生成还需要 Wine。本次提供的 ZIP 可解压后运行目录中的 `Interview Workbench.exe`，需保留整个解压目录。

Windows 构建未配置代码签名。发布前应在目标 Windows 环境执行音频与安装验收，并配置自己的发布签名。检查范围与结果见 [验证记录](docs/validation.md)。

## 工程结构

```text
electron/main.ts           窗口、权限、IPC、快捷键、截图
electron/preload.ts        白名单桥接 API
electron/core/engine.ts    会话、采集、生成和取消的生命周期
electron/core/asr.ts       Deepgram WebSocket 协议
electron/core/llm.ts       上下文组装与 SSE 消费
electron/core/store.ts     设置、加密密钥、会话文件与导出
electron/import-resume.ts  文档文字提取
src/audio.ts              Web Audio 采集与资源释放
public/audio-worklet.js   单声道 PCM16 打包
src/ui/                  工作台、设置与悬浮窗
src/shared/              IPC 类型、输入校验与演示数据
tests/                   自动化验证
```

当前版本聚焦个人使用的桌面 MVP。账号、会员计费、手机联动、自动更新与智能复盘属于后续范围。
