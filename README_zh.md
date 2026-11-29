<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="MultAI">
</p>

<h1 align="center">MultAI</h1>

<p align="center"><em>一个提示词，多个模型同时回答。</em></p>

MultAI 是一个 Chrome 扩展，可以在同一个驾驶舱页面内同时与七个 AI 聊天网站对话：ChatGPT、Claude、Gemini、Grok、Meta AI、DeepSeek 和 Qwen。

[English README](./README.md)

![MultAI 驾驶舱](figures/mainpage.png)

## 安装（未打包模式）

1. 克隆或下载本仓库。
2. 在 Chrome（或任意 Chromium 内核浏览器，如 Edge、Brave、Arc）打开 `chrome://extensions`。
3. 在右上角打开 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选中本项目根目录（包含 `manifest.json` 的那一层）。
5. 点击工具栏上的 MultAI 图标打开驾驶舱。首次安装后，驾驶舱也会自动打开一次。

第一次打开驾驶舱时，每个面板都需要你在它自己的 iframe 里完成登录。登录之后，浏览器会在后续的访问中自动沿用该会话。

## 它做什么

- 一个输入框，把同一个提示词同时广播到所有启用的面板。
- 每个面板就是该提供商的真实网页，通过 iframe 嵌入在驾驶舱里，使用你自己的账号、自己的模型、自己已有的对话历史。MultAI 不会通过任何自建服务器中转内容。
- 并排对比的布局让你一眼就能看出哪个模型在胡说、哪个最快、哪个更理解你在意的细节。

## 功能

- **同时发送**：输入一次，按 Cmd/Ctrl + Enter 广播给所有启用的面板。Enter 和 Shift + Enter 只换行；输入法（IME）仍在组字时不会发送。
- **附件**：拖拽、粘贴或点击 Attach 添加文件（每个文件最大 32 MB），MultAI 会把它们转发给每一个支持上传的面板。
- **一键新对话**：顶部的 New chat 按钮会在每一个启用的面板里开始新对话。
- **临时 / 隐身对话**：单独的按钮会在支持该模式的面板里启动临时会话（ChatGPT、Claude、Gemini、Grok、Qwen），并提示哪些面板不支持。
- **Compare 对比面板**：一个抽屉式窗口，收集每个面板最近一次的回复，让你并排阅读、单独复制，或连同提示词一起导出为 Markdown。

![Compare 对比面板](figures/compare.png)

- **Judge 评判**：点击某个面板上的 Judge，选择要参与评判的其它面板，MultAI 会读取它们最近的回复，并在这个面板里填好一段请模型评判的提示词。提示词不会自动发送，你可以先修改。
- **Quote 引用**：在一个面板里选中文字，点击 Quote，即可把它作为引用插入输入框。
- **面板状态**：每个面板标题栏显示站点是在加载、就绪、生成中、等待登录，还是没有响应。20 秒内没有响应的面板会提供 Retry 和 Open in new tab。
- **平铺或标签页布局**：Grid 模式每行 1 到 4 个面板，拖动面板标题到另一个面板上可以互换位置，拖动两行之间的横条可调整行高；Tabs 模式一次只显示一个面板。添加或移除面板**不会**清空该面板的对话，iframe 始终保留。
- **Focus**：面板上的 Focus 只显示这一个面板；同一个按钮（此时显示为 Show all）可以恢复其它面板。
- **Bench 候补区**：当前未启用的提供商会出现在右侧的小面板里，点击即可重新启用。
- **提示词库**：本地保存并复用常用提示词。
- **显示 / 隐藏**：需要更多面板空间时，可以隐藏 Crew 行或输入框。

## 隐私

- 一切都在你的浏览器里本地运行。我们没有任何服务器看到你的提示词或回复，扩展页面也不加载任何远程字体或脚本。
- 每个面板就是该提供商自己的网站，用你自己的登录态加载。你的聊天记录仍然由各家提供商在自己的服务器上保存，和你在普通标签页里打开他们的网站时完全一样。
- 本地存储仅限 `chrome.storage.local`：Crew 选择、布局设置（Grid 或 Tabs、每行面板数、行高、隐藏的区域）以及提示词库。设置页可以重置 Crew 或清空全部数据。

![设置页面](figures/settings.png)

## 快捷键

- **Cmd / Ctrl + Enter**：把提示词发送到所有启用的面板。
- **Cmd / Ctrl + K**：把光标移到输入框。
- **Cmd / Ctrl + /**：打开提示词库。
- **Cmd / Ctrl + Shift + C**：打开或关闭 Compare 对比抽屉。
- **Alt（Option）+ 1…9**：只显示第 n 个面板；在 Tabs 布局下切换到对应标签。
- **Esc**：关闭当前打开的弹窗或抽屉。

快捷键在焦点位于驾驶舱本身时生效；在某个提供商面板里打字时，按键会交给该网站处理。

## 支持的提供商

| 提供商 | 常规对话 | 临时对话 |
| --- | --- | --- |
| ChatGPT | 支持 | 支持 |
| Claude | 支持 | 支持 |
| Gemini | 支持 | 支持 |
| Grok | 支持 | 支持 |
| Meta AI | 支持 | 暂不支持 |
| DeepSeek | 支持 | 暂不支持 |
| Qwen | 支持 | 支持 |

各提供商的网页经常改版。如果某个面板不再接受提示词，请先检查 `src/providers/<provider>/content.js` 顶部的选择器。

## 权限

| 权限 | 用途 |
| --- | --- |
| `storage` | 在 `chrome.storage.local` 中保存 Crew、布局和提示词库。 |
| `tabs` | 找到并切换到已打开的驾驶舱标签页，以及在新标签页中打开某个面板的对话。 |
| `declarativeNetRequest`、`declarativeNetRequestWithHostAccess` | 去掉阻止七个提供商网站在驾驶舱 iframe 中加载的响应头。 |
| 七个提供商网站的主机权限 | 运行内容脚本（填入提示词、点击发送、读取最后一条回复），并应用上面的响应头规则。 |

## 技术说明

- Chrome 扩展，Manifest V3。
- 每个面板是一个 iframe；各提供商各有一个内容脚本，负责注入提示词、触发发送、开启新对话以及读取最后一条回复。
- 通过 `declarativeNetRequest` 去掉七个提供商域名在 iframe（`sub_frame`）响应中的 `X-Frame-Options`、`Content-Security-Policy` 以及跨源隔离相关响应头（COOP、COEP、CORP、`Permissions-Policy`），使这些网站可以嵌入驾驶舱。在普通标签页中打开这些网站时，响应头保持不变。
- 驾驶舱与内容脚本之间通过 `window.postMessage` 通信。驾驶舱按 iframe 识别每个面板，并检查回复是否来自该提供商自己的域名。
- 布局使用 CSS Grid；面板互换使用 HTML5 拖放；行高调整使用一个小型的自定义拖动处理。

## 状态

当前版本 0.1.1：早期、可用、仍有粗糙之处。欢迎提交 Bug 和补丁。

## 许可证

MIT。
