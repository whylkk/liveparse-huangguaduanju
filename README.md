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

### 提示「来源异常」怎么办

订阅源里的 `zipURL` 不带查询参数，`zipURLs` 依次给 jsDelivr → raw.githubusercontent → github.com/raw 三条回退地址，插件包本身也做了 SHA-256 校验（`sha256` 字段）。真机上遇到「来源异常」，按这个顺序排查：

1. **地址填错或过期**：别用临时网盘短链，直接填上面 jsDelivr 或 raw 的 `source.json` 地址。
2. **订阅源缓存**：App 里刷新一次订阅源；若刚推完立刻看，jsDelivr 可能还是 12 小时前的旧清单，用 `?v=日期` 或走 raw 地址。
3. **旧清单指向已删包**：`dist/` 只保留当前版本，历史版本的 zip 会被清掉，App 若拿着旧缓存去下载就会失败——刷新订阅源即可。
4. 仍异常就把报错截图 + 所用地址发出来，按具体条目查。

> jsDelivr 对 `@main` 有 12 小时缓存：刚发布的版本可能短时间内仍拉到旧清单。要立刻拿到最新，用上面的 raw 地址，或刷新一次 `https://purge.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist/source.json`，也可以在地址后加个日期参数（如 `?v=20270102`）绕过旧缓存。

## 插件清单

| 图标 | 平台 | pluginId | 版本 | 内容形态 | 登录 | 弹幕 |
|---|---|---|---|---|---|---|
| <img src="dist/assets/huangguaduanju_icon.png" width="40"> | 黄瓜短剧 | `huangguaduanju` | 1.0.6 | 竖屏短剧 `shortDrama` | 免登录 | 未接入 |
| <img src="dist/assets/xigua_icon.png" width="40"> | 西瓜采集资源 | `xigua` | 1.0.3 | 横屏长视频 `longVideo` | 免登录 | 未接入 |

### 黄瓜短剧 · `huangguaduanju` 1.0.6

AI 成人短剧与原创短剧点播平台（`hgaihub.com` / `hgdju.com` / `hgdjc44.cc`）。支持分类、搜索、详情、多集 HLS 选集播放、分享链接解析，`refreshPlayback` 可用。

- SHA-256：`f9c4bd3d48fa2d677ba2535369a692fd62b0db2e33948cd01c237d87d540a9f2`
- 1.0.5 / 1.0.6 修复：AI 分类改为走搜索接口拉取，封面解密补 PKCS#7 去填充。
- 1.0.4：播放声明为 HLS 点播（`hlsVod`），所有 quality 都带 `playbackHints.isLive = false`；新增 `hostBehavior.imageLoading` 封面加载规则（Referer / UA + `aes-128-cbc` 解密，服务 `hiqmu9.top`、`weilaiyunfu.xyz` 上的加密封面）。
- 1.0.3 修复「本集未声明为点播媒体」，并补齐 `assets/` 图标资源。

### 西瓜采集资源 · `xigua` 1.0.3

苹果CMS V10 采集接口（`caiji.xgzyapi.com/api.php/provide/vod`），电影 / 剧集 / 综艺 / 动漫横屏长视频点播。分类树由接口返回的 `class[]` 动态生成，列表、关键词搜索、多线路选集播放、分享链接解析均可用。

