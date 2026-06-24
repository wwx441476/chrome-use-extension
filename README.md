# PagePilot - 语言操控网页 Chrome 扩展

用自然语言操控当前网页。例如说「用户名 admin，密码 123456，帮我登录」，扩展会自动分析页面表单并完成填写和点击。

## 构建

```bash
cd extension
npm install
npm run build
```

构建产物在 `extension/dist/`，加载扩展时选择该目录。

开发模式（监听文件变化自动重新构建）：

```bash
cd extension
npm run dev
```

## 安装

1. 执行上述构建命令
2. 打开 Chrome，访问 `chrome://extensions/`
3. 开启右上角「开发者模式」
4. 点击「加载已解压的扩展程序」
5. 选择 `extension/dist` 目录

## 配置

1. 安装后点击扩展图标 → 侧边栏右上角 ⚙，或右键扩展 → 选项
2. 填写 **API Key**（必填）
3. 可选修改 **API Base URL** 和 **模型名称**

| 项 | 默认值 |
|---|---|
| API Base | `https://api.openai.com/v1` |
| 模型 | `gpt-4o-mini` |

## 使用

1. 打开任意网页（可用 `demo/login.html` 本地测试）
2. 点击扩展图标，打开侧边栏
3. 输入指令，例如：`用户名 admin，密码 123456，帮我登录`

## 项目结构

```
├── extension/
    ├── manifest.json        # 扩展清单
    ├── vite.config.js       # Vite 构建配置
    ├── package.json
    ├── public/icons/        # 图标（构建时复制到 dist）
    ├── src/
    │   ├── background/      # Service Worker
    │   ├── content/         # 内容脚本
    │   ├── sidepanel/       # 侧边栏 UI
    │   ├── options/         # 设置页
    │   └── lib/             # AI Agent
    └── dist/                # 构建输出（npm run build 后生成）
```
