# Lumière · iPhone 私人剪辑室

在 iPhone 上独立运行的视频剪辑工具，针对 iPhone 13（iOS 27）设计。所有素材和项目仅保存在设备本地。

## 在 iPhone 上使用

1. 用 Safari 打开部署后的 HTTPS 地址。
2. 点击“分享”→“添加到主屏幕”。
3. 自动字幕默认使用 Google 或 Microsoft。在字幕面板填写密钥后再开始识别。没有网络时，可改用本机离线模型。

## 隐私

- 视频、照片、音频、字幕和项目保存在浏览器的 IndexedDB 中。
- 云端字幕识别需要手动触发，只会发送当前作品的声音。本机离线识别不会上传声音。
- 在线翻译需要手动触发，只会发送字幕文字。
- 识别和翻译密钥只保存在本机浏览器中。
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
