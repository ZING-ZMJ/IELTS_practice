# IELTS 口语 + 听力练习（本地运行）

一套**完全运行在自己电脑上**的雅思口语练习 + 听力单词听写工具：口语题库出题、录音、离线转写、AI 评分与修改版、听力听写与错题本、练习记录与导出。

> 本项目是**本地工具**：下载后全部文件都在你自己的电脑上运行，不经过作者的任何服务器；作者拿不到你的任何数据。

## 三件重要的事

1. **全程本地运行**：网页、录音、题库、记录都在你电脑里；AI 请求只发往**你自己配置的 API 地址**（默认 DeepSeek 官方）。
2. **密钥与题库只在你本机**：API 密钥写在本地 `.env` 文件里，不会被上传或分享给作者；练习记录存在本地 `records/` 文件夹。
3. **API 费用由你本人承担**：AI 评分 / 修改版 / 词汇笔记会调用你配置的大模型 API，按**你自己的账户**计费（每次消耗很少；录音、听写、本地转写不消耗 API）。

## 功能

- **口语题库出题**：Part 1 / Part 2 / Part 3，按题库顺序出题，话题选择与话题内轮询；Part 2 为真实题卡格式（题干 + You should say + 全部要点）；Part 3 与对应 Part 2 话题对齐。
- **口语卡片**：录音 / 回放 / 时长 / 转写 / 四维分数 / 6.5–7 修改版 / 词汇笔记 / AI 示范音频；**音频绑定题目**，换题后回看旧题仍可回放。
- **本地语音转写（可选）**：SenseVoice 离线模型，不需要联网、不消耗 API。
- **听力单词听写**：多套词库切换、随机/顺序、批次断点续练、错题本（拼对累计 5 次移出）、错题列表与单练。
- **练习记录**：保存为本地文件（`records/`），历史可回放、编辑、删除，一键导出 Markdown。

## 你需要准备

1. **大模型 API 配置**（`config.template.json` 模板）——你自己的 API Key，例如 DeepSeek。
2. **题库**——仓库已附带**示例题库**（2026 年 9-12 月口语题库、听力词汇、阅读词汇），可直接使用；也可以按 `question.template.json` 换成你自己的题库。

## 快速开始

1. **下载**：`git clone` 本仓库，或点右上角 *Code → Download ZIP* 解压。
2. **配置 API**：见下面「配置 API」。
3. **启动**：macOS 双击 `start.command`（会自动打开浏览器）；Linux/Windows 运行 `start.sh` / `start.bat`；也可以在终端执行 `node server.mjs`。
4. **打开**：浏览器访问 <http://127.0.0.1:8787>。

> 需要 **Node.js 18+**：<https://nodejs.org>（安装后重新打开启动脚本即可）。

## 配置 API

1. 复制 `config.template.json` 为 `config.json`，填好 `apiKey` / `baseUrl` / `model`（`config.json` 与 `.env` 是你的**私密配置**，不要提交到仓库、不要发给别人）。
2. 本工具的服务端从项目根目录的 `.env` 读取配置，请把对应值写入 `.env`：

| `config.json` 字段 | `.env` 变量 | 说明 |
|---|---|---|
| `apiKey` | `DEEPSEEK_API_KEY` | 你的 API 密钥（不要带引号） |
| `baseUrl` | `IELTS_BASE_URL` | 默认 `https://api.deepseek.com`，可换成任何兼容 OpenAI Chat Completions 的地址 |
| `model` | `IELTS_MODEL` | 默认 `deepseek-chat` |
| `port` | `PORT` | 默认 `8787` |

`.env` 示例：

```bash
DEEPSEEK_API_KEY=sk-你的密钥
IELTS_BASE_URL=https://api.deepseek.com
IELTS_MODEL=deepseek-chat
```

> 常见兼容服务：DeepSeek 官方；其他兼容 OpenAI 接口的服务也可以，但需支持 `chat/completions` 与 JSON 输出（`response_format: json_object`），否则评分可能失败。

## 题库（已附带示例）

仓库附带示例题库，开箱即可练习：

- `app/speaking-data.js`：**2026 年 9-12 月雅思口语题库**（Part 1 195 题、Part 2 54 张题卡、Part 3 288 题，分节与话题已整理好）。
- `app/wordbanks-data.js`：**听力词汇**（场景词汇 1895 条、听力 7.5 词汇 320 词）与**阅读 7.5 核心词汇 500 词**（含音标/释义/同义替换）。

### 换成自己的题库

按 `question.template.json` 的格式准备两个数据文件：

- `app/speaking-data.js`：

```js
window.SPEAKING_BANK = { "part1": [ ... ], "part2": [ ... ] };
```

- `app/wordbanks-data.js`：

```js
window.WORD_BANKS = [ { ...词库2... }, { ...词库3... } ];
```

字段说明见 `question.template.json` 内的 `_说明_*`。题库文件是纯文本，保存后刷新页面即可生效；**没有题库时**口语出题和听写会提示「题库为空」。

> 题库的版权归你或来源方所有，请确保你有权使用和分享；本仓库中的示例题库仅供参考。

## 打开方式与跨域问题（两种方案）

### 方案一：直接打开网页（零安装，先试这个）

双击 `index.html` 直接打开。

- 可用：录音、听写（发音由浏览器语音合成）、卡片、会话内回放。
- 不可用：AI 评分/修改版/转写、历史记录归档（这些需要本地服务）。页面会提示「无法连接本地服务」，这是正常的，不是你的操作问题。

### 方案二：本地转发脚本（全部功能，推荐）

