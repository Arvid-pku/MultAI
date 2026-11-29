<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="MultAI">
</p>

<h1 align="center">MultAI</h1>

<p align="center"><em>问一次，读所有回答。</em></p>

MultAI 是一个 Chrome 扩展：把一个提示词同时发给多个 AI 聊天网站（ChatGPT、Claude、Gemini、Grok、Meta AI、DeepSeek、Qwen），并在同一页里把各模型的回答并排显示出来，模型一边写，页面一边更新。

[English README](./README.md)

![Answers 视图：一个问题，四个回答，由 MultAI 排版](figures/answers.png)

*图中内容来自 `tests/` 里的测试桩页面（不是真实网站），只是示例。*

## 安装（未打包模式）

1. 克隆或下载本仓库。
2. 在 Chrome（或 Edge、Brave、Arc 等 Chromium 浏览器）打开 `chrome://extensions`。
3. 在右上角打开 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选中本项目根目录（包含 `manifest.json` 的那一层）。
5. 点击工具栏上的 MultAI 图标打开驾驶舱。首次安装后它也会自动打开一次。

第一次打开时，驾驶舱停在 **Sites** 视图：在每个网站的格子里登录。之后浏览器会沿用登录状态。

## 工作方式

驾驶舱有两个视图，背后是同一组网站页面。

- **Answers**（登录之后的默认视图）。每个问题是一“轮”：你的提示词，下面每个模型一列。模型写作时 MultAI 从网站读取回答，并自己排版（段落、列表、表格、代码块）。每个回答标出状态（等待、正在写、完成、失败、需要登录），完成后显示用时和字数。追问会在下面加一轮，整页读起来是一段有多路回答的对话。
- **Sites**。真实的网站页面，可平铺或按标签页显示，用来登录、在网站内选模型、检查上传，或者在某个网站里手动继续。

输入框在两个视图的底部。输入框下方的 chip 用来选择要问的模型，每个 chip 同时显示该网站是否就绪（实心点）、仍在加载、需要登录或没有响应。

## 功能

- **实时回答**：1440 px 宽时四个回答并排；模型更多时每列不窄于 320 px，回答上方的条显示当前看到哪几个，并有 Previous 和 Next。800 px 宽时显示两列。
- **单个回答**：Copy（网站有复制按钮时复制为 Markdown）、Quote（把选中的部分或整段回答引用到下一个提示词）、Read alone（单独以阅读宽度显示，可切换上一个和下一个模型）、Open site（切到 Sites 视图中的该网站）。
- **一轮**：Copy as Markdown、导出 `.md` 文件，以及 **Ask one model to judge**：在这一轮里打开编辑器，用你勾选的回答组成评判提示词；选择评判模型，修改提示词，发送。评判结果以 “Verdict by …” 出现在同一轮里，和其他回答一样实时读取。

![在一轮内评判](figures/judge.png)

*图中内容来自 `tests/` 里的测试桩页面（不是真实网站），只是示例。*

- **Past questions（历史问题）**：完成的轮次保存在本机，可按提示词或回答里的任意词搜索；打开后以同样的版式离线阅读，可导出或删除。临时对话里的问题从不保存。

![历史问题](figures/history.png)

*图中内容来自 `tests/` 里的测试桩页面（不是真实网站），只是示例。*

- **New chat** 和 **Temporary chat** 在所有选中的网站开始新对话；临时对话使用各网站自己的临时或无痕模式（ChatGPT、Claude、Gemini、Grok、Qwen），并说明哪些网站没有这个模式。
- **附件**：拖入、粘贴或点 Attach（单个文件 32 MB 以内），发送给所有接受上传的选中网站。
- **Saved prompts**：在本地保存常用提示词。
- **Sites 视图**：平铺（每行 1 到 4 个）或标签页；每个网站有 New chat、Reload、Open in tab、Focus（只显示这个网站）和 Quote（引用在该网站中选中的文字）。20 秒内没有响应的网站会提供 Retry 和 Open in new tab。关掉再打开一个模型不会重新加载它的网站。

![Sites 视图](figures/sites.png)

*图中内容来自 `tests/` 里的测试桩页面（不是真实网站），只是示例。*

## 网站读不出来时

网站页面经常变化，所以读取设计成出错时也安全。发送、New chat 和 Temporary chat 走的仍是原来的路径，不依赖读取。如果 MultAI 在页面上找不到回答、判断不了模型是否还在写，或者 30 秒内没有任何回答出现，这一列会用直白的话说明情况，并提供 **Open the site**；其他列不受影响。读取最多持续 5 分钟。网站改版时，先看 `src/providers/<provider>/content.js` 顶部的选择器。

