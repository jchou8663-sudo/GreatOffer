# 面试工作台交接

[使用与配置](../README.md#第一次使用) · [界面约定](../DESIGN.md) · [原型分析与证据范围](reverse-engineering.md) · [首版验证记录](validation.md)

## 排查实际使用的服务

v0.2.0 新配置默认使用阿里云 NLS 转写和智谱 GLM-5.2 回答。升级后先看「服务与设置」，再对照[默认值](../src/shared/types.ts)和[配置迁移](../electron/core/store.ts)。旧配置会沿用已保存的模型地址和名称，旧版有转写密钥时保留 Deepgram。

- **转写语言不生效**　[转写服务选择](../electron/core/asr.ts)以 `asrProvider` 为准。配置里即使有 `nova-3` 和 `zh-CN`，也只有 Deepgram 使用这两个字段。阿里云要检查 AppKey 对应项目的语言和采样率。更新临时 Token 后，暂停并重新开始采集，让两路连接都使用新凭据。
- **网关请求路径不对**　[回答协议](../electron/core/llm.ts)由规范化后的完整基础地址决定。只有命中智谱预设地址才走 Anthropic Messages。自定义网关即使填写同名 GLM 模型，也走 Chat Completions。[会前自检](../electron/core/probes.ts)复用实际协议，语音只等任务就绪，模型只发固定文本。通过自检仍需单独验证音频来源和图片输入。
- **凭据迁移**　模型密钥绑定完整基础地址，转写凭据绑定服务商。旧密钥按原归属迁移。保存时省略凭据表示在同一服务内保留，显式传空串表示清除。切换服务时应同时清空输入框草稿，防止旧密钥随表单发往新服务。见[存储回归](../tests/store.test.ts)。

## 容易引入回归的边界

- **双路问答**　按用户选定的模式判断提问来源。若按存活连接数回退，系统声断开后可能把自己的回答当成问题。暂停时先冻结派发再排空尾帧，选段与自动断句命中同一段时只请求一次。见[会话回归](../tests/meeting.test.ts)。
- **手动截断**　[阿里云](../electron/core/aliyun.ts)截断临时文字会结束当前任务。仅收到 `TranscriptionCompleted` 仍可能缺少本句的 `SentenceEnd`。[会话引擎](../electron/core/engine.ts)在确认失败时清空该路组题状态，避免再次点击发出上一题。切换任务时暂存的音频只向新任务发送一次，主动暂停不能重启任务。[断网重连](../src/audio.ts)期间的音频不重放。见[截断与暂停回归](../tests/aliyun.test.ts)。
- **快捷键与截图**　全局提问只在本次采集主动开启，暂停整场或结束时释放。截图须显式点击发送，演示和历史会话不能触发真实请求。见[桌面隐私测试](../tests/electron/privacy.spec.ts)。
- **长会话**　[增量协议](../src/shared/updates.ts)假设一次最多新增一段转写和一条回答，流式修改只涉及末条。批量导入或编辑旧记录会破坏此前提，应发送新会话对象的完整快照或扩展协议。

## Windows 打包范围

v0.2.0 使用 electron-builder 26.18.0 时，[默认配置](../package.json)的 `win.files` 只有排除规则，打包时额外匹配了 `**/*`，把源码、`.build-cache` 和含浏览器配置的 `test-results` 收进了 `app.asar`。[包结构检查](../scripts/verify-package.mjs)只检查必需文件，无法发现多余内容。

本次临时将 Windows 排除规则并入 `build.files`，去掉独立的 `win.files`。默认配置修正前，重新打包时检查 `resources/app.asar` 根目录，确认只有 `dist`、`dist-electron`、`node_modules` 和 `package.json`。默认命令在存在缓存和测试记录时也能通过此检查后，可移除此临时处理说明。

## Windows 验收缺口

2026-12-31 在 Linux 上验证 v0.2.0 时，[桌面流程](../tests/electron/meeting.spec.ts)使用模拟麦克风、本地 NLS 服务和本地 Chat Completions 接口。[智谱协议](../tests/anthropic.test.ts)单独使用模拟响应。[60 分钟会话](../tests/meeting.test.ts)通过推进业务时钟和模拟 Deepgram 事件验证队列、增量更新与落盘，实际连续运行时长仍待验证。

2027-01-01 在 VMware 的 Win10 上，v0.2.0 四项自检通过。Windows 本地朗读的中文题通过系统声回环完成在线转写和选段回答，见虚拟机内 01:29 保存的练习。FreeClip 2 麦克风只验证了本地电平和 VMware 输入来源，真人语音转写、双路并发仍待验证。

若 VMware 已选中耳机但自检无声，先查宿主机 WirePlumber 日志。本次切到通话模式后出现 `Failure in Bluetooth audio transport`，保留 mSBC 并断开重连耳机后恢复。用 `wpctl status` 在自检期间核对 VMware 的实际输入、输出，再看工作台的检测结果。

沿用[首版实机清单](validation.md#windows-实机验收)时，换用当前版本和真实的阿里云、智谱服务。11 月的 Windows ZIP 对应 v0.1.0。连续运行至少 60 分钟，检查会议回环、双路并发、设备切换、断网恢复及重启后凭据读取。

- **识别与派发**　用独立标注的面试对话核对问题识别率 ≥ 90%、连续追问无遗漏、无误发送。[问句集](../tests/questions.test.ts)含用于修正规则的文本，不能据此估算真实录音识别率。
- **首字延迟**　待测目标为手动提问到首字 ≤ 1.5 秒、自动回答从词尾到首字 ≤ 3 秒。后者包含断句与排队，手动截断还可能包含用户等待时间，验收时需分开统计。[本场耗时](../src/ui/Latency.tsx)只统计完整回答，各项独立计数。缺少末词时间的样本不计入词尾指标，需同时核对样本数和失败记录。