双击 `start.command`（macOS）/ `start.sh`（Linux）/ `start.bat`（Windows），或终端执行：

```bash
node server.mjs
```

浏览器打开 <http://127.0.0.1:8787>。该脚本**只在本机 127.0.0.1 运行**，页面与接口同源，**没有跨域问题**；它会把你页面里的 AI 请求转发到你配置的 API 地址（密钥只在本地 `.env`）。

### 遇到「跨域 / 无法连接」怎么办

| 现象 | 原因 | 处理 |
|---|---|---|
| 直接双击 `index.html` 后，点评分提示「无法连接本地服务」 | 没有本地服务在跑，不是跨域 | 改用**方案二**地址 `http://127.0.0.1:8787` |
| 把页面放到别处（如自己搭的静态站点）后，AI 请求报跨域/404 | 页面里的 `/api` 请求指向了那个站点，而不是本地脚本 | 用**方案二**打开，或改用本地转发脚本的地址 |
| 方案二里仍提示无法连接 | 启动脚本没运行/已退出 | 重新双击启动脚本，确认地址是 `127.0.0.1:8787` |

## 语音转写（可选，约 240MB）

本地转写需要一次性安装引擎与模型：

```bash
cd stt
npm install            # 安装 sherpa-onnx-node（按平台自动选择二进制）
./download-models.sh   # 下载 SenseVoice 模型（国内优先 hf-mirror，SHA-256 校验）
```

- `npm install` 慢可先切换镜像：`npm config set registry https://registry.npmmirror.com`
- 未安装/未下载模型时，转写会提示「语音模型未就绪」，**手动输入作答即可**，其余功能不受影响。
- 请使用**官方 Node.js**（nodejs.org 安装包）。若 macOS 提示代码签名/Team ID 之类的加载错误，通常是用了其他应用内置的 Node 运行时，换成官方 Node 即可。
- Windows 用户：`download-models.sh` 需在 Git Bash 或 WSL 中运行；也可手动下载模型放入 `stt/models/`（文件名与校验值见脚本内）。

## 平台支持

- **macOS**：已验证（Apple Silicon 与 Intel 均可，需官方 Node.js 18+）。
- **Linux / Windows**：提供 `start.sh` / `start.bat`（启动后手动打开 `http://127.0.0.1:8787`）；本地转写引擎与模型下载未在这些平台验证，可按需手动安装模型。

## 常见问题

- **双击启动脚本没反应 / 提示未找到 node**：安装 Node.js 18+ 后重试；macOS 首次运行可能需在「系统设置 → 隐私与安全性」允许。
- **评分报「未配置 DEEPSEEK_API_KEY」**：项目根目录缺少 `.env` 或 `DEEPSEEK_API_KEY` 为空，按「配置 API」填写后重启脚本。
- **端口被占用**：`.env` 里加 `PORT=8788`（或终端 `PORT=8788 node server.mjs`），再用对应端口打开。
- **录音不可用**：检查浏览器地址栏的麦克风权限，以及系统「隐私与安全性 → 麦克风」是否允许浏览器/终端。
- **听写没有声音**：发音用浏览器语音合成，确认系统未静音；部分浏览器首次需点击页面任意处激活声音。
- **数据备份/迁移**：整个 `records/` 文件夹复制即可；题库两个数据文件也可单独备份。
- **换电脑**：复制整个项目文件夹（含 `.env`、题库、`records/`），或在 GitHub 重新 clone 后再配置。

## 目录结构

```
.
├── README.md
├── LICENSE
├── config.template.json      # API 配置模板
├── question.template.json    # 题库模板
├── .env.example              # .env 示例（复制为 .env 填写）
├── start.command  start.sh  start.bat
├── server.mjs                # 本地服务（仅 127.0.0.1）
├── app/                      # 网页
│   ├── index.html  app.js  styles.css  data.js
│   ├── speaking-data.js      # 口语题库（示例）
│   └── wordbanks-data.js     # 听写词库（示例）
└── stt/                      # 可选：本地语音转写
    ├── package.json
    ├── stt.mjs
    └── download-models.sh
```

## 隐私与数据

- 服务只监听 `127.0.0.1`，不对局域网/公网开放。
- 所有练习数据（录音、转写、分数、记录）都在你本机 `records/` 和浏览器本地存储中。
- AI 请求只发往你填写的 API 地址；作者不收集、不接收任何数据。
- 请勿把 `.env`、`config.json`、`records/` 提交到公开仓库。

## 许可证与免责声明

- 代码以 MIT 许可证发布（见 `LICENSE`）。
- 评分与修改版由大模型生成，仅供练习参考，不代表真实雅思成绩；题库与发音质量以来源为准。

---

## 维护者说明（发布到 GitHub）

1. 本目录已初始化 git 并完成首次提交，直接添加远端并推送：

```bash
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

> 首次提交的作者是占位身份（不含任何个人邮箱）。如需显示为你本人，可在推送前执行：
> `git config user.name "<你的名字>" && git config user.email "<你的 GitHub noreply 邮箱>" && git commit --amend --reset-author --no-edit`。
> 不想暴露个人邮箱？用 GitHub 的 noreply 地址（Settings → Emails → Keep my email addresses private 下方那串）。

2. **不要**提交：`.env`、`config.json`、`records/`、`stt/models/`、`stt/node_modules/`（已在 `.gitignore` 中）。
3. 不推荐使用 GitHub Pages：Pages 只有静态页面，AI 功能依赖本地转发脚本；如需在线试用仅前端功能可自行开启。
4. 更新框架：替换 `app/`、`server.mjs`、启动脚本即可；用户保留自己的 `.env`、题库与 `records/`。
