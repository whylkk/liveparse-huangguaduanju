(function () {
  "use strict";

  // ============================================================
  // 西瓜采集资源（caiji.xgzyapi.com，苹果CMS V10 采集接口）
  // 纯 JSCore 沙箱实现：不使用 URL / fetch / Buffer / setTimeout 等宿主外全局对象
  // ============================================================

  var PLUGIN_ID = "xigua";
  var LIVE_TYPE = "custom_xigua";
  var API_BASE = "https://caiji.xgzyapi.com/api.php/provide/vod/";
  var API_PAGE_SIZE = 20;
  var DEFAULT_UA =
    "Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36";
  // 实测：媒体域在完全不带 User-Agent 时返回 403，带任意 UA 正常 302/200
  var SHARE_HOSTS = {
    "caiji.xgzyapi.com": true,
    "xgzyapi.com": true,
    "www.xgzyapi.com": true
  };
  var PLAYABLE_RE = /\.(m3u8|mp4)(\?|#|$)/i;
  // 网页播放页（如 https://svip.xgplay4.com/play/90158_0UhhsM6hp5LgYwdYTY）
  // 页面内以 const url = "/日期/ID/index.m3u8?sign=..." 形式给出真实直链
  var WEB_PLAY_RE = /\/play\/[A-Za-z0-9_-]+(?:\/)?(?:$|[?#])/i;
  var MEDIA_HOST_REFERER = "https://svip.xgplay4.com/";

  // ---------- 基础工具 ----------

  function asObject(value) {
    return value && typeof value === "object" ? value : {};
  }

  function asString(value) {
    if (typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return "";
  }

  function firstNonEmpty(list) {
    var arr = list || [];
    var i;
    for (i = 0; i < arr.length; i += 1) {
      var s = asString(arr[i]).trim();
      if (s) return s;
    }
    return "";
  }

  function positiveInt(value, fallback, maxVal) {
    var n = fallback;
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
      n = value;
    } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      var parsed = Number(value.trim());
      if (Number.isSafeInteger(parsed) && parsed > 0) n = parsed;
    }
    if (maxVal && n > maxVal) n = maxVal;
    if (n < 1) n = 1;
    return n;
  }

  function truncate(text, max) {
    var s = asString(text);
    if (s.length <= max) return s;
    return s.slice(0, max) + "...";
  }

  function sanitizeContext(context) {
    var out = {};
    if (!context || typeof context !== "object") return out;
    var secretRe = /cookie|token|authorization|secret|qrcode|captcha|verifycode/i;
    var keys = Object.keys(context);
    var i;
    for (i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      if (secretRe.test(key)) continue;
      var val = context[key];
      if (val === null || typeof val === "undefined") continue;
      var str = typeof val === "string" ? val : String(val);
      if (str !== "") out[key] = str;
    }
    return out;
  }

  function raiseError(code, message, context) {
    var errCode = asString(code).trim();
    var errMsg = asString(message);
    var ctx = sanitizeContext(context);
    var host = globalThis.Host;
    if (host && typeof host.raise === "function") {
      host.raise(errCode, errMsg, ctx);
    }
    if (host && typeof host.makeError === "function") {
      throw host.makeError(errCode, errMsg, ctx);
    }
    throw new Error(
      "LP_PLUGIN_ERROR:" + JSON.stringify({ code: errCode, message: errMsg, context: ctx })
    );
  }

  function normalizeHttpsUrl(rawUrl) {
    var raw = asString(rawUrl).trim();
    if (!raw) return "";
    if (raw.indexOf("//") === 0) return "https:" + raw;
    if (/^http:\/\//i.test(raw)) return "https://" + raw.slice(7);
    return raw;
  }

  function normalizeMediaUrl(rawUrl) {
    var raw = asString(rawUrl).trim();
    if (!raw) return "";
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.indexOf("//") === 0) return "https:" + raw;
    return "";
  }

  function buildQuery(params) {
    var keys = Object.keys(params || {});
    var parts = [];
    var i;
    for (i = 0; i < keys.length; i += 1) {
      var k = keys[i];
      var v = params[k];
      if (v === null || typeof v === "undefined") continue;
      var s = asString(v);
      if (!s) continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(s));
    }
    return parts.join("&");
  }

  function apiUrl(params) {
    var qs = buildQuery(params);
    return qs ? API_BASE + "?" + qs : API_BASE;
  }

  // 上游 JSON 末尾可能被塞入少量 HTML 垃圾，这里做宽松解析
  function looseJsonParse(text, apiName) {
    var body = asString(text).trim();
    if (!body) {
      raiseError("INVALID_RESPONSE", "西瓜资源接口返回了空内容", { api: apiName });
    }
    var start = body.indexOf("{");
    var end = body.lastIndexOf("}");
    if (start < 0 || end <= start) {
      raiseError("PARSE", "西瓜资源接口返回的数据不是 JSON", {
        api: apiName,
        bodyHead: truncate(body, 60)
      });
    }
    var slice = body.slice(start, end + 1);
    try {
      return JSON.parse(slice);
    } catch (err) {
      raiseError("PARSE", "西瓜资源接口返回的数据无法解析", {
        api: apiName,
        bodyHead: truncate(slice, 60)
      });
    }
    return null;
  }

  async function requestApi(apiName, params) {
    var host = globalThis.Host;
    if (!host || !host.http || typeof host.http.request !== "function") {
      raiseError("UNSUPPORTED", "宿主缺少网络请求能力", { api: apiName });
    }

    var resp;
    try {
      resp = await host.http.request({
        platformId: PLUGIN_ID,
        authMode: "none",
        request: {
          url: apiUrl(params),
          method: "GET",
          headers: {
            "User-Agent": DEFAULT_UA,
            Accept: "application/json, text/plain, */*"
          },
          timeout: 15
        }
      });
    } catch (err) {
      var msg = asString(err && err.message ? err.message : err);
      if (/timeout|timed?\s*out|time out/i.test(msg)) {
        raiseError("TIMEOUT", "接口请求超时，请稍后重试", { api: apiName });
      }
      raiseError("NETWORK", "无法连接西瓜资源接口，请检查网络后重试", { api: apiName });
    }

    var status = 0;
    var rawStatus = resp ? resp.status : 0;
    if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) {
      status = rawStatus;
    } else if (typeof rawStatus === "string" && /^\d+$/.test(rawStatus)) {
      status = Number(rawStatus);
    } else if (resp && typeof resp.statusCode === "number") {
      status = resp.statusCode;
    }

    if (status === 401) {
      raiseError("AUTH_REQUIRED", "接口要求登录后才能访问", { api: apiName, httpStatus: "401" });
    }
    if (status === 403) {
      raiseError("BLOCKED", "西瓜资源接口拒绝了本次请求，请稍后重试", {
        api: apiName,
        httpStatus: "403"
      });
    }
    if (status === 429) {
      raiseError("RATE_LIMITED", "请求过于频繁，请稍后再试", {
        api: apiName,
        httpStatus: "429"
      });
    }
    if (status < 200 || status >= 300) {
      raiseError("UPSTREAM", "西瓜资源接口返回异常状态", {
        api: apiName,
        httpStatus: status ? String(status) : "0"
      });
    }

    var bodyText = "";
    if (resp) {
      bodyText = asString(resp.bodyText);
      if (!bodyText) bodyText = asString(resp.body);
    }
    var payload = looseJsonParse(bodyText, apiName);
    var code = asString(asObject(payload).code).trim();
    if (code !== "1" && code !== "200") {
      raiseError("UPSTREAM", "西瓜资源接口返回了错误结果", {
        api: apiName,
        upstreamCode: code || "empty",
        upstreamMsg: truncate(asObject(payload).msg, 60)
      });
    }
    return payload;
  }

  function payloadList(payload) {
    var list = asObject(payload).list;
    return Array.isArray(list) ? list : [];
  }

  // ---------- 数据映射 ----------

  function pickDisplayName(item) {
    return firstNonEmpty([
      item.vod_actor,
      item.vod_director,
      item.vod_writer,
      item.type_name,
      "西瓜资源"
    ]);
  }

  function toLiveModel(item) {
    var data = asObject(item);
    var vodId = asString(data.vod_id).trim();
    var vodName = asString(data.vod_name).trim();
    if (!vodId || !vodName) return null;
    return {
      userName: pickDisplayName(data),
      roomTitle: vodName,
      roomCover: normalizeHttpsUrl(data.vod_pic),
      userHeadImg: "",
      liveType: LIVE_TYPE,
      liveState: "2",
      userId: vodId,
      roomId: vodId,
      liveWatchedCount: asString(data.vod_hits) || "0",
      biz: ""
    };
  }

  // 集名规范化：把「第04集」还原成「第4集」，避免与宿主自带的「第4集」前缀冲突
  function normalizeEpisodeTitle(rawTitle, index) {
    var title = asString(rawTitle).trim();
    if (!title) return "第" + (index + 1) + "集";
    var trimmed = title.replace(/^第\s*0*(\d+)\s*([集话期])/, function (whole, num, unit) {
      return "第" + num + unit;
    });
    return trimmed || "第" + (index + 1) + "集";
  }

  function parseEpisodeEntries(groupText) {
    var segs = asString(groupText).split("#");
    var out = [];
    var i;
    for (i = 0; i < segs.length; i += 1) {
      var seg = asString(segs[i]).trim();
      if (!seg) continue;
      var cut = seg.indexOf("$");
      var name = cut >= 0 ? asString(seg.slice(0, cut)).trim() : "";
      var rawUrl = cut >= 0 ? asString(seg.slice(cut + 1)).trim() : seg;
      var url = normalizeMediaUrl(rawUrl);
      if (!url) continue;
      var kind = "";
      if (PLAYABLE_RE.test(url)) {
        kind = "direct";
      } else if (WEB_PLAY_RE.test(url)) {
        kind = "web";
      } else {
        continue;
      }
      out.push({ title: name, url: url, kind: kind });
    }
    return out;
  }

  function lineLabel(rawLabel, index) {
    var label = asString(rawLabel).trim().toLowerCase();
    if (label === "xiguam3u8") return "西瓜M3U8";
    if (label === "xigua") return "西瓜网页";
    if (label) return asString(rawLabel).trim();
    return "线路" + (index + 1);
  }

  // 把采集接口的 vod_play_from / vod_play_url 还原成「线路 -> 剧集」结构
  // 直链线路排前面，只有网页播放页的线路排后面（需要逐集解析）
  function buildPlayLines(item) {
    var data = asObject(item);
    var vodId = asString(data.vod_id).trim();
    var froms = asString(data.vod_play_from).split("$$$");
    var groups = asString(data.vod_play_url).split("$$$");
    var direct = [];
    var web = [];
    var i;
    for (i = 0; i < groups.length; i += 1) {
      var episodes = dedupeEpisodes(parseEpisodeEntries(groups[i]));
      if (!episodes.length) continue;
      var hasWeb = false;
      var j;
      for (j = 0; j < episodes.length; j += 1) {
        if (episodes[j].kind === "web") {
          hasWeb = true;
          break;
        }
      }
      var line = {
        cdn: lineLabel(froms[i], direct.length + web.length),
        vodId: vodId,
        hasWeb: hasWeb,
        episodes: episodes
      };
      if (hasWeb) web.push(line);
      else direct.push(line);
    }
    return direct.concat(web);
  }

  function originOf(rawUrl) {
    var m = asString(rawUrl).match(/^(https?):\/\/([^/?#]+)/i);
    return m ? m[1] + "://" + m[2] : "";
  }

  function absolutize(candidate, origin) {
    var url = asString(candidate).trim();
    if (!url) return "";
    if (/^https?:\/\//i.test(url)) return url;
    if (url.indexOf("//") === 0) return "https:" + url;
    if (url.charAt(0) === "/") return origin ? origin + url : "";
    return "";
  }

  async function httpGetText(url, referer, apiName) {
    var host = globalThis.Host;
    if (!host || !host.http || typeof host.http.request !== "function") {
      raiseError("UNSUPPORTED", "宿主缺少网络请求能力", { api: apiName });
    }
    var headers = { "User-Agent": DEFAULT_UA, Accept: "text/html,application/xhtml+xml,*/*" };
    if (referer) headers["Referer"] = referer;
    var resp;
    try {
      resp = await host.http.request({
        platformId: PLUGIN_ID,
        authMode: "none",
        request: { url: url, method: "GET", headers: headers, timeout: 12 }
      });
    } catch (err) {
      var msg = asString(err && err.message ? err.message : err);
      if (/timeout|timed?\s*out|time out/i.test(msg)) {
        raiseError("TIMEOUT", "打开西瓜播放页超时，请稍后重试", { api: apiName });
      }
      raiseError("NETWORK", "无法打开西瓜播放页，请检查网络后重试", { api: apiName });
    }
    var status = 0;
    var rawStatus = resp ? resp.status : 0;
    if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) {
      status = rawStatus;
    } else if (typeof rawStatus === "string" && /^\d+$/.test(rawStatus)) {
      status = Number(rawStatus);
    }
    if (status === 403) {
      raiseError("BLOCKED", "西瓜播放页拒绝了本次请求，请稍后重试", {
        api: apiName,
        httpStatus: "403"
      });
    }
    if (status === 429) {
      raiseError("RATE_LIMITED", "请求过于频繁，请稍后再试", {
        api: apiName,
        httpStatus: "429"
      });
    }
    if (status < 200 || status >= 300) {
      raiseError("UPSTREAM", "西瓜播放页返回异常状态", {
        api: apiName,
        httpStatus: status ? String(status) : "0"
      });
    }
    var bodyText = "";
    if (resp) {
      bodyText = asString(resp.bodyText);
      if (!bodyText) bodyText = asString(resp.body);
    }
    if (!bodyText) {
      raiseError("INVALID_RESPONSE", "西瓜播放页返回了空内容", { api: apiName });
    }
    return bodyText;
  }

  // 从网页播放页里抠出真实 m3u8 / mp4 地址（形如 const url = "/日期/ID/index.m3u8?sign=..."）
  function extractMediaFromPage(body, origin) {
    var text = asString(body);
    if (!text) return "";
    var patterns = [
      /["'](https?:\/\/[^"'<>\s\\]+\.m3u8[^"'<>\s\\]*)["']/i,
      /["']([^"'<>\s\\]*\.m3u8[^"'<>\s\\]*)["']/i,
      /["'](https?:\/\/[^"'<>\s\\]+\.mp4[^"'<>\s\\]*)["']/i,
      /["']([^"'<>\s\\]*\.mp4[^"'<>\s\\]*)["']/i
    ];
    var i;
    for (i = 0; i < patterns.length; i += 1) {
      var m = text.match(patterns[i]);
      if (!m) continue;
      var abs = absolutize(m[1], origin);
      if (abs) return abs;
    }
    return "";
  }

  async function resolveWebPlayUrl(pageUrl) {
    var target = asString(pageUrl).trim();
    if (!/^https?:\/\//i.test(target)) return "";
    var origin = originOf(target);
    var body = await httpGetText(target, origin ? origin + "/" : "", "web_play_page");
    return extractMediaFromPage(body, origin);
  }

  // 逐线路组装选集：qn 用真实集号（1 起），直链线路每集都带地址，
  // 网页线路只有首集当场解析，其余交给 refreshPlayback 按需刷新
  function buildQualitys(line, firstUrl) {
    var episodes = line.episodes;
    var qualitys = [];
    var j;
    for (j = 0; j < episodes.length; j += 1) {
      var ep = episodes[j];
      var url = "";
      if (!line.hasWeb) {
        url = ep.url;
      } else if (j === 0) {
        url = firstUrl;
      }
      var quality = {
        roomId: line.vodId,
        title: normalizeEpisodeTitle(ep.title, j),
        qn: j + 1,
        url: url,
        liveCodeType: /\.mp4(\?|#|$)/i.test(ep.url) ? "mp4" : "m3u8",
        liveType: LIVE_TYPE,
        userAgent: DEFAULT_UA,
        headers: {}
      };
      if (!url) {
        quality.playbackHints = { selectionBehavior: "refreshOnSelect", isLive: false };
      }
      qualitys.push(quality);
    }
    return qualitys;
  }

  function dedupeEpisodes(episodes) {
    var out = [];
    var seen = {};
    var i;
    for (i = 0; i < episodes.length; i += 1) {
      var ep = episodes[i];
      if (seen[ep.url]) continue;
      seen[ep.url] = true;
      out.push(ep);
    }
    return out;
  }

  async function fetchVodDetail(roomId) {
    var vodId = asString(roomId).trim();
    if (!/^\d{1,12}$/.test(vodId)) return null;
    var payload = await requestApi("vod_detail", { ac: "detail", ids: vodId });
    var items = payloadList(payload);
    if (!items.length) return null;
    return asObject(items[0]);
  }

  async function fetchVodList(params) {
    var payload = await requestApi("vod_list", params);
    return payloadList(payload);
  }

  // ---------- 分享链接解析 ----------

  function parseShareUrl(rawUrl) {
    var text = asString(rawUrl).trim();
    if (!text) return null;
    if (/^(?:javascript|vbscript|data|file|blob):/i.test(text)) return null;
    var stripped = text.replace(/[#].*$/, "");
    var m = stripped.match(/^(https?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i);
    if (!m) return null;
    var scheme = m[1].toLowerCase();
    var authority = m[2];
    if (authority.indexOf("@") !== -1 || authority.indexOf("\\") !== -1) return null;
    var hostMatch = authority.match(/^([^:\[\]]+)(?::(\d+))?$/);
    if (!hostMatch) return null;
    var host = hostMatch[1].toLowerCase();
    var port = hostMatch[2] || "";
    if (port && !((scheme === "https" && port === "443") || (scheme === "http" && port === "80"))) {
      return null;
    }
    if (!SHARE_HOSTS[host]) return null;
    var query = m[4] || "";
    var idMatch = query.match(/[?&]ids=(\d{1,12})(?:[,&]|$)/);
    if (!idMatch) {
      idMatch = (m[3] || "").match(/\/(\d{1,12})\/?$/);
    }
    if (!idMatch) return null;
    return { host: host, vodId: idMatch[1] };
  }

  // ---------- 插件实现 ----------

  var plugin = {
    apiVersion: 1,

    async getCategories() {
      var payload = await requestApi("vod_categories", { ac: "list", pg: 1 });
      var classList = asObject(payload)["class"];
      var groups = [
        {
          id: "latest",
          title: "最新更新",
          icon: "",
          biz: "",
          subList: [{ id: "0", parentId: "latest", title: "全部最新", icon: "", biz: "" }]
        }
      ];
      if (Array.isArray(classList) && classList.length > 0) {
        var parents = [];
        var kidsByParent = {};
        var i;
        for (i = 0; i < classList.length; i += 1) {
          var node = asObject(classList[i]);
          var tid = asString(node.type_id).trim();
          var pid = asString(node.type_pid).trim();
          var tname = asString(node.type_name).trim();
          if (!tid || !tname) continue;
          if (pid === "0" || pid === "") {
            parents.push({ id: tid, title: tname });
          } else {
            if (!kidsByParent[pid]) kidsByParent[pid] = [];
            kidsByParent[pid].push({ id: tid, parentId: pid, title: tname, icon: "", biz: "" });
          }
        }
        for (i = 0; i < parents.length; i += 1) {
          var parent = parents[i];
          var subs = [{ id: parent.id, parentId: parent.id, title: "全部", icon: "", biz: "" }];
          var kids = kidsByParent[parent.id];
          if (kids && kids.length) {
            var k;
            for (k = 0; k < kids.length; k += 1) subs.push(kids[k]);
          }
          groups.push({
            id: parent.id,
            title: parent.title,
            icon: "",
            biz: "",
            subList: subs
          });
        }
      }
      return groups;
    },

    async getRooms(payload) {
      var p = asObject(payload);
      var cateId = asString(p.id).trim();
      var page = positiveInt(p.page, 1, 1000);
      var pageSize = positiveInt(p.pageSize, 20, 50);
      var typeId = "";
      if (/^\d+$/.test(cateId) && cateId !== "0") typeId = cateId;

      var startIndex = (page - 1) * pageSize;
      var firstApiPage = Math.floor(startIndex / API_PAGE_SIZE) + 1;
      var lastApiPage = Math.floor((startIndex + pageSize - 1) / API_PAGE_SIZE) + 1;
      if (lastApiPage - firstApiPage > 3) lastApiPage = firstApiPage + 3;

      var collected = [];
      var apiPage;
      for (apiPage = firstApiPage; apiPage <= lastApiPage; apiPage += 1) {
        var params = { ac: "videolist", pg: apiPage };
        if (typeId) params.t = typeId;
        var items = await fetchVodList(params);
        if (!items.length) break;
        var i;
        for (i = 0; i < items.length; i += 1) collected.push(items[i]);
        if (items.length < API_PAGE_SIZE) break;
      }

      var offset = startIndex - (firstApiPage - 1) * API_PAGE_SIZE;
      var rooms = [];
      var idx;
      for (idx = offset; idx < collected.length && rooms.length < pageSize; idx += 1) {
        var model = toLiveModel(collected[idx]);
        if (model) rooms.push(model);
      }
      return rooms;
    },

    async getRoomDetail(payload) {
      var p = asObject(payload);
      var roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少影片 ID 参数", { field: "roomId" });
      }
      var item = await fetchVodDetail(roomId);
      if (!item) {
        raiseError("NOT_FOUND", "未找到该影片资源", { api: "vod_detail", vodId: asString(roomId) });
      }
      return toLiveModel(item);
    },

    async getPlayback(payload) {
      var p = asObject(payload);
      var roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少影片 ID 参数", { field: "roomId" });
      }
      var item = await fetchVodDetail(roomId);
      if (!item) {
        raiseError("NOT_FOUND", "未找到该影片资源", { api: "vod_playback", vodId: asString(roomId) });
      }
      var lines = buildPlayLines(item);
      if (!lines.length) {
        raiseError("UNSUPPORTED", "该片源没有可用的播放地址，暂不支持直接播放", {
          api: "vod_playback",
          vodId: asString(roomId),
          playFrom: truncate(asObject(item).vod_play_from, 40)
        });
      }
      var out = [];
      var lastError = null;
      var i;
      for (i = 0; i < lines.length; i += 1) {
        var line = lines[i];
        var firstUrl = line.episodes[0].url;
        if (line.hasWeb) {
          try {
            firstUrl = await resolveWebPlayUrl(line.episodes[0].url);
          } catch (err) {
            lastError = err;
            firstUrl = "";
          }
        }
        if (!firstUrl) continue;
        out.push({ cdn: line.cdn, qualitys: buildQualitys(line, firstUrl) });
      }
      if (!out.length) {
        if (lastError) throw lastError;
        raiseError("UNSUPPORTED", "该片源的播放地址无法解析，暂不支持直接播放", {
          api: "vod_playback",
          vodId: asString(roomId),
          playFrom: truncate(asObject(item).vod_play_from, 40)
        });
      }
      return out;
    },

    // 选集按需刷新：宿主带着用户选中的集号（qn）回调这里拿真实地址
    async refreshPlayback(payload) {
      var p = asObject(payload);
      var roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少影片 ID 参数", { field: "roomId" });
      }
      var epNo = positiveInt(p.qn, 0, 100000);
      if (!epNo) {
        var titleMatch = asString(p.title).match(/(\d+)/);
        epNo = titleMatch ? positiveInt(titleMatch[1], 1, 100000) : 1;
      }
      var wantCdn = asString(p.cdn || p.cdnName || p.lineName).trim();
      var item = await fetchVodDetail(roomId);
      if (!item) {
        raiseError("NOT_FOUND", "未找到该影片资源", { api: "vod_refresh", vodId: asString(roomId) });
      }
      var lines = buildPlayLines(item);
      if (!lines.length) {
        raiseError("UNSUPPORTED", "该片源没有可用的播放地址，暂不支持直接播放", {
          api: "vod_refresh",
          vodId: asString(roomId)
        });
      }
      if (wantCdn) {
        var ordered = [];
        var k;
        for (k = 0; k < lines.length; k += 1) {
          if (lines[k].cdn === wantCdn) ordered.push(lines[k]);
        }
        for (k = 0; k < lines.length; k += 1) {
          if (lines[k].cdn !== wantCdn) ordered.push(lines[k]);
        }
        lines = ordered;
      }
      var lastError = null;
      var i;
      for (i = 0; i < lines.length; i += 1) {
        var line = lines[i];
        var episodes = line.episodes;
        var idx = epNo - 1;
        if (idx < 0) idx = 0;
        if (idx >= episodes.length) idx = episodes.length - 1;
        var ep = episodes[idx];
        var url = ep.url;
        if (line.hasWeb) {
          try {
            url = await resolveWebPlayUrl(ep.url);
          } catch (err) {
            lastError = err;
            url = "";
          }
        }
        if (!url) continue;
        return [
          {
            cdn: line.cdn,
            qualitys: [
              {
                roomId: line.vodId || asString(roomId),
                title: normalizeEpisodeTitle(ep.title, idx),
                qn: idx + 1,
                url: url,
                liveCodeType: /\.mp4(\?|#|$)/i.test(ep.url) ? "mp4" : "m3u8",
                liveType: LIVE_TYPE,
                userAgent: DEFAULT_UA,
                headers: {}
              }
            ]
          }
        ];
      }
      if (lastError) throw lastError;
      raiseError("UNSUPPORTED", "这一集的播放地址无法解析，请换一条线路试试", {
        api: "vod_refresh",
        vodId: asString(roomId),
        ep: String(epNo)
      });
    },

    async getLiveState(payload) {
      var p = asObject(payload);
      var roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少影片 ID 参数", { field: "roomId" });
      }
      return { liveState: "2" };
    },

    async search(payload) {
      var p = asObject(payload);
      var keyword = asString(p.keyword).trim();
      if (!keyword) return [];
      var page = positiveInt(p.page, 1, 1000);
      var pageSize = positiveInt(p.pageSize, 20, 50);
      var items = await fetchVodList({ ac: "videolist", wd: keyword, pg: page });
      var rooms = [];
      var i;
      for (i = 0; i < items.length && rooms.length < pageSize; i += 1) {
        var model = toLiveModel(items[i]);
        if (model) rooms.push(model);
      }
      return rooms;
    },

    async resolveShare(payload) {
      var p = asObject(payload);
      var raw = firstNonEmpty([p.shareCode, p.shareText, p.text, p.url]);
      if (!raw) {
        raiseError("INVALID_ARGS", "缺少分享链接或影片 ID", { field: "shareCode" });
      }
      var text = asString(raw).trim();
      var vodId = "";
      if (/^\d{1,12}$/.test(text)) {
        vodId = text;
      } else {
        var urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
        if (!urlMatch) return null;
        var parsed = parseShareUrl(urlMatch[0]);
        if (!parsed) return null;
        vodId = parsed.vodId;
      }
      if (!vodId) return null;
      var item = await fetchVodDetail(vodId);
      if (!item) return null;
      return toLiveModel(item);
    },

    async getDanmaku() {
      return { args: {}, headers: null };
    }
  };

  globalThis.LiveParsePlugin = plugin;
})();
