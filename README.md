# AI 酒馆

AI 酒馆是一套本地自托管的角色扮演工作台。它支持 SillyTavern V1/V2/V3 角色卡和世界书、可排序的 Prompt 预设、用户人设，以及 OpenAI 兼容、Anthropic 和 Gemini 流式对话。

## 安装与启动

需要 Node.js **24 或更高版本**和 npm **11 或更高版本**。在项目根目录运行以下命令。

```bash
npm install
npm run dev
```

开发时从终端显示的 Vite 地址打开页面，通常是 [http://localhost:5173](http://localhost:5173)。Vite 将 `/api` 代理到 `http://localhost:3001`。如修改了后端端口，同时指定 `TAVERN_API_URL`，例如可同时设置以下变量。

```bash
PORT=3002 TAVERN_API_URL=http://127.0.0.1:3002 npm run dev
```

macOS 可双击 `启动AI酒馆.command`。依赖或构建产物缺失时，脚本会自动安装或构建，服务就绪后会打开浏览器。初次启动时保持终端窗口打开，按 Ctrl+C 停止服务。

生产模式统一从 Hono 服务访问页面和 API。启动命令如下。

```bash
npm run build
npm run start
```

本机打开 [http://localhost:3001](http://localhost:3001)，健康接口在 [http://localhost:3001/api/health](http://localhost:3001/api/health)。刷新任一应用内页面会加载前端入口，未知 API 仍返回 JSON 404。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3001` | 后端 HTTP 端口 |
| `HOST` | `0.0.0.0` | 监听全部网络接口。只在本机使用时可设为 `127.0.0.1` |
| `DATA_DIR` | 项目根目录的 `data/` | SQLite 数据库和角色、人设、背景资源目录，支持绝对路径 |
| `TAVERN_API_URL` | `http://localhost:3001` | 仅用于 Vite 开发代理 |

## 手机局域网访问

1. 电脑上运行 `npm run start`，保持 `HOST=0.0.0.0`。
2. 将手机和电脑接入同一 Wi‑Fi。在 macOS 可运行下方命令查看电脑的局域网 IP。
3. 在手机浏览器打开 `http://<电脑局域网 IP>:3001`。如果打不开，检查系统防火墙是否允许入站，以及 Wi‑Fi 是否开启客户端隔离。

```bash
ipconfig getifaddr "$(route -n get default | awk '/interface:/ {print $2}')"
```

酒馆是单用户应用，默认免登录。可在「工作台设置 → 安全与备份」设置局域网访问口令，之后手机可直接通过 HTTP 解锁。口令启用后，请求 API 和素材需要有效会话，健康检查仍可用。API Key 由后端保存，界面仅显示脱敏状态。

## 开始使用

1. 从首页点选角色，或直接拖入 `.png`、`.json`、`.charx` 角色卡开聊。角色库可编辑角色并导出 CCv2 JSON 或 PNG。
2. 对话里点「快速接入模型」，选厂商、粘贴密钥、选择自动发现的模型，再保存。模型菜单可直接切换当前会话的接入与模型。自定义地址和请求头在「工作台设置 → 模型接入」。
3. 在「会话设置」切换模型、人设、预设和世界书，也可以添加作者注释。用 `Cmd/Ctrl + Shift + I` 打开 Prompt 检查器，查看组装消息、Token 预算和世界书触发诊断。
4. 「提示词预设」默认是简洁模式，可直接设置文风、创意度和回复长度。上下文默认跟随识别出的模型；可关闭自动模式后输入手动上限。需要排列注入顺序时，切换「专家编排」。
5. 聊天默认 Enter 发送、Shift+Enter 换行。可在输入区或会话设置切换为 `Cmd/Ctrl + Enter`。生成期间点击「停止生成」，已收到的正文和思考内容会保存。

模型列表优先使用厂商接口返回的上下文和能力。厂商未提供字段时，酒馆会按可识别的模型家族补全参考值；如果列表没有模板推荐的模型，会预选厂商实际返回的模型。目录值只作为参考，部署和账号可用范围以厂商为准。[OpenAI 模型规格](https://developers.openai.com/api/docs/models/gpt-4o) · [Gemini 模型规格](https://ai.google.dev/gemini-api/docs/models) · [DeepSeek 模型变更记录](https://api-docs.deepseek.com/updates/)

## 抽卡、剧情分支与记忆

- 对最后一条角色回复点击「再刷一版」，即可追加一个 Swipe。用消息下方的左右箭头切换版本，查看各自的正文、思考与模型。在「更多消息操作」里可删除当前版本。
- 重生成历史角色回复会创建同楼层的剧情分支。编辑较早的用户消息时，也可选「从这里新开分支发送」。出现分叉后，可用楼层分支箭头或顶栏「分支图」切换。在任一消息的「更多消息操作」中可把这条路径另存为独立会话。
- 剧情记忆默认自动压缩。当待压缩原文至少有 8 条，且有效输入预算占用达到 72% 或滑窗将裁剪历史时，系统后台压缩较早内容，默认保留最近 6 条原文。分割线上方的原始聊天记录仍可重读。
- 点击分割线，在「会话设置 → 剧情记忆」查看、编辑、立即压缩、回退或清空检查点。更早的已覆盖消息被编辑后，分割线会提示重压。压缩水位、保留条数、原文跳过、专用模型和压缩指令都在默认折叠的「压缩高级设置」里。
- 普通检查点只在包含其覆盖消息的路径生效。Prompt 检查器会列出记忆的 Token 占用和已跳过的原文条数。切换分支后，检查器会使用该分支的检查点重新组装。

## 正则、对话迁移与外观

- 在「工作台设置 → 正则规则」添加规则或导入 SillyTavern Regex JSON，按全局或角色筛选、排序、启停。可先用测试器预览。展示规则只处理聊天阅读区，编辑器始终打开数据库原文。发送规则单独配置，在组装模型请求时应用。
- 在「新建对话」选择角色，展开「导入 ST .jsonl 记录」并选取文件。导入会保留记录里的备用回复（Swipe）。聊天右上角菜单可导出当前分支的 Markdown 或 TXT，也可导出含分支与 Swipe 的完整 JSON。三种格式均剔除思考链。
- 在「会话设置」展开「外观与立绘」即可上传或选择背景，调节模糊和遮罩，也可从当前角色的 `.charx` 素材启用桌面立绘及自动表情。背景与立绘默认关闭，窄屏隐藏立绘。

## 剧情状态栏

- 在「角色库 → 编辑角色 → 状态栏」切换原生或 HTML 沙箱模式。可用「恋爱养成」「奇幻 RPG」「悬疑推理」模板快速配置字段、初始值、数值范围和单轮变化上限。
- 状态栏可放在聊天顶部或会话设置，也可以在单个会话关闭。点击属性可手动修改当前消息版本的状态，点击重置按钮可恢复角色默认值。
- 模型每轮附带 `<tavern_state>{"ops":[…]}</tavern_state>` 指令，服务端结算并按消息和 Swipe 保存。切换 Swipe 或剧情分支时选取对应路径的快照。聊天默认隐藏这个协议块，编辑消息时保留原文。
- 自定义卡支持 HTML、内联 CSS、`data-tavern-field="字段键"` 数据绑定，以及用 `data-tavern-action="行动词"` 填写聊天草稿。脚本可在受限 Worker 监听 `tavern:state`，通过 `document.getElementById(id).textContent` 更新文字，并给有 ID 的按钮注册点击回调，用 `parent.postMessage({type: "tavern:action", promptText: "行动词"}, "*")` 填草稿。玩家确认后自行发送。卡片资源限内联内容，脚本使用受控接口。
- 所有旧角色默认关闭状态栏。SQLite Migration v5 在启动时自动执行，已有聊天可继续使用。

## AI 创作、朗读与群聊

- 在「角色库 → AI 生成角色」输入灵感，查看并修改草案，勾选要随卡保存的世界书词条，然后点「保存并开始对话」。在已有世界书的「条目管理」中可用「AI 扩写词条」批量生成，预览后仅导入选中的条目。两处都可在「语言与模型」内切换生成模型。
- 在「工作台设置 → 语音朗读（TTS）」配置语音服务并试听。可选 OpenAI 兼容服务、硅基流动、Fish Audio，或直接添加无需密钥的浏览器语音。角色详情的「语音」页支持专属音色、语速和朗读范围。角色消息的朗读按钮在有可用服务时显示，消息菜单可切换全文或仅读带引号的台词。
- 服务端语音去除 Markdown 和剧情状态协议块。相同服务、模型、音色、语速和清洗后文本复用本地音频，缓存目录为 `DATA_DIR/cache/tts`，上限 100 MiB，优先清理最久未使用的音频。
- 「新建对话 → 多角色群聊」可选 2–6 位角色。输入 `@` 选择发言人，或点排班条头像让指定角色发言。「会话设置 → 群聊成员管理」可设置轮流、加权随机或仅点名，调整发言顺序、权重和静音。
- 群聊保存每条回复的发言人，抽卡、分支与压缩沿用这份归属，各角色的剧情状态独立结算。SQLite Migration v6 在启动时自动执行，原有会话保持单人模式。

## 长期回忆与视觉小说剧场

- 在消息菜单选「收藏为永久回忆」，可将回忆设为跨会话通用、仅当前会话或置顶。角色详情的「长期回忆档案」支持搜索和编辑；「会话设置 → 长期回忆」可提取当前剧情、关闭跨会话继承或测试召回。Prompt 检查器显示实际注入用量、命中原因和跳过理由。
- 长期回忆默认使用本地 SQLite 全文检索与中文双字词匹配。可在「工作台设置 → 生图与回忆检索」配置可选 Embedding，服务不可用时自动回退本地检索。
- 在同一设置页添加 OpenAI 兼容、Gemini 或 ComfyUI 生图服务。角色消息出现「画插画」按钮后，可先让 AI 提炼画面描述并编辑，再生成 CG。插画随消息和 Swipe 保存，灯箱可设为房间背景、重画或删除。ComfyUI 的模型字段填写服务器上已安装的 checkpoint 文件名。Gemini 官方推荐选择当前图像生成模型。 [Gemini 图像生成](https://aistudio.google.com/docs/image-generation) · [ComfyUI 服务接口](https://docs.comfy.org/development/comfyui-server/comms_routes)
- 聊天顶栏可进入视觉小说剧场，查看 CG 和立绘，翻阅、抽卡或切回阅读。通过「会话设置 → 外观与立绘 → 氛围音资源」导入 MP3、OGG、WAV 或 M4A（20 MiB 以内）。选择曲目后，点击「播放氛围音」才会出声，阅读与剧场切换时可继续播放。
- SQLite Migration v7 在启动时自动执行。旧会话仍以阅读模式打开。

## 数据备份与迁移

「工作台设置 → 安全与备份」可下载整库 ZIP。默认脱敏备份包含 SQLite 和素材，移除聊天模型、TTS、生图和 Embedding 密钥，以及额外请求头和访问口令配置。恢复后可重新填写密钥、设置口令。完整备份保留这些配置，请按密钥文件保管。

在同一个入口上传 ZIP 并确认即可恢复。恢复将替换当前数据库和素材，服务会先校验 ZIP 路径和 SQLite 完整性，再切换连接。安装新库出错时会回滚到原库及素材。若正在生成回复或压缩记忆，请待操作完成后重试。

也可在停止服务后复制整个 `DATA_DIR`（默认 `data/`），再在目标机器把 `DATA_DIR` 指向该副本并启动。目录级副本包含 Provider 密钥。Phase 3 启动时自动执行 SQLite Migration v4，原有会话及其分支继续可用。

## 云端多人部署

默认 `TAVERN_MODE=local` 保留单机体验与可选的局域网口令。设置 `TAVERN_MODE=cloud` 后使用管理员与玩家账号。Migration v8 会将旧会话和人设归到首个管理员。

1. 在服务器上备份原 `data/`。Compose 把该目录挂载到 `/app/data`，请保证容器内 `node` 用户（UID/GID 1000）具有读写权限。生产镜像以非 root 运行。
2. 在发布公网域名前，通过部署环境或权限受限的 `.env` 配置 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。仅在尚无管理员时，两项变量才用于初始化。也可以先通过本机或 SSH 隧道访问 `/setup-admin` 完成初始化，再开放域名。
3. 执行 `docker compose up -d --build`。Compose 只把 3001 映射到宿主机回环地址。选择 [Caddy 配置](deploy/Caddyfile) 或 [Nginx 配置](deploy/nginx.conf)，换成实际域名。Caddy 可自动配置 HTTPS，Nginx 模板需填写实际证书路径。两种模板都按 SSE 流式转发。 [Caddy 流式转发](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming) · [Nginx 代理模块](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
4. 从 HTTPS 地址登录，在「运营管理」生成邀请码、调整额度、设置模型开放范围和查看安全审计。公开前可在角色设置中复核发布状态。玩家仅能查看自己的会话、人设和额度。

仅当应用端口由受控反代独占访问时启用 `TRUST_PROXY=true`。模板会覆盖客户端自带的转发头，并传递真实 HTTPS 协议、外部 Host 和客户端地址，使 Origin、登录限流及 `COOKIE_SECURE=auto` 正常工作。云端建议只开放 80/443；开发直连保留默认不信任转发头。每日额度以 UTC 刷新。

Prompt Shield 对玩家应用字段白名单、输入拦截和流式指纹检测。指纹检测覆盖与私有原文重合的片段，其匹配范围取决于文本与阈值。云端备份包含账号密码哈希和会话数据，请限制管理员和备份文件访问。脱敏备份会移除云会话签名密钥，恢复后需要重新登录。

## 验证

```bash
npm run typecheck && npm run test && npm run build
npm run start
```

生产冒烟覆盖首页 HTML、静态资源和核心 API。Phase 3 额外验证 Regex 展示与原文、ST 导入与 Swipe、Markdown 导出、背景和立绘、HTTP 登录与登出、脱敏备份与恢复，以及 390×844 移动布局。Phase 4 额外验证模板建卡、流式状态结算、Swipe 回档、分支切换、手动编辑、沙箱隔离及移动端布局。Phase 5 额外验证创卡草案、群聊点名与轮流发言、Swipe 和音频缓存。Phase 6 额外验证跨会话召回、CG 与 Swipe 绑定、剧场切换和氛围音 Range 播放。可用独立 `DATA_DIR` 存放验收数据。流式链路可用本地模拟 Provider 验证。

API 契约和实现范围见 [PLAN.md](PLAN.md)、[PLAN_PHASE2.md](PLAN_PHASE2.md)、[PLAN_PHASE3.md](PLAN_PHASE3.md)、[PLAN_PHASE4.md](PLAN_PHASE4.md)、[PLAN_PHASE5.md](PLAN_PHASE5.md) 和 [PLAN_PHASE6.md](PLAN_PHASE6.md)。
