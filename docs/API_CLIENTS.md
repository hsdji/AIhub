# 照片 OCR 和多端账号接口

日期：2026 年 11 月 17 日。所有业务地址以 `/api` 为前缀。Web 使用同源 HttpOnly Cookie，Android 和 iOS 可使用 Bearer 会话；二者均按相同账号工作区执行。

## 注册和会话

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/auth/status` | 返回 needsSetup、registrationEnabled、nativeTokenAuth。 |
| POST | `/auth/register` | username、password；注册成功返回 201 和普通成员 user，同时设置 Web Cookie。默认关闭注册，管理员从设置开启。 |
| POST | `/auth/login` | Web 登录，设置 Cookie；保留旧接口兼容。 |
| POST | `/auth/token` | 原生登录，返回 accessToken、tokenType、expiresIn、user，不设置浏览器 Cookie。 |
| POST | `/auth/refresh` | 需当前有效会话；Bearer 返回新 Token 并撤销旧 Token，Cookie 模式换发 Cookie。 |
| POST | `/auth/logout` | 撤销当前会话。 |
| GET | `/auth/me` | 当前账号。无效、过期会话返回 401。 |
| POST | `/auth/password` | oldPassword、newPassword；更新后撤销其他会话。原生端随后应重新登录。 |

注册密码至少 8 位，最长 64 字符且不超过 72 个 UTF-8 字节。注册不接受管理员权限字段，重名返回 409。注册、登录和 Token 登录均有限流。设置注册开关需管理员权限。

## 图片识别

`POST /ocr`，multipart/form-data，文件字段 `file`。支持 JPEG、PNG、WebP、GIF、BMP、TIFF，最大 12MB；文件签名会校验。HEIC 需在客户端转换。

有效图片保存成功返回 201；识别结果使用业务状态区分：

```json
{
  "status": "ready",
  "text": "识别文字",
  "warning": "",
  "image": {"id":"...", "name":"photo.jpg", "url":"/api/chat/images/...", "text":"识别文字"}
}
```

`status` 为 `empty` 或 `failed` 时，照片仍然保存，warning 给出原因；客户端应显示问题并允许重试或手动录入，不要仅凭 HTTP 201 显示“识别成功”。非法格式返回 400，文件过大返回 413，未登录返回 401。OCR 并发最多两个子进程，排队等待和单次执行都有超时。

`GET /chat/images/:id` 需要同一工作区会话；照片响应不缓存，防止共享浏览器切换账号后复用缓存。

## 知识库图片与文字修正

- `POST /knowledge-bases/:id/documents` 原上传接口扩展图片支持，返回 pending，后台完成 OCR、分块和索引。
- `GET /knowledge-bases/:id/documents` 查看 pending、indexing、ready、failed；失败时 error 给出原因。
- `GET /documents/:id/content` 获取识别文字与文档状态。
- `PATCH /documents/:id/content` 传 content，保存人工校正并重新索引；正在识别／索引时返回 409。图片原件保留，后续重新索引优先使用人工校正结果。
- `POST /documents/:id/reindex` 重试失败任务。
- `POST /knowledge/search` 继续使用 kbIds、query 检索；成员只能召回自己工作区的文档。
- `GET /capabilities` 返回平台、认证方式、图片格式、OCR 语言、文件大小限制等接入信息。

Web 照片识别页支持把校正文字直接保存到知识库，或作为草稿转入聊天。照片内容的理解以文字 OCR 为主，不等同于通用视觉模型对无文字物体／场景的识别。

## 数据边界和升级

原管理员继续使用原 `data/app.db` 和原文件目录，不复制或搬迁已有资料。普通成员的会话、分组、知识库、简历、用量、BOSS 配置、图片和导出文件存放在 `data/workspaces/<账号摘要>/`。平台模型凭据不会复制进成员数据库；管理员提供模型服务，普通成员不能修改全局配置或使用管理员技能。

后台索引任务捕获所属工作区，服务重启时按工作区恢复；停止生成同样检查所属工作区。管理员主工作区和成员空间彼此不混入列表；管理全体成员、配额、邀请和账号找回尚未实现。

完整备份必须包含整个 `data/`（包括 workspaces）与原主密钥。已有“下载数据库备份”只包含管理员主工作区快照，不能替代完整备份。升级代码应保留原 .env、data、APP_SECRET；此次没有部署生产或迁移现有资料。
