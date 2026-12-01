# AI 酒馆（Tavern）从零开发工程实施计划（Codex 执行规范）

> 本文档面向 AI 编码代理（Codex）与工程团队，提供从零构建自托管现代化 AI 酒馆项目的完整架构、数据模型、核心引擎规格、API 契约、UI/UX 规范及分阶段验收里程碑。请严格按里程碑 **M0 → M7** 顺序推进，并在每个里程碑结束后运行对应验证命令。

---

## 1. 项目概述与目标（Overview & Scope）

### 1.1 产品定位
构建一个**本地 / 自托管的现代化 AI 角色扮演（Roleplay）Web 应用**，采用前后端分离架构：
- **跨端访问**：PC 桌面浏览器与手机移动浏览器自适应体验，支持局域网 / 内网穿透访问。
- **后端职责**：负责本地 SQLite 持久化、角色卡与多媒体资源本地存储、Prompt 编排与多模型 API 代理转发（彻底规避浏览器 CORS 限制，确保 API Key 仅保存在本地服务端，永不泄露至前端）。
- **核心差异化**：现代化、清爽克制的交互界面 + 对 **SillyTavern 核心生态**（Spec V1/V2/V3 角色卡、World Info 世界书、Prompt Manager 预设、多模型流式对话）的原生兼容；同时在数据库 Schema 与接口边界上为 Phase 2（分支对话树与 Swipe、正则与前端卡沙箱、混合长期记忆）预留零破坏扩展位。

### 1.2 Phase 1（MVP）范围界定

#### In-Scope（MVP 必做）
1. **角色卡导入 / 导出 / 管理**：支持 Spec V1/V2（`.png` / `.json`）及 V3（`.charx` / `.json` / `.png`）导入与元数据归一化，自动提取内嵌世界书与多媒体资源；支持导出标准 CCv2 `.json` 与 `.png`。
2. **多模型接入与流式对话**：统一接入 `openai_compatible`（覆盖 OpenAI、DeepSeek、OpenRouter、SiliconFlow、Ollama 及自定义中转站）、`anthropic`（Claude）、`gemini`（Google Gemini），支持实时流式输出（含 Reasoning 思考过程折叠展示）与中途停止生成。
3. **世界书（Lorebook）引擎**：支持全局/角色绑定世界书 CRUD、ST 原生对象格式与 CCv2/V3 数组格式导入导出、主/次关键词逻辑（`and_any` / `and_all` / `not_any` / `not_all`）、正则表达式匹配、常驻条目、递归扫描、按优先级 Token 预算截断、多位置注入（含 `at_depth` 聊天深度注入）以及内置触发测试器。
4. **提示词预设管理（Prompt Manager）**：可视化的 Prompt Block 顺序编排与启停控制、采样参数配置（Temperature、Top-P、Top-K、Min-P、Presence/Frequency Penalty 等）、用户人设（Persona）管理、作者注释（Author's Note）及 Dry-Run Prompt 预览检查器（Prompt Inspector）。
5. **线性对话管理**：支持新建/切换/重命名/删除会话、发送消息、编辑/复制/重生成（Regenerate）/续写（Continue）/从指定楼层截断删除、多开场白（`alternate_greetings`）切换。

#### Out-of-Scope（Phase 2 规划，MVP 不实现）
- 分支对话树可视化 UI 与同楼层多版本 Swipe 切换交互（但底层 `messages` 表保留 `parent_id`、`swipes_json`、`active_swipe_index` 字段）。
- 正则脚本替换引擎与 HTML/CSS/JS 前端卡沙箱（如 MVU 状态机、类 `JS-Slash-Runner` 扩展）。
- 向量 RAG 检索与周期自动摘要长期记忆系统。
- 多用户注册登录与权限体系（MVP 默认单机自托管模式，可选环境变量访问口令留待后续增强）。

### 1.3 目标运行环境（已实测验证）
- **Node.js**：`>= 24.0.0`（当前目标机器环境已验证为 `v24.22.2`，支持内置 `node:sqlite` 的 `DatabaseSync`）。
- **包管理器**：`npm` workspaces（当前机器环境已验证 `npm 11.19.1`，未安装 `pnpm`，**严禁使用 pnpm/yarn**）。
- **语言与编译**：TypeScript `strict: true`，前后端均采用 ESM（`"type": "module"`）。

---

## 2. 技术栈与依赖选型（Tech Stack & Dependencies）

### 2.1 Monorepo 架构
采用原生 `npm workspaces`，划分三个工作区：
- `packages/shared`（`@tavern/shared`）：前后端共享 TypeScript 类型定义、`zod` 校验 Schema、通用常量（默认预设块、Provider 模板）、Token counter 接口与纯函数估算器。
- `apps/server`（`@tavern/server`）：Hono 后端服务、SQLite 数据层、角色卡/世界书/Prompt/Provider 核心引擎与 REST/SSE 路由。
- `apps/web`（`@tavern/web`）：Vite + React 19 + Tailwind CSS v4 前端单页应用。

### 2.2 分工作区精确依赖清单（Exact Workspace Dependency Manifest）

以下版本号均已按 npm registry 与 React 19 生态兼容性核验，Codex 在初始化各工作区 `package.json` 时必须直接采用下列包名与版本范围，不得自行替换为未列出的重型框架：

#### 1) 根目录 `/package.json`（`devDependencies`）
| 依赖包 | 版本范围 | 用途说明 |
| :--- | :--- | :--- |
| `typescript` | `^7.0.0` | 全局 TypeScript 编译器（`strict: true`） |
| `tsx` | `^4.23.0` | 后端开发态 TS 热重载执行器 |
| `concurrently` | `^10.0.0` | 并行启动 `@tavern/server` 与 `@tavern/web` |
| `vitest` | `^5.1.2` | 服务端核心引擎与 API 单元测试运行器 |
| `@types/node` | `^24.0.0` | Node.js 24 类型定义（含内置 `node:sqlite` 类型） |

#### 2) 共享包 `packages/shared/package.json`（`@tavern/shared`）
| 类型 | 依赖包 | 版本范围 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `dependencies` | `zod` | `^4.6.0` | 前后端共享 DTO 校验与静态类型推导 |

#### 3) 后端 `apps/server/package.json`（`@tavern/server`）
| 类型 | 依赖包 | 版本范围 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `dependencies` | `@tavern/shared` | `*` | 引用工作区共享 Schema 与 Token 估算器 |
| `dependencies` | `hono` | `^4.13.0` | 轻量 Web 框架，原生支持 SSE 与 Web Standard API |
| `dependencies` | `@hono/node-server` | `^2.1.0` | Node.js HTTP 服务适配器与静态文件托管 |
| `dependencies` | `zod` | `^4.6.0` | 路由请求体验证 |
| `dependencies` | `fflate` | `^0.8.3` | 纯 JS 高性能 ZIP 解压，用于 `.charx` 容器解析 |
| `dependencies` | `nanoid` | `^6.0.0` | 纯 ESM 短唯一 ID 生成器 |
| **Node 内置** | `node:sqlite` 等 | — | **无需安装**：`node:sqlite` (`DatabaseSync`)、`node:zlib`、`node:fs/promises`、`node:path`、`node:crypto`、原生 `fetch` |

#### 4) 前端 `apps/web/package.json`（`@tavern/web`）
| 类型 | 依赖包 | 版本范围 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `dependencies` | `@tavern/shared` | `*` | 共享前端类型与默认常量 |
| `dependencies` | `react` | `^19.3.0` | React 19 核心库 |
| `dependencies` | `react-dom` | `^19.3.0` | React 19 DOM 渲染 |
| `dependencies` | `zustand` | `^5.1.0` | 轻量全局状态管理（UI 与流式聊天） |
| `dependencies` | `radix-ui` | `^1.8.0` | 统一无头 UI 原语包（原生支持 React 19，从 `'radix-ui'` 具名导入） |
| `dependencies` | `lucide-react` | `^1.84.0` | 统一线性图标库 |
| `dependencies` | `clsx` | `^2.1.1` | 条件类名拼接 |
| `dependencies` | `tailwind-merge` | `^3.7.0` | Tailwind 冲突类名合并 |
| `dependencies` | `class-variance-authority` | `^0.7.1` | UI 原子组件多变体（Variant）管理 |
| `dependencies` | `sonner` | `^2.0.8` | 轻量 Toast 操作反馈通知 |
| `dependencies` | `react-markdown` | `^10.1.0` | 聊天消息 Markdown 渲染 |
| `dependencies` | `remark-gfm` | `^4.0.1` | GFM 表格、删除线、任务列表支持 |
| `dependencies` | `rehype-sanitize` | `^6.0.0` | Markdown HTML 清洗，防止角色卡/模型输出 XSS |
| `dependencies` | `@dnd-kit/core` | `^6.3.1` | PromptBlock 拖拽排序核心 |
| `dependencies` | `@dnd-kit/sortable` | `^10.0.0` | PromptBlock 列表拖拽排序预设 |
| `dependencies` | `@dnd-kit/utilities` | `^3.2.2` | 拖拽 CSS transform 工具 |
| `devDependencies` | `vite` | `^8.4.0` | 前端构建与开发服务器 |
| `devDependencies` | `@vitejs/plugin-react` | `^6.3.0` | React 编译插件 |
| `devDependencies` | `tailwindcss` | `^4.3.0` | Tailwind CSS v4 |
| `devDependencies` | `@tailwindcss/vite` | `^4.3.0` | Tailwind v4 Vite 原生插件 |
| `devDependencies` | `@types/react` | `^19.3.0` | React 19 类型定义 |
| `devDependencies` | `@types/react-dom` | `^19.3.0` | ReactDOM 19 类型定义 |