读取方法：模型写作时，MultAI 大约每秒读一次页面上最后一条回复的纯文本（这时不点击任何东西），用回复元素的数量和文本区分新回复和上一轮的回复。网站的停止按钮消失、文本不再变化后，如果网站有自己的复制按钮，MultAI 再通过它读一次，拿到 Markdown。

## 隐私

- 一切都在你的浏览器本地运行。没有我们的服务器能看到你的提示词或回答，扩展页面也不加载任何远程字体或脚本。
- 每个网站都是服务商自己的网页，用你自己的登录状态加载。聊天记录保存在各服务商的服务器上，和你在普通标签页里打开它们一样。
- MultAI 只在本机的 `chrome.storage.local` 中保存：
  - 要问的模型、当前视图和 Sites 布局；
  - 保存的提示词；
  - **历史问题**：每个完成的轮次的提示词、附件文件名（不含内容）、每个模型的名称、回答文本、状态和用时、评判结果，以及提问时间。最多保留最新的 200 轮和 3 MB（先删最旧的），每个回答最多保留 60,000 个字符。临时对话中的轮次从不保存。
- 设置页可以关闭 **Keep history**、**Clear history**、重置模型选择或清除全部数据。

![设置页](figures/settings.png)

*图中内容来自 `tests/` 里的测试桩页面（不是真实网站），只是示例。*

## 快捷键

- **Cmd / Ctrl + Enter**：把提示词发送给所有选中的模型。
- **Cmd / Ctrl + K**：聚焦输入框。
- **Cmd / Ctrl + /**：打开保存的提示词。
- **Cmd / Ctrl + Shift + C**：在 Answers 和 Sites 之间切换（0.1 版中它打开 Compare 抽屉，现在由 Answers 视图取代）。
- **Alt（Option）+ 1…9**：在 Answers 中单独阅读最新问题的第 n 个回答；在 Sites 中只显示第 n 个网站（标签页布局下切到它的标签）。
- **Esc**：关闭打开的弹窗、面板或评判编辑器，或从单个回答回到全部回答。

快捷键在焦点位于驾驶舱本身时生效；在某个网站里打字时，按键交给那个网站。

## 支持的网站

| 网站 | 普通对话 | 临时对话 | 通过网站复制按钮获得 Markdown |
| --- | --- | --- | --- |
| ChatGPT | 是 | 是 | 是 |
| Claude | 是 | 是 | 是 |
| Gemini | 是 | 是 | 否（纯文本） |
| Grok | 是 | 是 | 是 |
| Meta AI | 是 | 否 | 是 |
| DeepSeek | 是 | 否 | 是 |
| Qwen | 是 | 是 | 是 |

这是代码采用的路径，只在测试桩页面上验证过，真实网站可能不同。`docs/MANUAL_TEST.md` 是一份十分钟的真实网站检查清单。

## 权限

| 权限 | 用途 |
| --- | --- |
| `storage` | 在 `chrome.storage.local` 中保存模型选择、布局、保存的提示词和历史问题。 |
| `tabs` | 找到并聚焦已打开的驾驶舱标签页，在新标签页中打开某个网站的对话。 |
| `declarativeNetRequest`、`declarativeNetRequestWithHostAccess` | 去掉阻止七个网站在驾驶舱 iframe 中加载的响应头。 |
| 七个网站的主机权限 | 运行输入提示词、点击发送、读取回复的 content script，并应用上面的响应头规则。 |

## 技术说明

- Chrome 扩展，Manifest V3，纯 JavaScript 和 CSS，无构建步骤。
- 每个网站是一个 iframe，由各自的 content script 负责输入提示词、发送、新对话和读取最后一条回复。
- 在 Answers 视图中，网站 iframe 保持挂载和完整尺寸，位于不透明的阅读层下面：Chrome 会降低隐藏或在屏幕外的跨源 iframe 的渲染，有些网站这时会停止更新页面。
- 回答由一个小型 Markdown 渲染器（`src/cockpit/markdown.js`）构建 DOM 节点；网站页面的文字从不作为 HTML 插入，链接只允许 http 和 https。
- `declarativeNetRequest` 只对七个网站的 iframe（`sub_frame`）响应去掉 `X-Frame-Options`、`Content-Security-Policy` 以及跨源隔离相关的响应头；普通标签页保留这些头。
- 驾驶舱和 content script 通过 `window.postMessage` 通信，驾驶舱按 iframe 的窗口识别网站，并检查回复来自该网站自己的域名。
- 测试：`tests/README.md` 说明如何用本地的 Playwright 和 Chrome 针对测试桩运行端到端测试。

## 状态

版本 0.2.0。Answers 视图、评判和历史问题是本版新增的，目前只在测试桩页面上验证过；如果某个网站读取失败，欢迎反馈。

## 许可证

MIT。
