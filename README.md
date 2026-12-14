# AI Hub

个人 AI 工作台：**AI 对话（流式 + 落库）**、**知识库 RAG**、**模型服务配置**，一个服务端 + 一个 Web 页面，适合部署在 2 核 2G 的小服务器。

## 功能

- **对话**：SSE 流式输出、Markdown 渲染、会话/消息持久化、引用来源展示、导出 Markdown
- **照片识别**：拍照或选择图片 OCR、校正文稿、转入聊天或知识库
- **知识库**：多知识库、文件上传（txt/md/pdf/docx/csv/json/html/JPG/PNG/WebP/GIF/BMP/TIFF）、手动录入、自动分块与向量化、混合检索（向量 + 关键词）、检索测试
- **设置**：兼容 OpenAI 协议的 Base URL / API Key / 对话模型 / Embedding 模型 / 温度 / 上下文长度 / 系统提示词；API Key 使用 AES-256-GCM 加密入库
- **安全**：管理员初始化、可配置用户注册、成员独立工作区、HttpOnly / Bearer 会话、登录限流和请求校验
- **概览**：会话/消息/知识片段统计、近 7 天活跃度、Token 用量

## 技术栈

| 层 | 选型 |
| --- | --- |
| 服务端 | Node.js 20 · Express · TypeScript |
| 数据库 | SQLite（better-sqlite3，WAL）+ FTS5 |
| 前端 | React 18 · Vite · TypeScript |
| 部署 | Docker / docker-compose · Nginx |

> 2C2G 服务器建议：`NODE_OPTIONS=--max-old-space-size=768`，单实例运行，向量检索在进程内计算，适合几万级片段。

## 本地开发

```bash
# 1) 安装依赖
npm run install:all

# 2) 启动后端（3001）
npm run dev:api

# 3) 另开终端启动前端（5173，已代理 /api）
npm run dev:web
```

打开 http://localhost:5173 ，首次进入会引导创建管理员账号。

## 生产部署（Docker）

```bash
cp .env.example .env
# 生成随机密钥并填入 .env 的 APP_SECRET
openssl rand -hex 32

mkdir -p data
chown -R 10001:10001 data   # 容器内以 uid 10001 运行，目录属主必须一致

docker compose up -d --build
```

访问 `http://服务器IP:3001`。数据保存在宿主机 `./data`（SQLite 数据库、文档原文、密钥文件），升级镜像不会丢失。

### 可选：Nginx 反向代理 + HTTPS

把 `deploy/nginx.conf` 放到 Nginx 配置目录，修改域名后：

```bash
nginx -t && nginx -s reload
certbot --nginx -d aihub.example.com   # 可选证书
```

启用 HTTPS 后把 `.env` 的 `COOKIE_SECURE` 改为 `true` 并重启容器。

### 不用 Docker

```bash
npm run install:all
npm run build
APP_SECRET=$(openssl rand -hex 32) NODE_ENV=production PORT=3001 npm start
```

用 systemd 或 PM2 守护进程即可，`DATA_DIR` 默认是项目根目录的 `data/`。

## 首次使用

1. 创建管理员账号（密码至少 6 位）
2. 进入「设置」填写 Base URL、API Key、对话模型、Embedding 模型（例如 `text-embedding-3-small`），点「测试连接」
3. 进入「知识库」新建知识库并上传资料，等待状态变为「已就绪」
4. 进入「AI 对话」，在输入框上方挂载知识库后提问

> 没有 Embedding 模型也能用：知识库会自动退化为关键词检索（FTS5），仍然可用，只是语义召回较弱。

## 常用配置（环境变量）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `3001` | 服务端口 |
| `DATA_DIR` | `./data` | 数据目录（数据库 + 文档原文） |
| `APP_SECRET` | 自动生成到 `data/.secret` | 加密 API Key 的主密钥，**部署时务必固定** |
| `COOKIE_SECURE` | `false` | HTTPS 环境设为 `true` |
| `MAX_UPLOAD_MB` | `150` | 单文件上传上限 |
| `WEB_DIST` | `web/dist` | 前端构建产物目录 |

## 数据与备份

```bash
# 冷备份（先停容器最稳妥）
docker compose stop aihub
tar czf aihub-backup-$(date +%F).tar.gz data/
docker compose start aihub
```

`data/` 包含：`app.db`（会话、知识库、设置）、`docs/`（上传文档原文）、`.secret`（未配置 APP_SECRET 时自动生成的密钥，丢失后已保存的 API Key 无法解密）。

## 目录结构

```
services/api/     Express + SQLite 服务端（聊天、知识库、设置、鉴权）
web/              React + Vite 前端
deploy/           Nginx 示例配置
data/             运行时数据（git 忽略）
Dockerfile       多阶段构建（前端打包 → 后端编译 → 精简运行镜像）
```

## 对话与体验配置

设置页现在按模型、对话策略、阅读输入、知识检索、模板、安全分区导航。
每个模型服务可独立测试连接；历史 API 和数据结构保持可用。

- 对话策略：历史字符预算、MCP 工具轮数、生成超时、复杂知识库问题规划与自检，以及 MCP 自动调用开关。由管理员修改，下一次生成生效。
- 阅读与输入：浅色/深色、大字号、Enter 或 Ctrl/⌘ + Enter 发送。在当前浏览器即时生效。
- 消息草稿：当前浏览器会话内按会话恢复文字草稿。图片附件仍需重新选择。
- 运行状态：断线后从服务端恢复生成进度；停止会取消模型请求，已生成部分保留。生成中的消息需先停止才能删除或重新生成。

运行 `npm test` 验证隔离数据库、模拟模型和真实本地 MCP 协议调用；`npm run typecheck` 检查前后端，`npm run build` 构建两端。测试不使用现有 `data/` 或真实模型密钥。

完整审查、优先级、兼容性与待办见 [产品与代码审查](docs/PRODUCT_REVIEW.md)。

## 照片 OCR 与用户注册

主菜单「照片识别」支持照片选择、手机拍照入口、识别文字编辑、复制、用于对话及保存到知识库。知识库也可直接上传图片，后台 OCR 后沿用索引和检索流程；文档右侧「编辑识别文字」可校正并重新索引，后续重建不会覆盖人工修正。图片最大 12MB，HEIC 请先转换为 JPG。

注册默认关闭，管理员在「设置 → 用户注册」开启。新成员不会获得管理员权限，其资料、会话和导出文件存放在 `data/workspaces/` 下的独立空间。原管理员数据保留原位置；曾经共享在主工作区的资料不会自动复制到成员空间。完整备份需保存整个 data 目录和原密钥，设置中的数据库快照只覆盖管理员主工作区。

Web 继续使用 Cookie 登录；Android / iOS 可以通过 Bearer 会话接入。`app/` 包含 Swift Package 和 Kotlin 接入适配器，覆盖账号、照片、知识库和流式对话。它们不是完整原生 App 或安装包。

接入说明见 [多端接口](docs/API_CLIENTS.md) 与 [原生适配器](app/README.md)，本次交付范围及验证见 [2026 年 11 月 17 日交付](docs/FEATURE_DELIVERY_2026-11-17.md)。