### 2.3 明确禁止引入的依赖与方案（Disallowed Dependencies）
- **禁止**引入 `better-sqlite3`、`sqlite3` 或 `prisma`：必须使用 Node 24 内置 `node:sqlite`，避免原生 C++ 编译失败或引入重型 ORM。
- **禁止**使用 `pnpm` 或 `yarn`：目标环境统一使用 `npm` workspaces。
- **禁止**引入 `axios`：统一使用前后端原生 `fetch`。
- **禁止**引入重型 UI 组件库（`antd`、`@mui/*`、`@chakra-ui/*`、`element-plus`）或 CSS-in-JS 库（`styled-components`、`@emotion/*`）：统一采用 Tailwind CSS v4 + `radix-ui` 本地封装原子组件。
- **禁止**引入各 LLM 厂商重型 SDK（`openai`、`@anthropic-ai/sdk`、`@google/genai`）：统一用原生 `fetch` + 统一 SSE 解析器实现适配器。
- **禁止**使用原生 `EventSource`（不支持 POST JSON 体）以及浏览器原生 `window.alert` / `window.confirm`（统一用 `sonner` Toast 与 `ConfirmDialog`）。

### 2.4 关键依赖版本注意事项
- **`zod@^4.6.0`**：采用 Zod v4 语法，字典校验请使用双参数 `z.record(z.string(), z.unknown())`，避免使用已移除的单参数 `z.record()` 写法。
- **`radix-ui@^1.8.0`**：已合并为统一单包，直接从 `'radix-ui'` 具名导入所需原语（如 `import { Dialog, Select, Switch, Slider, Tabs, DropdownMenu, Collapsible, Tooltip } from 'radix-ui'`），无需单独安装 `@radix-ui/react-*`。
- **`nanoid@^6.0.0`**：纯 ESM 包，与全仓库 `"type": "module"` 配置一致。
- **`@types/node@^24.0.0`**：与目标环境 Node.js `v24.22.2` 精准匹配，确保 `import { DatabaseSync } from 'node:sqlite'` 具备完整类型提示。

---

## 3. 目录结构规划（Repository Layout）

```text
Tavern/
├── PLAN.md
├── README.md
├── package.json                       # npm workspaces 根配置与统一脚本
├── tsconfig.base.json                 # 共享 TS strict 编译基线
├── .gitignore                         # 忽略 node_modules, dist, data/, .env
├── data/                              # 运行时本地数据（不入库）
│   ├── tavern.db                      # SQLite 主数据库（WAL 模式）
│   └── assets/                        # 角色多媒体资源目录
│       └── <characterId>/
├── packages/
│   └── shared/
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           ├── schemas/
│           │   ├── character.ts       # CCv2/CCv3/DB Character DTO
│           │   ├── lorebook.ts        # Lorebook & Entry Schema
│           │   ├── preset.ts          # PromptBlock & SamplerParams Schema
│           │   ├── provider.ts        # Provider 类型与模板常量
│           │   ├── persona.ts         # Persona Schema
│           │   └── chat.ts            # Chat, Message, StreamRequest, SSE 事件类型
│           └── utils/
│               └── token-counter.ts   # TokenCounter 接口与中英混合启发式估算
├── apps/
│   ├── server/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   └── src/
│   │       ├── index.ts               # 服务入口（绑定 0.0.0.0:3001 或 PORT，托管前端静态产物）
│   │       ├── app.ts                 # Hono 实例组装、全局错误处理、静态资源中间件
│   │       ├── env.ts                 # 环境变量与数据目录解析（DATA_DIR, PORT, HOST）
│   │       ├── db/
│   │       │   ├── connection.ts      # DatabaseSync 单例与 PRAGMA 配置
│   │       │   ├── migrations.ts      # 幂等 SQL 迁移器
│   │       │   ├── seed.ts            # 首次启动默认数据（预设/人设/引导卡）
│   │       │   └── repositories/      # 按领域划分的数据访问层
│   │       │       ├── character.repo.ts
│   │       │       ├── lorebook.repo.ts
│   │       │       ├── preset.repo.ts
│   │       │       ├── provider.repo.ts
│   │       │       ├── persona.repo.ts
│   │       │       └── chat.repo.ts
│   │       ├── core/
│   │       │   ├── card-parser/
│   │       │   │   ├── png-chunks.ts  # PNG tEXt/iTXt 读取、写入与 CRC32 校验
│   │       │   │   ├── charx.ts       # .charx ZIP 安全解压与 assets 提取
│   │       │   │   ├── normalize.ts   # V1/V2/V3 JSON 归一化与导出序列化
│   │       │   │   └── index.ts
│   │       │   ├── lorebook/
│   │       │   │   ├── normalize.ts   # ST 对象格式 / CCv2/V3 数组格式归一化
│   │       │   │   ├── matcher.ts     # 关键词、正则、二级逻辑、递归触发与预算算法
│   │       │   │   └── index.ts
│   │       │   ├── prompt/
│   │       │   │   ├── macros.ts      # {{char}}/{{user}} 等宏替换引擎
│   │       │   │   ├── assembler.ts   # PromptBlock 编排、at_depth 注入与历史窗口裁剪
│   │       │   │   └── index.ts
│   │       │   └── providers/
│   │       │       ├── adapter.ts     # LLMProviderAdapter 接口与统一 Chunk 类型
│   │       │       ├── sse-parser.ts  # 通用上游 SSE 增量行解析器
│   │       │       ├── openai.ts      # OpenAI 兼容适配器（含 reasoning_content & /models）
│   │       │       ├── anthropic.ts   # Anthropic Messages 适配器（交替角色归一化）
│   │       │       ├── gemini.ts      # Google Gemini 适配器
│   │       │       └── index.ts
│   │       ├── routes/
│   │       │   ├── health.ts
│   │       │   ├── characters.ts
│   │       │   ├── assets.ts
│   │       │   ├── lorebooks.ts
│   │       │   ├── presets.ts
│   │       │   ├── providers.ts
│   │       │   ├── personas.ts
│   │       │   └── chats.ts
│   │       └── __tests__/             # 单元测试与集成测试
│   └── web/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts             # 开发态 /api 代理至后端 3001
│       ├── index.html
│       └── src/
│           ├── main.tsx
│           ├── App.tsx
│           ├── lib/
│           │   └── cn.ts              # tailwind-merge + clsx 类名合并工具函数
│           ├── styles/
│           │   └── index.css          # Tailwind v4 + Warm Obsidian/Parchment CSS 变量 Tokens
│           ├── api/
│           │   ├── client.ts          # fetch 封装、统一错误解析与 POST SSE 流式消费器
│           │   ├── characters.ts
│           │   ├── lorebooks.ts
│           │   ├── presets.ts
│           │   ├── providers.ts
│           │   ├── personas.ts
│           │   └── chats.ts
│           ├── stores/
│           │   ├── ui.store.ts        # 主题、导航视图、左右抽屉状态
│           │   └── chat.store.ts      # 当前会话、消息列表、流式增量与 AbortController
│           └── components/
│               ├── ui/                # 16 个 Radix + Tailwind 原子组件（Button, Input, Textarea, Select, Switch, Slider, Dialog, Drawer, DropdownMenu, Tabs, Collapsible, Tooltip, Badge, TagInput, ConfirmDialog, EmptyState, Skeleton）
│               ├── layout/            # 三栏响应式外壳（Sidebar, TopBar, ContextDrawer）
│               ├── chat/              # ChatView, MessageBubble, Composer, PromptInspectorModal
│               ├── characters/        # CharacterLibrary, ImportDropzone, CharacterDetailDrawer
│               ├── lorebooks/         # LorebookManager, EntryEditor, TriggerTester
│               ├── presets/           # PresetManager, BlockListEditor, SamplerForm
│               ├── providers/         # ProviderSettings, TemplatePicker
│               └── personas/          # PersonaManager
```

### 3.1 根目录 `package.json` 必须提供的标准脚本
```json
{
  "name": "tavern",
  "private": true,
  "type": "module",
  "workspaces": [
    "packages/*",
    "apps/*"
  ],
  "scripts": {
    "dev": "concurrently -n server,web -c cyan,magenta \"npm --workspace=@tavern/server run dev\" \"npm --workspace=@tavern/web run dev\"",
    "build": "npm --workspace=@tavern/shared run build && npm --workspace=@tavern/server run build && npm --workspace=@tavern/web run build",
    "start": "npm --workspace=@tavern/server run start",
    "typecheck": "npm --workspace=@tavern/shared run typecheck && npm --workspace=@tavern/server run typecheck && npm --workspace=@tavern/web run typecheck",
    "test": "npm --workspace=@tavern/server run test"
  }
}
```

---

## 4. SQLite 数据库设计（Database Schema）

### 4.1 连接配置与迁移规则
- 使用 Node.js 内置 `node:sqlite` 的 `DatabaseSync` 打开 `DATA_DIR/tavern.db`（测试环境支持 `:memory:`）。
- 打开连接后必须立即执行：
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  ```
- 所有 SQL 迁移通过 `schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)` 管理，保证幂等执行。
- **重要提示（`node:sqlite` 参数规则）**：`DatabaseSync` 绑定参数不允许传入 `undefined`，所有可选参数写入前必须显式转为 `null`。

### 4.2 完整建表 SQL（10 张表）

```sql
-- 1. 迁移记录表
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

-- 2. 角色卡表
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT 'chara_card_v2', -- 'chara_card_v1' | 'chara_card_v2' | 'chara_card_v3' | 'custom'
  avatar_path TEXT,                           -- 相对 DATA_DIR/assets 的路径，如 '<charId>/avatar.png'
  description TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  scenario TEXT NOT NULL DEFAULT '',
  first_mes TEXT NOT NULL DEFAULT '',
  mes_example TEXT NOT NULL DEFAULT '',
  creator_notes TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  post_history_instructions TEXT NOT NULL DEFAULT '',
  alternate_greetings_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  creator TEXT NOT NULL DEFAULT '',
  character_version TEXT NOT NULL DEFAULT '',
  assets_json TEXT NOT NULL DEFAULT '[]',     -- CCv3 assets 元数据数组
  extensions_json TEXT NOT NULL DEFAULT '{}', -- 保留三方扩展字段以便无损导出
  embedded_lorebook_id TEXT,                  -- 若导入时携带 character_book 则自动创建并关联
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (embedded_lorebook_id) REFERENCES lorebooks(id) ON DELETE SET NULL
);

