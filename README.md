# Lumière · iPhone 私人剪辑室

在 iPhone 上独立运行的视频剪辑工具，针对 iPhone 13（iOS 27）设计。所有素材和项目仅保存在设备本地。

## 在 iPhone 上使用

1. 用 Safari 打开部署后的 HTTPS 地址。
2. 点击“分享”→“添加到主屏幕”。
3. 出行前打开首页的设置，下载所需的字幕模型。

## 隐私

- 视频、照片、音频、字幕和项目保存在浏览器的 IndexedDB 中。
- 自动字幕在设备本地识别，仅下载模型时需要联网。
- 在线翻译需要手动触发，只会发送字幕文字。
- 发布前运行 `node scripts/check-privacy.mjs`，检查待提交文件。
- 清除网站数据会删除本地作品，请定期从作品菜单备份项目。

## 开发

```bash
npm ci
npm run dev
npm run build
```

## 发布到 GitHub Pages

在仓库的 **Settings → Pages** 中，将 Source 设置为 **GitHub Actions**。推送到 `main` 分支后会自动构建和发布。
