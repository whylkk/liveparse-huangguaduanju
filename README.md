# LiveParse 黄瓜短剧插件 (huangguaduanju)

黄瓜短剧（hgaihub / hgdju）竖屏短剧点播 LiveParse JS 插件。

## 订阅链接（推荐）

```
https://cdn.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist/source.json
```

或 GitHub Raw：

```
https://raw.githubusercontent.com/whylkk/liveparse-huangguaduanju/main/dist/source.json
```

App 深链：

```
angellive://install-source?source=https%3A%2F%2Fcdn.jsdelivr.net%2Fgh%2Fwhylkk%2Fliveparse-huangguaduanju%40main%2Fdist%2Fsource.json
```

## 版本

- **1.0.0**：初始版本，对接 `hgdjc44.cc` / `hgaihub.com` JSON 接口，支持分类、热播榜、搜索、详情、多集 HLS 选集播放与分享解析。

## 文件结构

```
huangguaduanju/1.0.0/
  ├── manifest.json
  ├── index.js
  └── assets/live_card_huangguaduanju.png
dist/
  ├── source.json
  ├── huangguaduanju-1.0.0.zip
  └── huangguaduanju-1.0.0.zip.sha256
```

## SHA-256

```
ff12bc071025a8539f369a9adbe05366d97eb47a37fafc221271b0d6ec21f8ca  huangguaduanju-1.0.0.zip
```

## 说明

- 免登录
- 内容形态：竖屏短剧点播（`shortDrama` / `portrait` / `qualityList`）
- 弹幕：暂未接入
- 播放：HLS (AES-128)，按集 `refreshOnSelect`

源码与打包产物均在本仓库，可直接订阅上面的 `source.json`。
