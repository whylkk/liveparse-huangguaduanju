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
      if (!PLAYABLE_RE.test(url)) continue;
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

  function buildPlayLines(item) {
    var data = asObject(item);
    var froms = asString(data.vod_play_from).split("$$$");
    var groups = asString(data.vod_play_url).split("$$$");
    var lines = [];
    var i;
    for (i = 0; i < groups.length; i += 1) {
      var episodes = parseEpisodeEntries(groups[i]);
      if (!episodes.length) continue;
      var qualitys = [];
      var seen = {};
      var j;
      for (j = 0; j < episodes.length; j += 1) {
        var ep = episodes[j];
        if (seen[ep.url]) continue;
        seen[ep.url] = true;
        qualitys.push({
          roomId: asString(data.vod_id),
          title: ep.title || "片段" + (j + 1),
          qn: Math.max(1, 10000 - j),
          url: ep.url,
          liveCodeType: /\.mp4(\?|#|$)/i.test(ep.url) ? "mp4" : "m3u8",
          liveType: LIVE_TYPE,
          userAgent: DEFAULT_UA,
          headers: {}
        });
      }
      if (!qualitys.length) continue;
      lines.push({ cdn: lineLabel(froms[i], lines.length), qualitys: qualitys });
    }
    return lines;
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
        raiseError("UNSUPPORTED", "该片源仅提供网页播放页，暂不支持直接播放", {
          api: "vod_playback",
          vodId: asString(roomId),
          playFrom: truncate(asObject(item).vod_play_from, 40)
        });
      }
      return lines;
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