-- 3. 世界书表
CREATE TABLE IF NOT EXISTS lorebooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scan_depth INTEGER NOT NULL DEFAULT 4,
  token_budget INTEGER NOT NULL DEFAULT 2048,
  recursive_scanning INTEGER NOT NULL DEFAULT 0,   -- 0 | 1
  max_recursion_steps INTEGER NOT NULL DEFAULT 3,
  is_global INTEGER NOT NULL DEFAULT 0,            -- 1 表示所有对话默认启用
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. 世界书条目表
CREATE TABLE IF NOT EXISTS lorebook_entries (
  id TEXT PRIMARY KEY,
  lorebook_id TEXT NOT NULL,
  uid INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  keys_json TEXT NOT NULL DEFAULT '[]',
  secondary_keys_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,              -- 0 | 1
  constant INTEGER NOT NULL DEFAULT 0,             -- 0 | 1 (常驻触发)
  selective INTEGER NOT NULL DEFAULT 1,            -- 0 | 1 (启用二级关键词)
  selective_logic TEXT NOT NULL DEFAULT 'and_any', -- 'and_any' | 'not_all' | 'not_any' | 'and_all'
  use_regex INTEGER NOT NULL DEFAULT 0,            -- 0 | 1
  case_sensitive INTEGER NOT NULL DEFAULT 0,       -- 0 | 1
  insertion_order INTEGER NOT NULL DEFAULT 100,    -- 同位置桶内升序排列
  priority INTEGER NOT NULL DEFAULT 100,           -- 预算竞争时降序保留
  position TEXT NOT NULL DEFAULT 'after_char',     -- 'before_char' | 'after_char' | 'top' | 'bottom' | 'at_depth'
  depth INTEGER NOT NULL DEFAULT 4,                -- 仅 position = 'at_depth' 时有效
  role TEXT NOT NULL DEFAULT 'system',             -- 'system' | 'user' | 'assistant'
  exclude_recursion INTEGER NOT NULL DEFAULT 0,    -- 1: 不被其他条目文本递归触发
  prevent_recursion INTEGER NOT NULL DEFAULT 0,    -- 1: 自身内容不触发后续递归
  extensions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (lorebook_id) REFERENCES lorebooks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lorebook_entries_book_order
  ON lorebook_entries(lorebook_id, insertion_order);

-- 5. 角色-世界书多对多绑定表（角色附加世界书）
CREATE TABLE IF NOT EXISTS character_lorebooks (
  character_id TEXT NOT NULL,
  lorebook_id TEXT NOT NULL,
  PRIMARY KEY (character_id, lorebook_id),
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (lorebook_id) REFERENCES lorebooks(id) ON DELETE CASCADE
);

-- 6. 提示词预设表
CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt_blocks_json TEXT NOT NULL,   -- PromptBlock[] JSON
  sampler_params_json TEXT NOT NULL,  -- SamplerParams JSON
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 7. 模型 Provider 表
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,                 -- 'openai_compatible' | 'anthropic' | 'gemini'
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  models_cache_json TEXT NOT NULL DEFAULT '[]',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 8. 用户人设表
CREATE TABLE IF NOT EXISTS personas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar_path TEXT,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 9. 会话表
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  character_id TEXT NOT NULL,
  persona_id TEXT,
  preset_id TEXT,
  provider_id TEXT,
  model_override TEXT,
  author_note TEXT NOT NULL DEFAULT '',
  author_note_depth INTEGER NOT NULL DEFAULT 2,
  author_note_role TEXT NOT NULL DEFAULT 'system', -- 'system' | 'user' | 'assistant'
  active_lorebook_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE SET NULL,
  FOREIGN KEY (preset_id) REFERENCES presets(id) ON DELETE SET NULL,
  FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_chats_character_updated
  ON chats(character_id, updated_at DESC);

-- 10. 消息表（为 Phase 2 分支树与 Swipe 预留字段）
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  parent_id TEXT,                                 -- Phase 2 树形分支预留，MVP 指向前一条消息或 NULL
  seq INTEGER NOT NULL,                           -- MVP 线性楼层序号（1, 2, 3...）
  role TEXT NOT NULL,                             -- 'user' | 'assistant' | 'system'
  content TEXT NOT NULL,
  swipes_json TEXT NOT NULL DEFAULT '[]',         -- MVP 同步写入 [content]
  active_swipe_index INTEGER NOT NULL DEFAULT 0,  -- MVP 固定为 0
  token_count INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',       -- 存放 reasoning, model, usage 等
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_seq
  ON messages(chat_id, seq ASC);
```

### 4.3 首次启动内置种子数据（Seed）
在 `db/seed.ts` 中实现幂等初始化（仅当对应表为空时插入，避免覆盖用户修改或删除后重复插入——建议通过 `seed_state` 或仅在 `presets`/`personas`/`characters` 全为空的全新数据库时执行一次）：
1. **默认预设（Default RP Preset）**：`is_default = 1`，包含标准角色扮演系统指令、默认块顺序（详见 5.3 节）及稳健的采样参数（`context_window: 32768`, `max_tokens: 2048`, `temperature: 0.85`, `top_p: 0.95`）。
2. **默认用户人设（User）**：`name: "User"`, `description: ""`, `is_default = 1`。
3. **内置引导角色卡（Tavern Guide）**：一张开箱即用的欢迎角色卡，包含 `first_mes`（说明如何配置模型 Provider、导入 `.png`/`.json`/`.charx` 角色卡以及开启世界书）和至少 1 个 `alternate_greetings`（供测试切换开场白）。

---

## 5. 核心引擎规格说明（Core Engine Specifications）

### 5.1 角色卡解析与导出引擎（`core/card-parser`）

#### 输入解析支持
1. **PNG 解析（`png-chunks.ts`）**：
   - 校验 PNG 文件头 8 字节魔数：`89 50 4E 47 0D 0A 1A 0A`。
   - 顺序遍历所有 Chunk（`length` BigEndian uint32 + 4 字节 `type` + `data` + 4 字节 CRC），直到 `IEND`。
   - 解析 `tEXt`（`keyword\0text`，Latin-1 / UTF-8）与 `iTXt`（`keyword\0compressionFlag\0compressionMethod\0languageTag\0translatedKeyword\0text`，若 `compressionFlag === 1` 使用 `zlib.inflateSync` 解压）。
   - **优先级**：若同时存在 `ccv3` 与 `chara`，**优先使用 `ccv3`**，否则回退读取 `chara`。
   - 将提取到的 Base64 字符串解码为 UTF-8 JSON 字符串并解析；同时将原 PNG 文件保存为角色头像 `data/assets/<characterId>/avatar.png`。
2. **JSON 解析（`normalize.ts`）**：
   - **CCv3**（`spec === 'chara_card_v3'` 且含 `data`）：提取全部 V3 字段及 `assets`、`character_book`。
   - **CCv2**（`spec === 'chara_card_v2'` 或顶层含 `data` 对象）：提取 V2 字段及 `character_book`。
   - **CCv1**（顶层扁平字段，无 `data` 包裹）：映射 `name`, `description`, `personality`, `scenario`, `first_mes`, `mes_example` 等。
3. **`.charx` 解析（`charx.ts`）**：
   - 使用 `fflate.unzipSync(buffer)` 解压 ZIP 容器。
   - **安全校验（强制）**：
     - 限制解压后总字节数上限（如 `50 * 1024 * 1024` = 50MB）及单文件上限，防止 ZIP 炸弹。
     - 拒绝任何包含 `..`、以 `/` 或 `\` 开头、或包含驱动器前缀的 Zip Slip 路径。
   - 定位根目录 `card.json`（兼容大小写或前导 `./`），按 CCv3 Schema 解析。
   - 媒体提取：遍历 `data.assets` 中声明的 `embedded://...` 资源及压缩包内 `assets/` 目录文件，仅允许扩展名白名单（`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp3`, `.ogg`, `.wav`），落地至 `data/assets/<characterId>/...`。
   - 主头像选择：优先选择 `assets` 中 `type === 'icon' && name === 'main'` 对应的本地文件，其次选择第一张图片文件作为 `avatar_path`。
4. **内嵌世界书处理**：
   - 若解析出的 `character_book` 非空且至少含 1 条 entry（或有有效配置），自动调用世界书归一化逻辑创建一条 `lorebooks` 记录并写入 `characters.embedded_lorebook_id`。

#### 导出支持
- **JSON 导出**：输出标准 `chara_card_v2` JSON（如原卡存在内嵌世界书，同步组装 `data.character_book`）。
- **PNG 导出**：若角色有 PNG 头像则以原头像为底图（否则生成一张最小化合法纯色 PNG 底图），移除旧的 `chara`/`ccv3` Chunk，在 `IHDR` 之后插入新的 `tEXt` Chunk（keyword = `chara`, value = Base64(UTF-8 JSON)），使用标准 **IEEE 802.3 CRC32**（多项式 `0xedb88320`）重算 Chunk CRC 并输出完整 PNG Buffer。

---

### 5.2 世界书引擎（`core/lorebook`）

#### 导入归一化（`normalize.ts`）
必须同时兼容两种主流导出结构：
1. **数组格式**（CCv2/CCv3 `character_book.entries: [...]`）。
2. **对象格式**（SillyTavern 独立导出的 World Info JSON：`entries: { "0": {...}, "1": {...} }`）。

字段映射规范：
- `enabled`：若存在 `disable: boolean` 则取 `!disable`，否则读取 `enabled ?? true`。
- `keys` / `secondary_keys`：兼容 `keys` 与 `key`，兼容 `secondary_keys` 与 `keysecondary`。
- `position`（数字或字符串统一归一化）：
  - `0` / `'before_char'` -> `'before_char'`
  - `1` / `'after_char'` -> `'after_char'`
  - `2` / `'top'` / `'before_an'` -> `'top'`
  - `3` / `'bottom'` / `'after_an'` -> `'bottom'`
  - `4` / `'at_depth'` -> `'at_depth'`
  - 若 `extensions.position` 为标准字符串且合法则参考规范化，未知值兜底为 `'after_char'`。
- `role`：`0` -> `'system'`，`1` -> `'user'`，`2` -> `'assistant'`（兼容直接传入字符串）。
- `selective_logic`：`0` -> `'and_any'`，`1` -> `'not_all'`，`2` -> `'not_any'`，`3` -> `'and_all'`（兼容字符串）。

#### 触发与预算算法（`matcher.ts`）
输入：活跃的世界书集合（含全局世界书 + 会话勾选世界书）、最近聊天消息数组、`TokenCounter`。
执行流程：
1. **初始扫描文本构建**：取最近 `scan_depth` 条消息内容拼接为扫描缓冲区 `baseText`。
2. **关键词匹配函数 `matchKey(text, rawKey, { useRegex, caseSensitive })`**：
   - 若 `useRegex === true` 或 `rawKey` 形如 `/pattern/flags`：尝试用 `new RegExp(pattern, flags)` 匹配；**必须 `try/catch` 捕获非法正则**，出错时判定为不匹配并在诊断结果中记录 warning，严禁抛出异常中断对话。
   - 普通关键词：按 `caseSensitive` 进行子串包含匹配。
3. **条目触发判断**：
   - 跳过 `enabled === false` 的条目。
   - 若 `constant === true`：直接触发。
   - 否则：先检查 `keys` 至少命中一个主关键词；若 `selective === true` 且 `secondary_keys.length > 0`，按 `selective_logic` 校验：
     - `and_any`：至少命中 1 个次关键词；
     - `and_all`：命中全部次关键词；
     - `not_any`：次关键词一个都不命中；
     - `not_all`：并非全部次关键词都命中。
4. **递归扫描（当任一激活世界书开启 `recursive_scanning`）**：
   - 将本轮新触发条目（且 `prevent_recursion === false`）的 `content` 追加到下一轮扫描文本中；
   - 下一轮仅扫描尚未触发且 `exclude_recursion === false` 的条目；
   - 循环最多执行 `max_recursion_steps` 轮或直到无新条目触发。
5. **Token 预算与排序**：
   - 先对常驻条目与触发条目估算 Token；
   - 按 `priority` **降序**（同等优先级按 `insertion_order` 升序）依次纳入，累加 Token 不超过世界书 `token_budget`（若某条超出剩余预算则跳过并记录 `budgetDropped`）；
   - 将最终入选条目分入 5 个位置桶（`top`, `before_char`, `after_char`, `bottom`, `at_depth`），**每个桶内按 `insertion_order` 升序排列**。
6. **诊断输出（Trace）**：返回 `{ buckets, triggeredEntries, droppedEntries, warnings, totalTokens }`，供 Prompt Inspector 与世界书“触发测试器”直接展示。

---

### 5.3 提示词编排与上下文组装流水线（`core/prompt`）

#### 宏替换引擎（`macros.ts`）
在发送给模型前，对各 Prompt 块、角色字段、Author's Note 及世界书内容执行 `resolveMacros(text, ctx)`：
- 支持标准宏（大小写不敏感匹配常见变体，优先标准写法）：
  - `{{char}}`：当前角色名
  - `{{user}}`：当前用户人设名（未选人设时默认为 `User`）
  - `{{persona}}`：当前用户人设描述
  - `{{description}}`、`{{personality}}`、`{{scenario}}`、`{{system}}`：角色卡对应字段
  - `{{lastMessage}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}`：最近对应消息内容
  - `{{time}}`、`{{date}}`、`{{weekday}}`：当前本地时间/日期/星期
  - `{{random::opt1::opt2::...}}`：随机挑选一个选项

#### `PromptBlock[]` 默认编排顺序
预设中的 `prompt_blocks_json` 为有序数组，每项结构：
```ts
interface PromptBlock {
  id: string;
  identifier:
    | 'main'
    | 'lore_top'
    | 'persona'
    | 'lore_before_char'
    | 'char_description'
    | 'char_personality'
    | 'char_scenario'
    | 'char_system'
    | 'lore_after_char'
    | 'mes_example'
    | 'chat_history'
    | 'lore_bottom'
    | 'post_history'
    | 'custom';
  name: string;
  role: 'system' | 'user' | 'assistant';
  content: string;   // 系统块或自定义块的正文模板；槽位型块（如 char_description/chat_history）可为空或作包装模板
  enabled: boolean;
  injection_position?: 'relative' | 'at_depth';
  injection_depth?: number;
}
```
默认推荐顺序：
`main` -> `lore_top` -> `persona` -> `lore_before_char` -> `char_description` -> `char_personality` -> `char_scenario` -> `char_system` -> `lore_after_char` -> `mes_example` -> `chat_history` -> `lore_bottom` -> `post_history`。

#### 上下文裁剪与 `at_depth` 注入（`assembler.ts`）
1. **固定块生成**：按 `prompt_blocks` 顺序展开除 `chat_history` 外的启用块（跳过内容为空白字符串的块），以及所有 `injection_position === 'at_depth'` 的自定义块。
2. **深度条目合并**：收集世界书 `at_depth` 桶条目 + 会话 `author_note`（若非空）+ 预设内 `at_depth` 自定义块，记录其目标 `depth`（距最新一条历史消息倒数第 N 条之前）与 `role`。
3. **Token 预算计算**：
   - 使用 `TokenCounter` 接口（默认实现 `HeuristicTokenCounter`：CJK 字符按约 `1.5 字符 / token`，ASCII 字符按约 `4 字符 / token`，每条消息加 `4` token 角色开销）。
   - `historyBudget = Math.max(256, samplerParams.context_window - samplerParams.max_tokens - fixedTokens - depthInjectedTokens)`。
4. **历史消息裁剪**：
   - 从最新消息向最旧消息倒序累加 Token；
   - 超出 `historyBudget` 停止，**但无论如何必须至少保留最新一条 `user` 消息**（防止超长输入时把当前提问裁剪掉）；
   - 将保留的历史消息恢复正序，并将 `at_depth` 条目精准插入到对应倒数深度位置。
5. **Dry-Run 预览输出（Prompt Inspector）**：
   - 返回：`{ messages: Array<{ role, content, source, tokens }>, stats: { totalTokens, contextWindow, maxResponseTokens, fixedTokens, historyTokens, loreTokens, droppedMessagesCount }, loreTrace }`。

---

### 5.4 多模型 Provider 适配层与 SSE 流式协议（`core/providers`）

#### 统一适配器接口（`adapter.ts`）
```ts
export type UnifiedStreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'usage'; promptTokens?: number; completionTokens?: number; totalTokens?: number }
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; code: string; message: string };

export interface LLMProviderAdapter {
  streamChat(params: {
    provider: ProviderConfig;
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    sampler: SamplerParams;
    signal: AbortSignal;
  }): AsyncIterable<UnifiedStreamEvent>;

  testConnection(provider: ProviderConfig, signal: AbortSignal): Promise<{ ok: boolean; latencyMs: number; message: string }>;
  listModels?(provider: ProviderConfig, signal: AbortSignal): Promise<string[]>;
}
```

#### 三大适配器实现要点
1. **`openai_compatible`（`openai.ts`）**：
   - 拼接 `${normalizeBaseUrl(base_url)}/chat/completions`（自动处理末尾 `/` 与是否已包含 `/v1` 的情况）。
   - 请求体：`model`, `messages`, `stream: true`, `temperature`, `top_p`, `max_tokens`, `presence_penalty`, `frequency_penalty`, `stop`（仅传递非 `undefined` 字段）。
   - 解析 SSE `data: {...}` 与 `data: [DONE]`：
     - 读取 `choices[0]?.delta?.reasoning_content`（或 `reasoning`）产出 `reasoning` 事件；
     - 读取 `choices[0]?.delta?.content` 产出 `delta` 事件；
     - 读取 `usage` 产出 `usage` 事件。
   - `listModels`：调用 `GET ${base_url}/models` 提取 `data[].id`。
2. **`anthropic`（`anthropic.ts`）**：
   - 请求 `${base_url}/v1/messages`，Header 携带 `x-api-key`、`anthropic-version: 2023-06-01`、`content-type: application/json`。
   - **消息归一化（关键）**：
     - 将所有顶层 `system` 角色消息合并拼接至顶层 `system` 字符串参数；
     - 若剩余消息中出现连续同角色（如连续两条 `user` 或连续两条 `assistant`），合并为一个消息对象（用 `\n\n` 连接），确保严格交替且首条非 `assistant`（必要时前置简短 `user` 占位）。
   - 解析 Anthropic SSE 事件：`content_block_delta` 中 `delta.type === 'thinking_delta'` -> `reasoning`，`delta.type === 'text_delta'` -> `delta`；`message_delta` 提取 `usage`；`message_stop` -> `done`。
3. **`gemini`（`gemini.ts`）**：
   - 请求 `${base_url}/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${api_key}`（支持 `x-goog-api-key` Header）。
   - 将顶部 `system` 消息映射到 `systemInstruction: { parts: [{ text }] }`；其余消息映射角色 `'user' | 'model'`，合并连续同角色消息。
   - 读取 `candidates[0]?.content?.parts[]` 中 `part.thought === true` 产出 `reasoning`，普通 `part.text` 产出 `delta`，`usageMetadata` 产出 `usage`。

#### 流式对话生命周期（`POST /api/chats/:chatId/messages/stream`）
- 请求体支持三种模式：
  - `mode: 'send'`：传入 `content: string`，先落库用户消息，再创建助手响应；
  - `mode: 'regenerate'`：传入 `targetMessageId?: string`（默认最后一条 assistant 消息），删除/替换该条及之后内容（MVP 仅针对末尾 assistant 重生成，或从指定 assistant 截断重生成）并重新生成；
  - `mode: 'continue'`：基于当前最后一条 assistant 消息继续续写（将末尾 assistant 内容作为 prefix 引导续写，并将新生成文本追加到该条消息中）。
- **下游 SSE 事件格式**：
  - `event: start` -> `{ userMessageId?, assistantMessageId }`
  - `event: reasoning` -> `{ text }`
  - `event: delta` -> `{ text }`
  - `event: done` -> `{ message, usage? }`
  - `event: error` -> `{ code, message }`
- **前端消费与中止**：前端**必须使用 `fetch` + `ReadableStream` + `AbortController`**（原生 `EventSource` 仅支持 `GET`，无法携带 POST JSON 体）。当用户点击“停止生成”或连接断开触发 `signal.abort()` 时，后端立即中止上游 LLM `fetch`，并将已流式收到的 `content` 与 `reasoning` 持久化保存至 SQLite，避免数据丢失。

---

## 6. REST & SSE API 契约（API Specification）

所有 API 响应均遵循统一约定：
- 成功：返回标准 JSON（`200` / `201`）或二进制/流响应。
- 错误：统一返回 `{ "error": { "code": string, "message": string, "details"?: unknown } }`，配合语义化 HTTP 状态码（`400`, `404`, `409`, `502`, `500`）。

| 模块 | 方法与路径 | 请求 / 响应要点 |
| :--- | :--- | :--- |
| **系统** | `GET /api/health` | 返回 `{ status: "ok", version, sqlite: "ok", timestamp }` |
| **角色卡** | `GET /api/characters` | 支持 `?q=&tag=` 过滤；返回角色列表（含默认开场白摘要与关联世界书数） |
| | `POST /api/characters` | 手动创建空白/自定义角色卡 |
| | `POST /api/characters/import` | `multipart/form-data` 上传 `.png` / `.json` / `.charx`，自动解析并返回完整角色与关联世界书 ID |
| | `GET /api/characters/:id` | 返回角色完整字段、绑定世界书列表与会话列表 |
| | `PATCH /api/characters/:id` | 更新角色设定、`alternate_greetings`、标签与绑定世界书 |
| | `DELETE /api/characters/:id` | 删除角色及本地 `data/assets/<id>` 目录 |
| | `POST /api/characters/:id/avatar` | `multipart/form-data` 上传替换角色头像 |
| | `GET /api/characters/:id/export` | `?format=json\|png` 导出标准 CCv2 JSON 或带 `chara` Chunk 的 PNG |
| **资源** | `GET /api/assets/:characterId/*` | 安全校验路径后流式返回本地角色图片/音频资源（带 MIME 与缓存头） |
| **世界书** | `GET /api/lorebooks` | 返回世界书列表及条目计数 |
| | `POST /api/lorebooks` | 新建世界书 |
| | `POST /api/lorebooks/import` | 上传或提交 JSON（兼容 ST 对象型与 CCv2/V3 数组型） |
| | `GET /api/lorebooks/:id` | 返回世界书详情与全部条目 |
| | `PATCH /api/lorebooks/:id` | 更新扫描深度、预算、递归与全局开关 |
| | `DELETE /api/lorebooks/:id` | 删除世界书 |
| | `GET /api/lorebooks/:id/export` | 导出 SillyTavern 兼容 JSON |
| | `POST /api/lorebooks/:id/entries` | 新增条目 |
| | `PATCH /api/lorebooks/:id/entries/:entryId` | 更新条目 |
| | `DELETE /api/lorebooks/:id/entries/:entryId` | 删除条目 |
| | `POST /api/lorebooks/:id/test` | 触发测试器：输入 `{ messages: string[] }`，返回命中条目、递归轮次、预算截断与 warnings |
| **预设** | `GET /api/presets` | 获取所有预设 |
| | `POST /api/presets` | 新建或导入预设 |
| | `PATCH /api/presets/:id` | 更新预设块顺序/内容、采样参数或设为默认 |
| | `DELETE /api/presets/:id` | 删除预设（禁止删除最后一个预设） |
| | `POST /api/presets/:id/duplicate` | 复制预设副本 |
| **Provider** | `GET /api/providers` | **强制脱敏**：返回 `has_api_key: boolean` 与 `api_key_masked`（如 `sk-***1234`），**永不返回明文 `api_key`** |
| | `POST /api/providers` | 新增模型配置 |
| | `PATCH /api/providers/:id` | 更新模型配置（若未传 `api_key` 或传空字符串则保留原密钥） |
| | `DELETE /api/providers/:id` | 删除配置 |
| | `POST /api/providers/:id/test` | 发起真实轻量测试请求，返回延迟与连通状态 |
| | `GET /api/providers/:id/models` | 代理拉取并缓存模型列表 |
| **人设** | `GET /api/personas` / `POST` / `PATCH /:id` / `DELETE /:id` | 用户人设 CRUD 与默认标记管理 |
| **会话** | `GET /api/chats` | 支持 `?characterId=` 过滤，按 `updated_at DESC` 排序 |
| | `POST /api/chats` | 创建新会话（可选 `greetingIndex` 指定使用 `first_mes` 或某条 `alternate_greetings`，自动写入第 1 条 assistant 消息） |
| | `GET /api/chats/:chatId` | 获取会话元数据、关联配置及线性消息列表 |
| | `PATCH /api/chats/:chatId` | 更新会话标题、人设、预设、Provider、模型覆盖、Author's Note、启用世界书列表 |
| | `DELETE /api/chats/:chatId` | 删除会话及消息 |
| | `PATCH /api/chats/:chatId/messages/:messageId` | 编辑单条消息内容 |
| | `DELETE /api/chats/:chatId/messages/:messageId` | `?cascade=true`（默认）：删除该消息及其后续楼层；`false`：仅删除单条 |
| | `POST /api/chats/:chatId/preview-prompt` | Dry-Run Prompt Inspector（可选传 `{ draftUserMessage }`） |
| | `POST /api/chats/:chatId/messages/stream` | SSE 流式对话入口（`send` / `regenerate` / `continue`） |

---

## 7. 前端 UI/UX 设计规格（UI/UX Specification）

### 7.1 设计哲学与双主题 Design Tokens（`apps/web/src/styles/index.css`）
- **核心美学定位**：**Calm Editorial Tavern（书房 / 叙事阅读器）**。彻底摒弃原版 SillyTavern 堆砌密密麻麻按钮与过时拟物图标的风格，让界面退居叙事内容之后，长文本阅读舒适、高阶配置层级清晰、桌面与手机端操作逻辑一致。
- **主题切换机制**：默认采用 **Warm Obsidian（暗色）**，支持一键切换为 **Warm Parchment（亮色）**；通过根元素 `document.documentElement.dataset.theme = 'dark' | 'light'` 切换并持久化至 `localStorage`（key: `tavern.theme`）。
- **Tailwind v4 + CSS 变量规范**：`apps/web/src/styles/index.css` 顶行引入 `@import "tailwindcss";`，所有颜色必须使用以下语义化 CSS Token，不得在业务组件中硬编码散落色值：

| Token 分类 | CSS 变量名 | Warm Obsidian（暗色默认） | Warm Parchment（亮色） | 用途说明 |
| :--- | :--- | :--- | :--- | :--- |
| **Surface** | `--bg-canvas` | `#0F0F12` | `#FAF8F4` | 聊天阅读主画布底色 |
| | `--bg-sidebar` | `#16161B` | `#F3F0EA` | 左侧导航与会话列表底色 |
| | `--bg-surface` | `#1C1C22` | `#FFFFFF` | 卡片、抽屉、弹窗面板底色 |
| | `--bg-elevated` | `#23232B` | `#F6F3ED` | 用户消息气泡、输入框胶囊、悬浮浮层 |
| | `--bg-hover` | `#2A2A34` | `#EFECE4` | 列表项与按钮悬浮态底色 |
| **Text** | `--text-primary` | `#EFEFF4` | `#1D1C1A` | 正文、对话引号、主标题 |
| | `--text-secondary` | `#A1A1AF` | `#5C5852` | 次要说明、角色动作斜体描写 |
| | `--text-muted` | `#6E6E7C` | `#8C867E` | 时间戳、占位符、Token 单位 |
| **Border** | `--border-subtle` | `rgba(255,255,255,0.07)` | `rgba(29,28,26,0.08)` | 分割线、消息卡片细边框 |
| | `--border-default` | `rgba(255,255,255,0.12)` | `rgba(29,28,26,0.14)` | 输入框与次级按钮边框 |
| | `--border-focus` | `#E5A955` | `#B87318` | 焦点环（Focus Ring） |
| **Accent** | `--accent` | `#E5A955` | `#B87318` | 主操作按钮、激活状态、琥珀金点缀 |
| | `--accent-hover` | `#EEBA6E` | `#9E6112` | 主操作按钮悬浮态 |
| | `--accent-soft` | `rgba(229,169,85,0.14)` | `rgba(184,115,24,0.12)` | 选中项底色、Tag 背景 |
| | `--accent-foreground` | `#14110C` | `#FFFFFF` | 强调色按钮内部文字 |
| **Semantic** | `--success` | `#3FB984` | `#248A5E` | 连通测试成功、已保存 |
| | `--warning` | `#E5A955` | `#C77A14` | 未配置模型提示、预算截断告警 |
| | `--danger` | `#E56464` | `#C93B3B` | 删除操作、停止生成按钮 |
| | `--info` | `#5E9CE6` | `#2E6FBE` | 世界书/信息类提示徽章 |

- **排版、圆角与叙事阅读样式**：
  - 圆角体系：主输入胶囊 `rounded-2xl`（`16px`）、卡片与弹窗 `rounded-xl`（`12px`）、按钮与表单控件 `rounded-lg`（`8px`）。
  - 字体层级：正文字号 `15px`、行高 `1.75`；侧栏列表与表单标签 `13px–14px`；Token 统计、模型延迟、排序编号使用 `font-mono tabular-nums`。
  - **RP 叙事 Markdown 排版规则**：在 `.rp-prose` 容器中，`em`（`*斜体动作与心理描写*`）渲染为 `--text-secondary` 暖色调斜体并与正文段落保留清晰间距（`my-3`）；引用块使用左竖条 `--border-default`；代码块带圆角底色与右上角一键复制按钮。

---

### 7.2 UI 组件库规范（Tailwind v4 + `radix-ui` 本地封装）
在 `apps/web/src/components/ui/` 中，基于 `radix-ui` 无头原语、`class-variance-authority`（`cva`）与 `cn()` 工具函数封装统一的原子组件库，确保键盘焦点导航、Esc 关闭、Portal 浮层防遮挡与 ARIA 语义开箱即用：

| 组件名 | 底层实现 | 核心变体 / 规范要点 |
| :--- | :--- | :--- |
| `Button` | `button` + `cva` | `variant`: `primary \| secondary \| ghost \| danger`；`size`: `sm \| md \| icon`；统一包含 `disabled` 与 `loading` 旋转态 |
| `Input` | `input` | 统一高度（桌面 `h-9`，触控区含容器不小于 `40px`）、`--border-default` 与焦点高光 |
| `Textarea` | `textarea` | 支持 `autoResize`（根据内容自动增高至 `maxRows` 后内部滚动） |
| `Select` | `radix-ui` `Select` | 带搜索/滚动端口，适配暗/亮双主题浮层 |
| `Switch` | `radix-ui` `Switch` | 用于世界书启用、常驻、预设块开关、默认标记等布尔配置 |
| `Slider` | `radix-ui` `Slider` | **必须支持与右侧精确数字 `Input` 双向联动**（用于 Temperature、Top-P、Depth 等参数） |
| `Dialog` | `radix-ui` `Dialog` | 居中模态框，带背景模糊遮罩、`Esc` 关闭、标题与底部操作区插槽 |
| `Drawer` | `radix-ui` `Dialog` | 左侧/右侧/底部滑出面板（移动端左侧导航、右侧上下文抽屉、角色详情编辑抽屉） |
| `DropdownMenu` | `radix-ui` `DropdownMenu` | 紧凑操作菜单（消息更多操作、角色卡导出菜单等） |
| `Tabs` | `radix-ui` `Tabs` | 用于 Prompt Inspector、世界书「条目/测试器」、角色详情 4 分页 |
| `Collapsible` | `radix-ui` `Collapsible` | 用于流式/历史消息中的 `Reasoning` 思考过程折叠卡片 |
| `Tooltip` | `radix-ui` `Tooltip` | 图标按钮说明提示（移动端自动抑制避免误触卡死） |
| `Badge` | `span` + `cva` | `default \| accent \| success \| warning \| danger \| info`，用于 `V2`/`V3` 标签、Token 计数与来源标识 |
| `TagInput` | 受控复合组件 | 支持输入关键词后按 `Enter` 或 `,` 生成 Tag Chip，支持点击 `×` 或空输入退格删除（用于世界书关键词、角色标签、Stop Sequences） |
| `ConfirmDialog` | 基于 `Dialog` | **所有不可逆危险操作（删除角色、删除世界书、截断消息）必须经过此组件确认** |
| `EmptyState` & `Skeleton` | 纯布局组件 | 空数据引导（含图标、说明与主操作按钮）与骨架屏加载态 |

- 全局操作反馈（导入成功、复制成功、连接测试结果、请求错误）统一调用 `sonner` 的 `toast.success / toast.error / toast.info`，在 `App.tsx` 挂载 `<Toaster position="bottom-right" richColors />`。

---

### 7.3 响应式三栏空间布局与线框图（Layout & Wireframes）
应用根容器固定为 `h-dvh w-screen overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]`，**禁止整页 body 滚动**，确保顶栏与聊天输入区始终锚定，仅中间消息流与列表内容区域独立滚动。

#### 断点规则
- **Desktop（`>= 1280px`）**：左侧栏 `260px`（可点击折叠为 `64px` 图标窄轨） + 中央主工作区 `flex-1 min-w-0` + 右侧上下文抽屉 `320px`（仅聊天视图显示，可展开/收起）。
- **Tablet（`768px – 1279px`）**：左侧栏 `240px` + 中央主工作区 `flex-1 min-w-0`；右侧上下文抽屉切换为从右侧滑出的 Overlay `Drawer`。
- **Mobile（`< 768px`）**：单栏全屏，顶部固定 `56px` TopBar；左右抽屉均为 `w-[85vw] max-w-[320px]` 滑出 `Drawer`，点击切换会话或模块后自动关闭。

#### 桌面端聊天视图线框图（Desktop >= 1280px）
```text
┌───────────────────┬─────────────────────────────────────────┬──────────────────────┐
│ Left Sidebar 260px│ TopBar (56px): [Avatar] Name [ModelPill]│ Context Drawer 320px │
│                   │                [Inspector] [Theme] [Ctx]│ (Collapsible)        │
│ [+ 新建对话]      ├─────────────────────────────────────────┼──────────────────────┤
│                   │  (无 Provider 时显示暖琥珀引导横幅)     │ 人设 (Persona) [▼]   │
│ ── 导航模块 ──    │                                         │ 预设 (Preset)  [▼]   │
│  ● 对话 (Chats)   │  ┌─ 居中阅读区 max-w-[780px] ─────────┐ │ 模型 Provider  [▼]   │
│  ○ 角色库         │  │ [Avatar] 角色名 · 14:30            │ │ Model Override [▼]   │
│  ○ 世界书         │  │ ▸ 思考过程 (Reasoning Collapsible) │ ├──────────────────────┤
│  ○ 提示词预设     │  │ 叙事正文 Markdown (rp-prose)       │ │ 启用世界书 (Checklist│
│  ○ 用户人设       │  │ [复制] [编辑] [重生成] [截断]      │ │  [✓] 角色内嵌世界书│
│  ○ 模型接入       │  └────────────────────────────────────┘ │  [ ] 通用奇幻设定集 │
│                   │                                         ├──────────────────────┤
│ ── 近期会话 ──    │                  ┌────────────────────┐ │ 作者注释 Author Note │
│  > 艾莉娅的旅途   │                  │ 用户消息气泡 (右对齐│ │ [多行文本框]         │
│    赛博侦探档案   │                  └────────────────────┘ │ 深度: [2] 角色: [sys]│
│                   ├─────────────────────────────────────────┼──────────────────────┤
│                   │ ┌─ Sticky Composer (max-w-[780px]) ───┐ │ 上下文 Token 预算    │
│                   │ │ 输入消息... (Shift+Enter 换行)      │ │ [████████░░] 18k/32k │
│                   │ │ ~120 tok  [续写]       [发送 / 停止] │ │ [检查完整 Prompt]    │
└───────────────────┴─────────────────────────────────────────┴──────────────────────┘
```

#### 移动端聊天视图线框图（Mobile < 768px）
```text
┌──────────────────────────────────┐
│ [☰]  [Avatar] 角色名    [🔍] [⚙] │  <- 56px 固定顶栏 (左菜单/Prompt预览/右上下文)
├──────────────────────────────────┤
│                                  │
│  [Avatar] 角色名                 │
│  ▸ 思考过程                      │
│  Markdown 叙事正文...            │
│  [复制] [编辑] [重生成] [截断]   │  <- 常驻紧凑操作栏（热区 >= 40px）
│                                  │
│              ┌─────────────────┐ │
│              │ 用户发送的消息  │ │
│              └─────────────────┘ │
├──────────────────────────────────┤
│ ┌──────────────────────────────┐ │
│ │ 输入对话内容...              │ │
│ │ [续写]          [发送/停止]  │ │  <- 适配 env(safe-area-inset-bottom)
└─┴──────────────────────────────┴─┘
```

---

### 7.4 六大核心视图与弹窗逐页 UI 规格

#### 1) 聊天工作区（`components/chat/`）
- **TopBar**：左侧展示当前角色 32px 圆角头像、角色名与可点击的「当前模型 Pill」（点击直接展开右侧上下文抽屉定位到模型切换）；右侧放置「Prompt 检查器 (`PromptInspectorModal`)」、「主题切换」、「右侧上下文抽屉开关」。
- **无 Provider 引导横幅**：检测到 `providers` 为空或未配置可用模型时，在聊天流顶部展示暖琥珀色提示条与「前往配置模型」快捷按钮。
- **消息渲染差异化**：
  - **Assistant 消息**：无背景大框的沉浸式叙事排版（左对齐），36px 圆形头像 + 名称/时间元信息；若含 `reasoning` 则在其上方渲染可折叠 `Collapsible` 思考过程卡片（`Brain` 图标 + 左竖条弱化底色）；正文通过 `react-markdown` + `remark-gfm` + `rehype-sanitize` 渲染；当 `messages.length === 1` 且角色存在 `alternate_greetings` 时，消息底部显示 `< 1 / N >` 开场白切换器。
  - **User 消息**：右对齐柔和圆角气泡（`bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-2xl rounded-tr-sm max-w-[85%]`）。
  - **消息操作栏**：每条消息底部提供清晰图标操作组（复制、原地切换为编辑态保存、重生成、从此处截断删除）；桌面端静态弱化透明度、hover 加深，移动端常驻清晰可见。
  - **滚动锚定**：流式输出期间若用户处于底部则自动跟随滚动；若用户主动上滑阅读历史，立即停止强制拉回并在右下角浮现「回到底部」按钮。
- **Sticky Composer**：最大宽度 `max-w-[780px]` 居中圆角胶囊，支持多行自适应（最高 6 行后内部滚动）；底部工具行左侧显示实时输入估算 Token 与「续写（Continue）」按钮，右侧显示发送快捷方式提示与「发送」按钮（流式生成期间替换为 `--danger` 红色「停止生成」按钮）。
- **Prompt Inspector Modal（`max-w-4xl`）**：
  - 顶部渲染**彩色分段 Token 占用条**（System / Persona / Lorebook / History / Reserved Output），并标注 `droppedMessagesCount`（被上下文窗口裁剪的历史消息条数）。
  - 下方双 Tab：
    1. **「最终组装消息」**：逐条展示将发往模型的消息列表，每条附带来源 Badge（如 `main`、`lore_after_char`、`author_note`、`history`）、Role 标签与单条 Token 计数，超长内容默认折叠前 4 行可点击展开；
    2. **「世界书触发诊断」**：展示本轮命中的条目、命中的关键词、第几轮递归触发、被预算淘汰的条目及正则告警。

#### 2) 角色库（`components/characters/`）
- **顶部工具栏**：搜索框（按名称/简介过滤）、标签筛选 Chips、以及显眼的**拖拽导入区（ImportDropzone）**（支持拖拽或点击选择 `.png` / `.json` / `.charx` 文件，拖拽悬浮时高亮 `--accent` 虚线边框）。
- **角色卡片网格**：响应式网格（Mobile `grid-cols-2` / Tablet `grid-cols-3` / Desktop `grid-cols-4 xl:grid-cols-5`）。每张卡片采用 `aspect-[3/4]` 竖版封面图（无头像时显示角色首字母暖色渐变占位），底部叠加柔和渐变遮罩展示名称、`V2`/`V3` 规格徽章、最多 3 个标签与「开始对话」「编辑」双按钮。
- **角色详情编辑抽屉（`CharacterDetailDrawer`，桌面 `w-[480px]`）**：内部分 4 个 Tab：
  1. **基本设定**：头像预览与替换上传、名称、标签 `TagInput`、Description、Personality、Scenario；
  2. **提示词与开场白**：`first_mes`、动态增删改 `alternate_greetings` 列表、`system_prompt`、`post_history_instructions`、`mes_example`；
  3. **关联世界书**：查看内嵌世界书（快捷跳转编辑）与多选附加世界书；
  4. **导出与危险操作**：一键导出 CCv2 JSON / CCv2 PNG、删除角色（走 `ConfirmDialog`）。

#### 3) 世界书管理（`components/lorebooks/`）
- **桌面左右分栏**（移动端先显示世界书列表，选中后进入详情并带返回按钮）：
  - 左栏（`260px`）：世界书列表（标识「全局」或「角色内嵌」徽章）+「新建世界书」「导入 JSON」按钮。
  - 右工作区顶部：世界书名称、全局开关 `Switch`、扫描深度 `scan_depth`、Token 预算 `token_budget`、递归扫描 `recursive_scanning`、导出 JSON 与删除按钮。
  - 右工作区双 Tab：
    1. **「条目管理」**：左/上紧凑条目列表（显示启用开关、常驻徽章、位置徽章、Order/Priority），右/下分组编辑器（**触发规则卡片**：主/次关键词 `TagInput`、`selective_logic` Select、正则/大小写/常驻 Switch；**注入控制卡片**：`position` Select、仅 `at_depth` 时显现的 `depth` Input、`role` Select、`insertion_order` 与 `priority`、递归排除/阻止开关；**内容卡片**：正文文本框 + 实时估算 Token）；
    2. **「触发测试器（TriggerTester）」**：输入多句模拟测试消息，点击运行后实时高亮命中条目（标注普通命中 / 常驻 / 递归轮次）与预算淘汰明细。

#### 4) 提示词预设管理（`components/presets/`）
- 顶部预设选择器 +「新建」「复制」「设为默认」「删除」操作栏。
- **桌面 60 / 40 双栏**（移动端改为「Prompt 块编排 / 采样参数」双 Tab）：
  - **左栏 `BlockListEditor`**：基于 `@dnd-kit/sortable` 实现拖拽排序，同时每行配备**无障碍上移 / 下移图标按钮**（兼顾触屏与键盘）；每行显示拖拽手柄、块类型徽章（系统槽位 / 自定义）、名称、Role 标签、启用 `Switch`；点击行展开编辑正文模板、Role、`injection_position`（`relative` / `at_depth`）与深度；底部提供「添加自定义块」。
  - **右栏 `SamplerForm`（粘性布局）**：`context_window`、`max_tokens`、`temperature`、`top_p`、`top_k`、`min_p`、`presence_penalty`、`frequency_penalty`（每项采用联动 `Slider` + 数字 `Input`）以及 `stop_sequences` `TagInput`。

#### 5) 模型接入设置（`components/providers/`）
- **顶部快捷模板区**：7 个一键预填卡片（OpenAI、DeepSeek、OpenRouter、SiliconFlow、Anthropic Claude、Google Gemini、Ollama 本地），点击立即预填对应 `type` 与标准 `base_url`。
- **已配置列表 + 编辑表单**：显示 Provider 名称、协议类型徽章、`is_default` 徽章与脱敏密钥状态（如 `sk-***1234` / `未设置`）；编辑区支持「测试连接」（直接展示真实往返延迟 `ms` 与成功/失败信息）和「拉取模型列表」（拉取后填充可选择列表，并始终允许手动输入自定义模型 ID）。

#### 6) 人设管理（`components/personas/`）
- 简洁卡片网格展示已有人设头像、名称、描述预览与「默认」徽章；支持弹窗创建/编辑/删除与切换默认人设。

---

### 7.5 交互体验、快捷键与无障碍硬性规范
1. **触控与可见性**：所有按钮、菜单项、开关热区 **`>= 40px × 40px`**；禁止将编辑、重生成、删除等核心功能隐藏为仅桌面端 `:hover` 才可操作。
2. **安全区与防溢出**：移动端底部输入区适配 `pb-[max(0.75rem,env(safe-area-inset-bottom))]`；严格排查长代码块与长 URL，确保 `390×844` 窄屏下**零横向滚动条**。
3. **键盘快捷键**：`Esc` 关闭当前弹窗/抽屉或退出消息编辑态；`Cmd/Ctrl + Shift + I` 快捷开关 Prompt Inspector；聊天输入区支持切换「Enter 发送 / Shift+Enter 换行」或「Cmd/Ctrl+Enter 发送」。
4. **状态一致性**：加载数据使用骨架屏 `Skeleton`，无数据时展示带主引导按钮的 `EmptyState`，所有异步破坏性操作必须弹窗 `ConfirmDialog` 确认。
5. **微交互与克制动效**：抽屉、弹窗与折叠面板过渡控制在 `150ms–200ms ease-out`，并遵循 `@media (prefers-reduced-motion: reduce)`。

---

## 8. 面向 Codex 的分阶段执行里程碑（Milestones 0–7）

> Codex 必须按以下顺序逐阶段实现，**严禁跳步**。每个里程碑完成后必须执行对应验证命令，确保全部通过后再进入下一阶段。

### Milestone 0：Monorepo 工程骨架与工具链初始化
- **目标**：搭建 `npm workspaces` 结构、TS strict 配置、基础共享包与空白前后端启动链路。
- **涉及文件**：
  - `package.json`, `tsconfig.base.json`, `.gitignore`
  - `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`
  - `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/vitest.config.ts`, `apps/server/src/index.ts`, `apps/server/src/app.ts`, `apps/server/src/routes/health.ts`
  - `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles/index.css`
- **实现要点**：
  - 严格按照 **2.2 节精确依赖清单**在根配置与三个工作区安装依赖（禁止引入 2.3 节禁止项）。
  - 根 `package.json` 配置 `dev` / `build` / `start` / `typecheck` / `test`。
  - `apps/web/vite.config.ts` 配置 `/api` 代理转发至 `http://localhost:3001`。
  - `apps/server` 提供 `/api/health` 并支持读取 `PORT`（默认 `3001`）与 `HOST`（默认 `0.0.0.0`）。
- **验收标准**：`npm install` 成功；`npm run typecheck` 通过；`npm run build` 成功生成三端产物；`/api/health` 返回 200 JSON。
- **必跑验证命令**：
  ```bash
  npm install
  npm run typecheck
  npm run build
  ```

### Milestone 1：SQLite 数据层、迁移系统、Repository 与种子数据
- **目标**：完成 `@tavern/shared` 全部 Zod Schema，以及后端 `node:sqlite` 连接、10 张表迁移、6 个领域 Repository 与默认种子数据。
- **涉及文件**：
  - `packages/shared/src/schemas/*.ts`, `packages/shared/src/utils/token-counter.ts`
  - `apps/server/src/env.ts`, `apps/server/src/db/connection.ts`, `apps/server/src/db/migrations.ts`, `apps/server/src/db/seed.ts`
  - `apps/server/src/db/repositories/*.repo.ts`
  - `apps/server/src/__tests__/db.test.ts`
- **实现要点**：
  - 封装安全 JSON 解析/序列化辅助函数及 `undefined -> null` 参数绑定清洗。
  - 在内存库 `:memory:` 上编写测试，验证建表外键级联删除、幂等迁移、种子数据幂等注入以及 Repository 基本读写。
- **验收标准**：迁移可重复执行不报错；种子数据生成 1 个默认预设、1 个默认人设、1 张引导角色卡；DB 单元测试全绿。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run test
  ```

### Milestone 2：角色卡解析/导出引擎与角色/资源 API
- **目标**：实现 PNG（`ccv3` / `chara`）、JSON（V1/V2/V3）、`.charx` 导入与 CCv2 JSON/PNG 导出，打通 `/api/characters` 与 `/api/assets`。
- **涉及文件**：
  - `apps/server/src/core/card-parser/{png-chunks,charx,normalize,index}.ts`
  - `apps/server/src/routes/characters.ts`, `apps/server/src/routes/assets.ts`
  - `apps/server/src/__tests__/card-parser.test.ts`
- **实现要点**：
  - 在测试中动态构造合法最小 PNG Buffer（含 `IHDR`、`tEXt`/`iTXt`、`IDAT`、`IEND` 及正确 CRC32）与内存 `.charx` ZIP Buffer，测试：
    1. 同时存在 `ccv3` 与 `chara` 时优先读取 `ccv3`；
    2. V1/V2/V3 JSON 归一化；
    3. `.charx` 解压提取 `assets/` 与内嵌 `character_book`；
    4. Zip Slip 路径穿越攻击被拒绝；
    5. 导出 PNG 后能被解析器无损回读。
- **验收标准**：角色卡导入、资源访问、编辑、导出全流程通过单元测试与路由测试。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run test
  ```

### Milestone 3：世界书引擎与 API
- **目标**：实现 ST 对象格式 / CCv2-V3 数组格式导入归一化、关键词/正则/二级逻辑/递归扫描/预算截断引擎及 `/api/lorebooks` 路由。
- **涉及文件**：
  - `apps/server/src/core/lorebook/{normalize,matcher,index}.ts`
  - `apps/server/src/routes/lorebooks.ts`
  - `apps/server/src/__tests__/lorebook.test.ts`
- **实现要点**：
  - 测试覆盖：`disable` 取反、数字位置/逻辑映射、`and_any` / `and_all` / `not_any` / `not_all`、`/regex/i` 触发、非法正则安全容错、递归扫描及 `exclude_recursion`/`prevent_recursion`、超出 `token_budget` 时按 `priority` 降序淘汰、桶内按 `insertion_order` 升序排列。
- **验收标准**：全部世界书引擎核心边界用例及 `/api/lorebooks/:id/test` 接口通过测试。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run test
  ```

### Milestone 4：提示词编排引擎与预设/人设 API
- **目标**：实现宏替换、PromptBlock 排序展开、`at_depth` 深度合并、上下文窗口裁剪、Dry-Run 预览以及 `/api/presets`、`/api/personas` 路由。
- **涉及文件**：
  - `apps/server/src/core/prompt/{macros,assembler,index}.ts`
  - `apps/server/src/routes/presets.ts`, `apps/server/src/routes/personas.ts`
  - `apps/server/src/__tests__/prompt-assembler.test.ts`
- **实现要点**：
  - 测试覆盖：宏替换（含 `{{random::a::b}}`）、`at_depth` 精确插槽（含世界书与 Author's Note）、超长历史触发裁剪时必须保留最新一条 `user` 消息、空块过滤、Token 统计与 `droppedMessagesCount` 准确性。
- **验收标准**：提示词拼装、预设复制、人设切换、Prompt 预览接口全部验证通过。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run test
  ```

### Milestone 5：多模型 Provider 适配层与流式聊天 API
- **目标**：实现三大 Provider 适配器（OpenAI 兼容、Anthropic、Gemini）、Provider 脱敏 CRUD/连通测试/模型拉取，以及 `/api/chats` 与 SSE 流式对话（`send` / `regenerate` / `continue` / `abort`）。
- **涉及文件**：
  - `apps/server/src/core/providers/{adapter,sse-parser,openai,anthropic,gemini,index}.ts`
  - `apps/server/src/routes/providers.ts`, `apps/server/src/routes/chats.ts`
  - `apps/server/src/__tests__/providers-and-chat.test.ts`
- **实现要点**：
  - 使用 Mock `fetch`（或本地 mock HTTP server）全面测试三大适配器对 SSE 增量流（含 `reasoning` 思考链、`usage`、`[DONE]`）的解析、Anthropic 连续同角色消息合并、`POST /api/providers` 响应密钥脱敏、`send`/`regenerate`/`continue` 落库状态、以及 `AbortSignal` 中断后保留已生成文本。
- **验收标准**：服务端全部核心引擎与 API 路由测试全部通过，覆盖无真实外部 API Key 环境下的完整流式链路。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run test
  ```

### Milestone 6：前端 React + Tailwind v4 全功能实现与静态托管
- **目标**：严格按第 7 节（7.1–7.5）设计系统与逐页规格，构建完整、美观、桌面/移动端一致的前端应用，并在 `apps/server` 生产模式中托管 `apps/web/dist`。
- **涉及文件**：
  - `apps/web/src/styles/index.css`, `apps/web/src/lib/cn.ts`, `apps/web/src/api/*.ts`, `apps/web/src/stores/*.ts`
  - `apps/web/src/components/{ui,layout,chat,characters,lorebooks,presets,providers,personas}/*.tsx`
  - `apps/server/src/app.ts`（增加生产态静态文件托管与 SPA fallback）
- **实现要点**：
  - 在 `styles/index.css` 中实现 7.1 节 Warm Obsidian / Warm Parchment 双主题 CSS Tokens 与 `.rp-prose` 叙事排版规则。
  - 在 `components/ui/` 中完成 7.2 节基于 `radix-ui` + `cva` 的 16 个原子组件，接入 `sonner` Toast 与 `ConfirmDialog`。
  - 实现聊天页（含流式打字、思考过程 `Collapsible` 折叠、中止生成、编辑/重生成/续写/截断删除、多开场白切换、`PromptInspectorModal`、`rehype-sanitize` 安全 Markdown 渲染、右侧上下文抽屉）。
  - 实现角色库（拖拽上传 `.png`/`.json`/`.charx`、`CharacterDetailDrawer` 编辑与导出 JSON/PNG）、世界书（分栏编辑 + 触发测试器）、预设（`@dnd-kit/sortable` 块拖拽排序 + 联动 Slider 采样参数）、人设、模型接入（7 套快捷模板 + 测试延迟 + 拉取模型）。
  - 检查移动端（如 `390×844` 视口）零横向溢出、抽屉正常开关、安全区适配与按钮热区 `>= 40px`。
- **验收标准**：`npm run typecheck` 与 `npm run build` 零错误零告警通过；执行 `npm run start` 后可直接通过 `http://localhost:3001` 访问完整前端页面且 `/api/*` 正常工作。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run build
  npm run test
  ```

### Milestone 7：端到端冒烟验证、局域网/移动端配置与文档完善
- **目标**：完成全栈启动与核心用户链路冒烟验证，编写清晰的 `README.md`。
- **涉及文件**：
  - `README.md`
  - （如需微调）`apps/server/src/env.ts`、`apps/web/vite.config.ts`
- **实现要点**：
  - 启动 `npm run start`，通过脚本或 curl/HTTP 请求完成端到端冒烟：健康检查 -> 导入角色卡 -> 导入世界书 -> 新建会话 -> 调用 `/api/chats/:id/preview-prompt` -> 验证角色资产静态访问与导出 PNG。
  - 在 `README.md` 中完整说明：环境要求（Node >= 24）、安装与开发启动命令、生产部署命令、环境变量（`PORT`, `HOST`, `DATA_DIR`）、手机局域网访问方式（`http://<PC_LAN_IP>:3001`）以及备份指南（备份 `data/` 目录即可完整迁移数据）。
- **验收标准**：全仓库 `typecheck`、`build`、`test` 一次性全绿；工作区整洁无临时测试垃圾文件。
- **必跑验证命令**：
  ```bash
  npm run typecheck
  npm run build
  npm run test
  ```

---

## 9. 关键工程注意事项与避坑清单（Engineering Guardrails & Pitfalls）

1. **严禁引入 `better-sqlite3` 或其他原生编译依赖**：必须使用 Node 24 内置 `import { DatabaseSync } from 'node:sqlite'`，保证跨平台开箱即用。
2. **`node:sqlite` 参数绑定禁止 `undefined`**：封装统一的 SQL 参数清洗函数，将所有 `undefined` 显式映射为 `null`，避免运行时报错。
3. **API Key 绝对服务端隔离与脱敏**：任何 `GET /api/providers`、`GET /api/chats/:id` 等接口**严禁返回明文 `api_key`**；编辑 Provider 时若未提供新密钥，保留原数据库值。
4. **Anthropic / Gemini 角色序列合规性**：非 OpenAI 协议对连续同角色消息或首条消息为 `assistant` 非常敏感，适配器内必须做消息合并与系统指令剥离，不能假设上游总是直接接受原始消息序列。
5. **POST SSE 流式消费方式**：前端必须使用 `fetch` + `response.body.getReader()` + 文本行缓冲解析 SSE（处理跨 chunk 拆包的 `data:` 行），结合 `AbortController` 实现安全中止；**禁止使用 `EventSource`**。
6. **PNG Chunk 导出 CRC32 准确性**：写入 `chara` `tEXt` Chunk 时，CRC32 计算范围必须包含 **4 字节 Chunk Type (`tEXt`) + Chunk Data**（不含 4 字节 Length），否则部分外部酒馆或浏览器会拒读该 PNG。
7. **`.charx` 安全防护（Zip Slip & Zip Bomb）**：解压 ZIP 前校验路径规范化（不可越出目标目录），累加校验解压体积上限，并过滤资源扩展名白名单。
8. **严控 MVP 边界，为 Phase 2 留门而不提前复杂化**：`messages` 表写入 `swipes_json = JSON.stringify([content])`、`active_swipe_index = 0`、`parent_id`，但不提前实现多分支树渲染 UI 或沙箱脚本执行，确保 MVP 代码高内聚、零冗余。

---

## 10. Phase 2 演进路线图（Post-MVP Roadmap）

在 Phase 1 稳定运行后，可基于上述预留结构平滑演进以下能力：
1. **分支对话树与 Swipe 切换**：利用 `messages.parent_id` 与 `swipes_json` / `active_swipe_index`，在消息底部增加 `< 1/3 >` Swipe 切换及任意楼层分叉浏览。
2. **正则替换与前端卡安全沙箱**：新增 `regex_scripts` 表与基于 `iframe sandbox` + `postMessage` 受控协议的声明式状态栏/HUD 组件，解决原版 ST DOM 插件冲突与回档状态不一致痛点。
3. **混合长期记忆**：增加 `memories` 表，结合自动周期摘要 + 轻量本地/API Embedding 语义检索 + 人物关系档案，与现有世界书机制融合。

---

## 11. 交接给 Codex 的推荐执行指令（Codex Execution Prompt）

你可以直接将以下指令发给 Codex 开始执行：

```text
请先完整阅读当前目录的 PLAN.md，严格按照其中的技术栈、目录结构、数据库 Schema、核心引擎规格、API 契约和 UI/UX 规范，从 Milestone 0 到 Milestone 7 逐步实现整个 AI 酒馆项目。

执行要求：
1. 严格按 M0 -> M1 -> M2 -> M3 -> M4 -> M5 -> M6 -> M7 顺序推进，不要跳过阶段。
2. 当前环境使用 Node.js 24 内置 node:sqlite 与 npm workspaces（不要使用 pnpm 或 better-sqlite3）。
3. 每完成一个 Milestone，必须运行该阶段要求的所有验证命令（npm run typecheck / npm run test / npm run build），全部通过后再继续下一个 Milestone。
4. 完成后向我汇报各 Milestone 的实现摘要、测试结果和启动验证方式。
```
