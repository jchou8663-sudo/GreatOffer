# 面试工作台当前工作

更新于 2026-12-06。

## 当前状态

本地开发版默认使用 Deepgram Nova-3 和中文普通话（`zh-CN`），中英混说可选「多语言」（`multi`）。启动时优先读取已保存的模型与语言。本次变更已在本地构建，已有 Windows 分发包对应 [11 月 1 日的首版](validation.md)。

## 运行与复现

使用 Node.js 22.12 或更高版本，在项目根目录运行 `npm ci` 和 `npm run dev`。桌面端打开「服务与设置 → 实时语音转写」查看或修改设置。使用真实语音时填写 Deepgram API 密钥，保存后开始采集。运行中的采集需要暂停并重新开始才能使用新参数。

## 最近验证

2026-12-06，Linux x64、Node.js 22.23.4。运行 `npm test`，20 项通过，覆盖新配置默认值、旧配置重启读取，以及模拟 WebSocket 收到的两种 Nova-3 语言参数。运行 `npm run test:ui`，3 项通过，覆盖默认普通话和切换多语言。运行 `npm run build`，类型检查和生产构建通过。[核心测试](../tests/core.test.ts) · [界面测试](../tests/ui/app.spec.ts)

## 已知限制与待办

Nova-3 的真实云端识别效果和延迟待测，Windows 双路采集仍待实机验收。[实机验收步骤](validation.md#windows-实机验收)