- SHA-256：`f11333b254f32e604eee45f2cb5327b7cdb1ce21392b1adf58f82221ba830bec`
- 播放为 m3u8 直链，`qualitys[].userAgent` 携带浏览器 UA（该 CDN 无 UA 时返回 403），`headers` 内不含 `User-Agent`。
- **1.0.1 修复选集编号错乱**：旧版把 `qn` 写成 `10000 - 集索引`，宿主按 `qn` 当集号渲染，列表于是显示成「第9997集·第04集」。现在 `qn` 用真实集号（1 起），并把「第04集」这类前导零集名规范成「第4集」。
- **1.0.1 修复「打不开播放器 / 放不出来」**：旧版只接受 `.m3u8/.mp4` 直链，遇到只提供网页播放页（`/play/<id>_<hash>`）的片源就直接报「暂不支持直接播放」。现在抓网页播放页里的 `const url = ".../index.m3u8?sign=..."` 还原真实直链，并实现 `refreshPlayback`：网页线路除首集外按需解析，避免一次塞入上百条地址拖住播放器。
- **1.0.3 修复播放器 `avformat can't open input`**：所有播放地址改写到回源镜像域（`svip.xgplay17.com → svip17.dibgrt.com`、`svip.xgplay20.com → svip20.dibgrt.com`、`svip.xgplay4/3.com → xgplay4/3.dibgrt.com`）。实测前端域对播放器请求返回 503、不带 UA 403，镜像域免 UA、不跳转、直接 200（master → variant → `video/mp2t` 分片均 200）。
- **1.0.2 修复「点立即播放打不开播放器」**：全部分集补 `playbackHints = { isLive: false, streamFormat: "hlsVod", selectionBehavior: "refreshOnSelect" }`；进详情先校验首集地址，直链失效自动在镜像播放域（`xgplay3/4/17/20`）间换域，全灭时给「这一集暂时拿不到可播放地址」的明确提示。
- **1.0.2 修复一级分类列表为空**：上游 `t=<父分类>` 恒返回 0 条（实测 `t=1` 电影片 total=0，`t=25` 大陆综艺正常），现在父分类「全部」按子分类聚合并按 `vod_time_add` 排序去重。
- 线路排序：直链线路（`西瓜M3U8`）在前，仅网页线路（`西瓜网页`）在后。

#### 1.0.2 修复验证

- 离线沙箱：`xigua/1.0.2` 源码目录与解压后的 zip 均 PASS；桩宿主 mock 回归 13 项全过（分类树、父分类聚合非空且去重、22 集 `qn` 1..22 且 `第01集`→`第1集`、全分集 `isLive=false` + `streamFormat=hlsVod`、`headers` 无 `User-Agent`、首集自动校验、失效直链换镜像域、直链全灭回退签名地址、片源全灭抛 `UPSTREAM`）。
- 真实上游取样：`?ac=detail&ids=92143`（《燕舞烬》22 集）、`ids=92167`（《王牌对王牌第十季》仅 1 期）、`t=1`（空）/`t=25`（20 条）；媒体域实测 `2027-01-02/54255_*` 在 xgplay3/4/17/20 全部 404，属上游缺片，插件现在明确提示而不是让播放器报错。

#### 1.0.1 修复验证

- 桩宿主加载真实影片响应（《开心锤锤世界》`vod_id=45183`）：两条线路各 87 集，`qn` 连续 1→87，标题「第1集…第87集」，无重复 `User-Agent`；网页线路只有首集带地址，其余带 `refreshOnSelect`。
- `refreshPlayback` 指定第 5 集、指定线路均返回正确地址，含从网页播放页解析出的带 `sign` 直链。
- 播放链路实测到分片：`svip.xgplay4 / 13 / 15 / 17 / 99 / 20` 六个媒体宿主，master → variant → `ts` 分片全部 200（单片 445 KB ~ 912 KB）；网页线路解出的 `?sign=` 直链同样跑到分片 200 / 712 KB。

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
| `huangguaduanju` 1.0.4 | PASS | PASS |
| `xigua` 1.0.2 | PASS | PASS |

`xigua` 1.0.2 另用真实抓包夹具做桩宿主回归（选集编号 1→87、网页线路解析、`refreshPlayback` 选集刷新、UA / header 去重），并实测 HLS 全链（master → variant → `video/mp2t` 分片，六个媒体宿主全部 200）。

**未验证项（如实说明）**：`xigua` 的 `--live` 联网自测在开发用的云主机上跑不通——该环境出口对影视采集站类域名统一返回网关 503，换成本地网络即可执行：

```bash
node <skill>/scripts/smoke_test_jscore.mjs --dir ./xigua/1.0.2 --live --keyword "斗罗"
```
