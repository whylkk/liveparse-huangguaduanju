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
  // 播放域名互为镜像：同一路径在不同域上可用性不同，一域 404 时换域常能命中
  var MEDIA_HOSTS = [
    "svip.xgplay17.com",
    "svip.xgplay20.com",
    "svip.xgplay4.com",
    "svip.xgplay3.com"
  ];

  // 前端播放域 → 回源镜像域。实测：前端域对 avformat 类请求返回 503 / 无 UA 403，
  // 镜像域直接 200 且不需要 UA、不跳转，交给播放器最稳。
  var MIRROR_MAP = {
    "svip.xgplay17.com": "svip17.dibgrt.com",
    "svip.xgplay20.com": "svip20.dibgrt.com",
    "svip.xgplay4.com": "xgplay4.dibgrt.com",
    "svip.xgplay3.com": "xgplay3.dibgrt.com"
  };
  var CLASS_CACHE = null;
  var MERGED_CACHE = {};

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

  function httpRequest(url, extraHeaders, timeoutSeconds) {
    var host = globalThis.Host;
    if (!host || !host.http || typeof host.http.request !== "function") {
      raiseError("UNSUPPORTED", "宿主缺少网络请求能力", { api: "http" });
    }
    var headers = { "User-Agent": DEFAULT_UA, Accept: "*/*" };
    var keys = Object.keys(extraHeaders || {});
    var i;
    for (i = 0; i < keys.length; i += 1) headers[keys[i]] = extraHeaders[keys[i]];
    return host.http.request({
      platformId: PLUGIN_ID,
      authMode: "none",
      request: {
        url: url,
        method: "GET",
        headers: headers,
        timeout: timeoutSeconds || 12
      }
    });
  }

  function statusOf(resp) {
    var rawStatus = resp ? resp.status : 0;
    if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) return rawStatus;
    if (typeof rawStatus === "string" && /^\d+$/.test(rawStatus)) return Number(rawStatus);
    if (resp && typeof resp.statusCode === "number") return resp.statusCode;
    return 0;
  }

  function bodyOf(resp) {
    var text = "";
    if (resp) {
      text = asString(resp.bodyText);
      if (!text) text = asString(resp.body);
    }
    return text;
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
    var resp;
    try {
      resp = await httpRequest(apiUrl(params), { Accept: "application/json, text/plain, */*" }, 15);
    } catch (err) {
      var msg = asString(err && err.message ? err.message : err);
      if (/timeout|timed?\s*out|time out/i.test(msg)) {
        raiseError("TIMEOUT", "接口请求超时，请稍后重试", { api: apiName });
      }
      raiseError("NETWORK", "无法连接西瓜资源接口，请检查网络后重试", { api: apiName });
    }

    var status = statusOf(resp);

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

    var payload = looseJsonParse(bodyOf(resp), apiName);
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

  // ---------- 分类树 ----------

  function buildClassTree(classList) {
    var tree = { list: [], byId: {}, children: {}, parents: [] };
    if (!Array.isArray(classList)) return tree;
    var i;
    for (i = 0; i < classList.length; i += 1) {
      var node = asObject(classList[i]);
      var id = asString(node.type_id).trim();
      var pid = asString(node.type_pid).trim();
      var name = asString(node.type_name).trim();
      if (!id || !name) continue;
      var rec = { id: id, pid: pid, name: name };
      tree.list.push(rec);
      tree.byId[id] = rec;
      if (pid && pid !== "0") {
        if (!tree.children[pid]) tree.children[pid] = [];
        tree.children[pid].push(rec);
      } else {
        tree.parents.push(rec);
      }
    }
    return tree;
  }

  async function loadClassTree() {
    if (CLASS_CACHE) return CLASS_CACHE;
    var payload = await requestApi("vod_categories", { ac: "list", pg: 1 });
    CLASS_CACHE = buildClassTree(asObject(payload)["class"]);
    return CLASS_CACHE;
  }

  // ---------- 数据映射 ----------

  function pickDisplayName(item) {
    return firstNonEmpty([
      item.vod_actor,
      item.vod_director,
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

  // 分集串：`名称$地址#名称$地址`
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
      out.push({ title: name, url: url });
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

  function splitPlayLines(item) {
    var data = asObject(item);
    var froms = asString(data.vod_play_from).split("$$$");
    var groups = asString(data.vod_play_url).split("$$$");
    var lines = [];
    var i;
    for (i = 0; i < groups.length; i += 1) {
      lines.push({
        label: asString(froms[i]).trim(),
        name: lineLabel(froms[i], i),
        episodes: parseEpisodeEntries(groups[i])
      });
    }
    return lines;
  }

  // 合并「直链线路」与「网页线路」：episodes[i] = { title, direct, page }
  function buildEpisodeList(item) {
    var lines = splitPlayLines(item);
    var directLine = null;
    var pageLine = null;
    var i;
    for (i = 0; i < lines.length; i += 1) {
      var isDirect = /xiguam3u8$/i.test(lines[i].label);
      var isPage = !isDirect && /xigua$/i.test(lines[i].label);
      if (isDirect && (!directLine || lines[i].episodes.length > directLine.episodes.length)) {
        directLine = lines[i];
      }
      if (isPage && (!pageLine || lines[i].episodes.length > pageLine.episodes.length)) {
        pageLine = lines[i];
      }
    }
    if (!directLine && !pageLine) {
      for (i = 0; i < lines.length; i += 1) {
        var playable = [];
        var eps = lines[i].episodes;
        var j;
        for (j = 0; j < eps.length; j += 1) {
          if (PLAYABLE_RE.test(eps[j].url)) playable.push(eps[j]);
        }
        if (playable.length) {
          directLine = { label: lines[i].label, name: lines[i].name, episodes: playable };
          break;
        }
      }
    }

    var total = Math.max(
      directLine ? directLine.episodes.length : 0,
      pageLine ? pageLine.episodes.length : 0
    );
    var out = [];
    var k;
    for (k = 0; k < total; k += 1) {
      var directEp = directLine && directLine.episodes[k] ? directLine.episodes[k] : null;
      var pageEp = pageLine && pageLine.episodes[k] ? pageLine.episodes[k] : null;
      var title = (directEp && directEp.title) || (pageEp && pageEp.title) || "第" + (k + 1) + "集";
      var direct = directEp && PLAYABLE_RE.test(directEp.url) ? directEp.url : "";
      var page = "";
      if (pageEp && pageEp.url) {
        page = pageEp.url;
      } else if (directEp && directEp.url && !direct) {
        page = directEp.url;
      }
      if (!direct && !page) continue;
      out.push({ title: title, direct: direct, page: page });
    }
    return out;
  }

  // 集名归一化：第01集 → 第1集；纯数字 01 → 第1集
  function normalizeEpisodeTitle(rawTitle, index) {
    var t = asString(rawTitle).trim();
    if (!t) return "第" + (index + 1) + "集";
    var m = t.match(/^第\s*0*(\d+)\s*([集期话])$/);
    if (m) return "第" + m[1] + m[2];
    m = t.match(/^0*(\d+)$/);
    if (m) return "第" + m[1] + "集";
    return t;
  }

  function episodeIndexOf(payload, episodes) {
    var p = asObject(payload);
    var qn = positiveInt(p.qn, 0, 100000);
    if (qn >= 1 && qn <= episodes.length) return qn - 1;
    var title = asString(p.title).trim();
    if (title) {
      var i;
      for (i = 0; i < episodes.length; i += 1) {
        if (episodes[i].title === title) return i;
      }
      var m = title.match(/(\d+)/);
      if (m) {
        var n = Number(m[1]);
        if (Number.isSafeInteger(n) && n >= 1 && n <= episodes.length) return n - 1;
      }
    }
    return 0;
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

  // ---------- 播放地址解析（含镜像域重试） ----------

  function hostOf(url) {
    var m = asString(url).match(/^(https?):\/\/([^/]+)/i);
    return m ? m[2].toLowerCase() : "";
  }

  function withHost(url, hostName) {
    var raw = asString(url);
    if (!hostName || !raw) return "";
    return raw.replace(/^https?:\/\/[^/]+/i, "https://" + hostName);
  }

  function mirrorHostOf(hostName) {
    if (!hostName) return "";
    if (MIRROR_MAP[hostName]) return MIRROR_MAP[hostName];
    var m = hostName.match(/^(?:svip\.)?xgplay(\d{1,2})\.com$/);
    if (!m) return "";
    if (m[1] === "3" || m[1] === "4") return "xgplay" + m[1] + ".dibgrt.com";
    return "svip" + m[1] + ".dibgrt.com";
  }

  function mirrorUrlOf(url) {
    var hostName = hostOf(url);
    if (!hostName) return "";
    var mirror = mirrorHostOf(hostName);
    if (!mirror || mirror === hostName) return "";
    return withHost(url, mirror);
  }

  // true=确认可播, false=确认不可播, null=无法判断（多为重定向）
  async function probePlayable(url) {
    var resp;
    try {
      resp = await httpRequest(url, {}, 10);
    } catch (err) {
      return null;
    }
    var status = statusOf(resp);
    if (status === 403 || status === 404 || status === 410) return false;
    if (status >= 200 && status < 300) {
      var text = bodyOf(resp);
      if (text && text.indexOf("#EXTM3U") >= 0) return true;
      if (text && /<html/i.test(text)) return false;
      return null;
    }
    return null;
  }

  // 从网页播放页提取签名播放地址
  async function resolveFromPage(pageUrl) {
    if (!pageUrl) return "";
    var hostName = hostOf(pageUrl);
    var resp;
    try {
      resp = await httpRequest(pageUrl, { Referer: "https://" + hostName + "/" }, 10);
    } catch (err) {
      return "";
    }
    var status = statusOf(resp);
    if (status < 200 || status >= 300) return "";
    var html = bodyOf(resp);
    if (!html) return "";
    var m = html.match(/const\s+url\s*=\s*"([^"]+\.m3u8[^"]*)"/i);
    if (!m) m = html.match(/"([^"]*\/[^"]*\.m3u8[^"]*)"/i);
    if (!m) return "";
    var path = asString(m[1]).replace(/\\\//g, "/");
    if (/^https?:\/\//i.test(path)) return path;
    if (path.charAt(0) !== "/") path = "/" + path;
    return "https://" + hostName + path;
  }

  async function resolveEpisodeUrl(episode) {
    var direct = episode && episode.direct ? episode.direct : "";
    var page = episode && episode.page ? episode.page : "";
    var soft = "";
    var i;

    if (direct) {
      var directMirror = mirrorUrlOf(direct);
      if (directMirror) {
        var okMirror = await probePlayable(directMirror);
        if (okMirror === true) return directMirror;
        // 镜像域明确 404/403：这一集确实没片，直接走网页线路兜底
      } else {
        // 未知域：退回原来的「多前端域互试」
        var hostName = hostOf(direct);
        var candidates = [direct];
        for (i = 0; i < MEDIA_HOSTS.length; i += 1) {
          if (MEDIA_HOSTS[i] !== hostName) candidates.push(withHost(direct, MEDIA_HOSTS[i]));
        }
        for (i = 0; i < candidates.length; i += 1) {
          var ok = await probePlayable(candidates[i]);
          if (ok === true) return candidates[i];
          if (ok === null && !soft) soft = candidates[i];
        }
      }
    }

    if (page) {
      var signed = await resolveFromPage(page);
      if (signed) {
        var signedMirror = mirrorUrlOf(signed);
        if (signedMirror) {
          var okSignedMirror = await probePlayable(signedMirror);
          if (okSignedMirror === true) return signedMirror;
        }
        var okSigned = await probePlayable(signed);
        if (okSigned === true) return signed;
        if (okSigned === null && !soft) soft = signed;
      }
    }

    // 无法确认的地址（多为 302/限流）交给播放器试一次
    if (soft) return soft;
    return "";
  }

  // ---------- 列表分页 ----------

  function pageRange(page, pageSize) {
    var startIndex = (page - 1) * pageSize;
    var firstApiPage = Math.floor(startIndex / API_PAGE_SIZE) + 1;
    var lastApiPage = Math.floor((startIndex + pageSize - 1) / API_PAGE_SIZE) + 1;
    if (lastApiPage - firstApiPage > 3) lastApiPage = firstApiPage + 3;
    return {
      first: firstApiPage,
      last: lastApiPage,
      offset: startIndex - (firstApiPage - 1) * API_PAGE_SIZE
    };
  }

  async function fetchRoomsByType(typeId, page, pageSize) {
    var range = pageRange(page, pageSize);
    var collected = [];
    var apiPage;
    for (apiPage = range.first; apiPage <= range.last; apiPage += 1) {
      var params = { ac: "videolist", pg: apiPage };
      if (typeId) params.t = typeId;
      var items = await fetchVodList(params);
      if (!items.length) break;
      var i;
      for (i = 0; i < items.length; i += 1) collected.push(items[i]);
      if (items.length < API_PAGE_SIZE) break;
    }
    var rooms = [];
    var idx;
    for (idx = range.offset; idx < collected.length && rooms.length < pageSize; idx += 1) {
      var model = toLiveModel(collected[idx]);
      if (model) rooms.push(model);
    }
    return rooms;
  }

  function timeOf(item) {
    var data = asObject(item);
    var add = Number(data.vod_time_add);
    if (Number.isFinite(add) && add > 0) return add;
    var text = asString(data.vod_time).replace(/[-: ]/g, "");
    var num = Number(text);
    return Number.isFinite(num) ? num : 0;
  }

  // 父分类（电影片/连续剧/综艺片/动漫片）没有直属影片，需要按子分类聚合
  async function fetchRoomsByChildren(kids, page, pageSize) {
    var cacheKey = "k:" + pageSize + ":" + (kids.length ? kids[0].id : "0") + ":" + kids.length;
    var state = MERGED_CACHE[cacheKey];
    if (!state) {
      state = { rows: [], seen: {}, pagesFetched: 0, exhausted: false };
      MERGED_CACHE[cacheKey] = state;
    }
    var need = page * pageSize;
    var guard = 0;
    while (state.rows.length < need && !state.exhausted && guard < 4) {
      guard += 1;
      state.pagesFetched += 1;
      var pg = state.pagesFetched;
      var tasks = [];
      var i;
      for (i = 0; i < kids.length; i += 1) {
        tasks.push(fetchVodList({ ac: "videolist", pg: pg, t: kids[i].id }));
      }
      var results = await Promise.all(tasks);
      var any = false;
      var k;
      for (k = 0; k < results.length; k += 1) {
        var list = results[k];
        var j;
        for (j = 0; j < list.length; j += 1) {
          var item = list[j];
          var id = asString(asObject(item).vod_id).trim();
          if (!id || state.seen[id]) continue;
          state.seen[id] = true;
          state.rows.push(item);
          any = true;
        }
      }
      if (!any) state.exhausted = true;
    }
    state.rows.sort(function (a, b) {
      return timeOf(b) - timeOf(a);
    });
    var rooms = [];
    var start = (page - 1) * pageSize;
    var idx;
    for (idx = start; idx < state.rows.length && rooms.length < pageSize; idx += 1) {
      var model = toLiveModel(state.rows[idx]);
      if (model) rooms.push(model);
    }
    return rooms;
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
      var tree = await loadClassTree();
      var groups = [
        {
          id: "latest",
          title: "最新更新",
          icon: "",
          biz: "",
          subList: [{ id: "0", parentId: "latest", title: "全部最新", icon: "", biz: "" }]
        }
      ];
      var i;
      for (i = 0; i < tree.parents.length; i += 1) {
        var parent = tree.parents[i];
        var subs = [{ id: parent.id, parentId: parent.id, title: "全部", icon: "", biz: "" }];
        var kids = tree.children[parent.id] || [];
        var k;
        for (k = 0; k < kids.length; k += 1) {
          subs.push({ id: kids[k].id, parentId: parent.id, title: kids[k].name, icon: "", biz: "" });
        }
        groups.push({ id: parent.id, title: parent.name, icon: "", biz: "", subList: subs });
      }
      return groups;
    },

    async getRooms(payload) {
      var p = asObject(payload);
      var cateId = asString(p.id).trim();
      var page = positiveInt(p.page, 1, 1000);
      var pageSize = positiveInt(p.pageSize, 20, 50);

      if (!cateId || cateId === "0" || cateId === "latest" || cateId === "all" || !/^\d+$/.test(cateId)) {
        return await fetchRoomsByType("", page, pageSize);
      }

      var tree = await loadClassTree();
      var kids = tree.children[cateId];
      if (kids && kids.length) {
        return await fetchRoomsByChildren(kids, page, pageSize);
      }
      return await fetchRoomsByType(cateId, page, pageSize);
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
      var episodes = buildEpisodeList(item);
      if (!episodes.length) {
        raiseError("UNSUPPORTED", "该片源没有可解析的播放地址", {
          api: "vod_playback",
          vodId: asString(roomId),
          playFrom: truncate(asObject(item).vod_play_from, 40)
        });
      }
      var qualitys = [];
      var i;
      for (i = 0; i < episodes.length; i += 1) {
        var ep = episodes[i];
        var rawUrl = ep.direct || "";
        // 全部集都直接改写到回源镜像域（免 UA、不跳转），点任意一集都不会撞上 503
        var url = mirrorUrlOf(rawUrl) || rawUrl;
        qualitys.push({
          roomId: asString(asObject(item).vod_id),
          title: normalizeEpisodeTitle(ep.title, i),
          qn: i + 1,
          url: url,
          liveCodeType: /\.mp4(\?|#|$)/i.test(url) ? "mp4" : "m3u8",
          liveType: LIVE_TYPE,
          userAgent: DEFAULT_UA,
          headers: {},
          playbackHints: { selectionBehavior: "refreshOnSelect", isLive: false, streamFormat: /[.]mp4(\?|#|$)/i.test(url) ? "mp4" : "hlsVod" }
        });
      }
      // 默认集（第 1 集）当场校验，避免用户点「立即播放」直接撞上 404 的失效地址
      var firstUrl = await resolveEpisodeUrl(episodes[0]);
      if (firstUrl) qualitys[0].url = firstUrl;
      return [{ cdn: "西瓜M3U8", qualitys: qualitys }];
    },

    async refreshPlayback(payload) {
      var p = asObject(payload);
      var roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少影片 ID 参数", { field: "roomId" });
      }
      var item = await fetchVodDetail(roomId);
      if (!item) {
        raiseError("NOT_FOUND", "未找到该影片资源", { api: "vod_refresh", vodId: asString(roomId) });
      }
      var episodes = buildEpisodeList(item);
      if (!episodes.length) {
        raiseError("UNSUPPORTED", "该片源没有可解析的播放地址", { api: "vod_refresh" });
      }
      var index = episodeIndexOf(p, episodes);
      var ep = episodes[index];
      var url = await resolveEpisodeUrl(ep);
      if (!url) {
        raiseError("UPSTREAM", "这一集暂时拿不到可播放地址，换一集试试", {
          api: "vod_refresh",
          vodId: asString(roomId),
          episode: String(index + 1)
        });
      }
      return [
        {
          cdn: "西瓜M3U8",
          qualitys: [
            {
              roomId: asString(asObject(item).vod_id),
              title: normalizeEpisodeTitle(ep.title, index),
              qn: index + 1,
              url: url,
              liveCodeType: /\.mp4(\?|#|$)/i.test(url) ? "mp4" : "m3u8",
              liveType: LIVE_TYPE,
              userAgent: DEFAULT_UA,
              headers: {},
              playbackHints: { selectionBehavior: "refreshOnSelect", isLive: false, streamFormat: /[.]mp4(\?|#|$)/i.test(url) ? "mp4" : "hlsVod" }
            }
          ]
        }
      ];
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
