# LiveParse 插件集合

一个仓库托管多个自研 LiveParse 插件。每个插件独立版本目录，`dist/` 内是一次构建产出的扁平插件包与多插件订阅源 `source.json`，App 添加一次订阅源即可同时收到这里的全部插件。

## 订阅

```
https://cdn.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist/source.json
```

深链（手机点开直接导入）：

```
angellive://install-source?source=https%3A%2F%2Fcdn.jsdelivr.net%2Fgh%2Fwhylkk%2Fliveparse-huangguaduanju%40main%2Fdist%2Fsource.json
```

raw 回退地址（jsDelivr 异常时用）：

```
https://raw.githubusercontent.com/whylkk/liveparse-huangguaduanju/main/dist/source.json
```

> jsDelivr 对 `@main` 有 12 小时缓存：刚发布的版本可能短时间内仍拉到旧清单。要立刻拿到最新，用上面的 raw 地址，或刷新一次 `https://purge.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist/source.json`，也可以在地址后加个日期参数（如 `?v=20270102`）绕过旧缓存。

## 插件清单

| 图标 | 平台 | pluginId | 版本 | 内容形态 | 登录 | 弹幕 |
|---|---|---|---|---|---|---|
| <img src="dist/assets/huangguaduanju_icon.png" width="40"> | 黄瓜短剧 | `huangguaduanju` | 1.0.3 | 竖屏短剧 `shortDrama` | 免登录 | 未接入 |
| <img src="dist/assets/xigua_icon.png" width="40"> | 西瓜采集资源 | `xigua` | 1.0.0 | 横屏长视频 `longVideo` | 免登录 | 未接入 |

### 黄瓜短剧 · `huangguaduanju` 1.0.3

AI 成人短剧与原创短剧点播平台（`hgdjc44.cc` / `hgaihub.com`）。支持分类、搜索、详情、多集 HLS 选集播放、分享链接解析，`refreshPlayback` 可用。

- SHA-256：`12ed30f4275d245148a56456d9371c9054e9813fb742f0bb9db3cd44bf3c3fb5`
- 1.0.3 修复「本集未声明为点播媒体」：**所有 quality 都声明 `playbackHints.isLive = false`**（非默认集同时保留 `selectionBehavior: "refreshOnSelect"`），并补齐 `assets/` 图标资源。

### 西瓜采集资源 · `xigua` 1.0.0

苹果CMS V10 采集接口（`caiji.xgzyapi.com/api.php/provide/vod`），电影 / 剧集 / 综艺 / 动漫横屏长视频点播。分类树由接口返回的 `class[]` 动态生成，列表、关键词搜索、多线路选集播放、分享链接解析均可用。

- SHA-256：`eb633137ce72316365fec8b61018a95ff1f5e539d49f45f8e061b60bd9fd9748`
- 播放为**直连 m3u8**，`qualitys[].userAgent` 携带浏览器 UA（该 CDN 无 UA 时返回 403），`headers` 内不含 `User-Agent`。
- 该站的网页播放页线路（`/play/<id>_<hash>`，内含带 `sign` 的 m3u8）未纳入，插件只返回可直链播放的 `xiguam3u8` 线路。

## 安装方式

1. **订阅源**：App 内添加订阅地址（上方的 jsDelivr 地址），会列出本仓库所有插件，按需安装。
2. **深链**：手机浏览器打开上方 `angellive://` 链接。
3. **局域网真机秒测**（改了代码想马上试）：

```bash
python3 -m http.server 8080 --directory ./dist
# 手机端订阅： http://<电脑局域网IP>:8080/source.json
```

## 目录结构

```
<pluginId>/<version>/          插件源码（manifest.json / index.js / assets/）
dist/<pluginId>-<version>.zip  扁平根目录插件包（manifest.json 与 index.js 在顶层）
dist/<pluginId>-<version>.zip.sha256
dist/assets/<pluginId>_icon.png
dist/source.json               多插件订阅源
scripts/build_collection.py    构建脚本（扫描版本目录 → 出包 → 生成订阅源）
```

## 新增或更新插件

```bash
# 1) 新建 <pluginId>/<version>/{manifest.json,index.js,assets/}
# 2) 构建（自动为每个插件选取最高版本，刷新 dist/ 与 source.json）
python3 scripts/build_collection.py

# 若产物要放到别的域名/路径，覆盖基础地址
python3 scripts/build_collection.py --base-url https://example.com/plugins
```

约定：

- 任何代码改动都必须递增 `manifest.json` 里的 `version`，宿主靠版本号识别更新，禁止同版本号交付不同内容。
- `dist/` 里的 zip 必须由脚本重建，不要手工上传；构建脚本对 zip 内时间戳做了归一化，同样的源码产出的 SHA-256 稳定可复现。**改动源码后忘了重新构建，就会出现「source.json 里的 sha256 与仓库里 zip 对不上」的装不上问题**。
- 推送到 `main` 后 jsDelivr 有缓存，需要立刻生效就刷新一次：
  `https://purge.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist/source.json`
- `dist/` 只保留各插件当前版本的包；历史版本源码仍在 `<pluginId>/<旧版本>/`，需要时可单独出包。

## 自测记录

| 插件 | 离线沙箱（源码目录） | 离线沙箱（解压后的 zip） |
|---|---|---|
| `huangguaduanju` 1.0.3 | PASS | PASS |
| `xigua` 1.0.0 | PASS | PASS |

`xigua` 另外用真实抓包夹具做了 18 项回归（分类树解析、字段映射、87 集选集与画质降序、UA / header 去重、分享白名单、各类错误分支），并实测 HLS 全链（master → variant → `video/mp2t` 分片，首字节 `0x47`）。

**未验证项（如实说明）**：`xigua` 的 `--live` 联网自测在开发用的云主机上跑不通——该环境出口对影视采集站类域名统一返回网关 503，换成本地网络即可执行：

```bash
node <skill>/scripts/smoke_test_jscore.mjs --dir ./xigua/1.0.0 --live --keyword "斗罗"
```
