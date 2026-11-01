# 首版验证记录

日期：2026-11-01。环境：Linux x64，Node.js 22.23.4，Electron 45.2.1。浏览器检查使用本机 Chrome；Electron 检查在独立 Xvfb 显示中进行。没有使用真实服务商密钥。

## 自动化检查

| 检查 | 结果 | 范围 |
|---|---|---|
| `npm run build` | 通过 | TypeScript 检查、Vite 生产构建、主进程和 preload 打包 |
| `npm test` | 18 项通过 | SSE 分片/UTF-8/异常结束、真实本机 HTTP 流、上下文组装、密钥持久化、原子写入、会话取消竞态、ASR WebSocket、PCM Worklet、PDF/文本导入、音频清理竞态 |
| `npm run test:ui` | 3 项通过 | 初始空状态、演示、导航、表单校验、浏览器模式限制、375px 无横向溢出 |
| Electron 端到端 | 通过 | 生产构建 UI、IPC、隔离环境、模拟麦克风 → AudioWorklet → 16 kHz/3,200 字节 PCM 帧、PDF/文本导入、本机模拟模型流、悬浮窗同步、截图预览/发送、Markdown 导出、重启与删除历史 |
| 从打包 ASAR 重跑 Electron 端到端 | 通过 | 同样的测试针对 `release/linux-unpacked/resources/app.asar`，验证打包后的资源路径、文档依赖与音频 Worklet |
| Windows 包结构检查 | 通过 | PE 主程序、主进程/preload、页面、Worklet、PDF/DOCX 依赖、已解包的 Windows x64 canvas 原生模块 |
| Windows ZIP 完整性 | 通过 | `unzip -tq` 检查全部压缩内容无错误 |

系统加密的单元测试使用模拟 codec；Electron 测试使用临时用户目录和测试专用内存密钥模式。未验证 Windows DPAPI 的真实加密/恢复流程。

## 交付产物

- Windows x64 解压运行包：`release/Interview-Workbench-0.1.0-win-x64.zip`，约 194 MiB。
- 解压后运行 `Interview Workbench.exe`，必须保留同目录的 resources、DLL 等文件。
- ZIP SHA-256：`b50939ad605f901b4d802576a1d5a974f64cf4bd6a1c9e5d23fe0915f925b429`。
- 为验证 ASAR 额外生成了 Linux 目录包：`release/linux-unpacked/`。它没有实现 Linux 系统音频回环。
- NSIS 构建在生成安装器时因缺少 Wine 失败；已清理无效中间安装器。源码保留 `npm run dist:win`，可在 Windows 或具备 Wine 的构建环境生成安装器。
- 构建使用默认 Electron 应用图标，未配置签名或自动更新。

Vite 对约 509 kB 的主 JS chunk 给出体积提示；构建成功。这是本地桌面资源，后续页面增加时可拆分加载。未进行性能基准或多小时稳定性测试。

## 视觉检查

已经查看 1440px 工作台、375px 窄屏页面和真实 Electron 悬浮窗截图。工作台采用深色分栏，琥珀色强调主要操作；转写与回答独立滚动。演示数据有明确标签。

![演示工作台](screenshots/workspace-demo.png)

其他截图：`docs/screenshots/mobile-demo.png`、`docs/screenshots/overlay.png`。

## Windows 实机验收

以下项目需要在 Windows 设备上配置真实服务后完成，当前结果不能替代这些检查：

1. 解压启动，检查主窗口、设置页、PDF/DOCX 导入和悬浮窗显示。
2. 配置模型密钥，发送纯文本问题与截图问题，确认模型名称、图片支持和计费权限正确。
3. 配置 Deepgram 密钥，先只开麦克风，再只开系统声音，最后双路采集；核对来源标签、断句与最终转写。
4. 使用实际会议软件和耳机/扬声器，检查系统回环是否能听到对方、是否存在回声或重复识别。
5. 暂停/恢复、结束会话、拔插音频设备、断网并恢复，确认释放采集资源且错误可见。
6. 关闭并重新启动应用，确认密钥可由 Windows 系统解密、会话记录完整、导出可读。
7. 持续练习 30 分钟以上，记录识别准确率、首字延迟、完整回答耗时及内存占用。

上述检查需要真实设备和账号；本次没有测量真实识别准确率或端到端延迟。
