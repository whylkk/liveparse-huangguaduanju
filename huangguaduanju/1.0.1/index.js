(function () {
  "use strict";

  const PLUGIN_ID = "huangguaduanju";
  const LIVE_TYPE = "custom_huangguaduanju";
  const DEFAULT_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const API_BASES = [
    "https://hgdjc44.cc",
    "https://hgaihub.com"
  ];
  const SITE_REFERER = "https://hgaihub.com/";
  const ALLOWED_SHARE_HOSTS = {
    "hgdju.com": true,
    "www.hgdju.com": true,
    "hgaihub.com": true,
    "www.hgaihub.com": true,
    "hgdjc44.cc": true,
    "huangguoai.com": true,
    "www.huangguoai.com": true
  };

  const CATEGORIES = [
    {
      id: "hot",
      title: "热播榜",
      icon: "",
      biz: "rank",
      subList: [
        { id: "hot", parentId: "hot", title: "热播榜", icon: "", biz: "rank" },
        { id: "recommend", parentId: "hot", title: "推荐榜", icon: "", biz: "rank" },
        { id: "potential", parentId: "hot", title: "潜力榜", icon: "", biz: "rank" }
      ]
    },
    {
      id: "cate",
      title: "分类",
      icon: "",
      biz: "category",
      subList: [
        { id: "all", parentId: "cate", title: "全部", icon: "", biz: "category" },
        { id: "ai-duanju", parentId: "cate", title: "AI短剧", icon: "", biz: "category" },
        { id: "ai-manju", parentId: "cate", title: "AI漫剧", icon: "", biz: "category" },
        { id: "ai-huanlian", parentId: "cate", title: "AI换脸", icon: "", biz: "category" },
        { id: "ai-mogai", parentId: "cate", title: "AI魔改", icon: "", biz: "category" }
      ]
    }
  ];

  function asObject(value) {
    return value && typeof value === "object" ? value : {};
  }

  function asString(value) {
    if (typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return "";
  }

  function firstNonEmpty(list) {
    for (let i = 0; i < list.length; i += 1) {
      const s = asString(list[i]).trim();
      if (s) return s;
    }
    return "";
  }

  function positiveInt(value, fallback, maxVal) {
    let n = fallback;
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
      n = value;
    } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      if (Number.isSafeInteger(parsed) && parsed > 0) n = parsed;
    }
    return maxVal && n > maxVal ? maxVal : n;
  }

  function sanitizeContext(context) {
    const out = {};
    if (!context || typeof context !== "object") return out;
    const secretRe = /cookie|token|authorization|secret|qrcode|captcha|verifycode/i;
    const keys = Object.keys(context);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (secretRe.test(key)) continue;
      const val = context[key];
      if (val === null || typeof val === "undefined") continue;
      const str = typeof val === "string" ? val : String(val);
      if (str !== "") out[key] = str;
    }
    return out;
  }

  function raiseError(code, message, context) {
    const errCode = asString(code).trim() || "UNKNOWN";
    const errMsg = asString(message);
    const ctx = sanitizeContext(context);
    const host = globalThis.Host;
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
    const raw = asString(rawUrl).trim();
    if (!raw) return "";
    if (raw.indexOf("//") === 0) return "https:" + raw;
    if (raw.indexOf("http://") === 0) return "https://" + raw.slice(7);
    if (raw.indexOf("https://") === 0) return raw;
    return "";
  }

  function stripUserAgentHeader(headers) {
    const out = {};
    if (!headers || typeof headers !== "object") return out;
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (/^user-agent$/i.test(k)) continue;
      out[k] = headers[k];
    }
    return out;
  }

  function encodeQuery(params) {
    const parts = [];
    const keys = Object.keys(params || {});
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = params[k];
      if (v === null || typeof v === "undefined" || v === "") continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
    }
    return parts.join("&");
  }

  async function httpJson(path, options) {
    const opts = asObject(options);
    const method = asString(opts.method || "GET").toUpperCase();
    const query = opts.query || {};
    const body = opts.body;
    let lastErr = null;
    const host = globalThis.Host;
    if (!host || !host.http || typeof host.http.request !== "function") {
      raiseError("UNSUPPORTED", "当前环境不支持网络请求", { api: "http" });
    }

    for (let bi = 0; bi < API_BASES.length; bi += 1) {
      const base = API_BASES[bi];
      const qs = encodeQuery(query);
      const url = base + path + (qs ? (path.indexOf("?") >= 0 ? "&" : "?") + qs : "");
      try {
        const reqHeaders = {
          "User-Agent": DEFAULT_UA,
          Accept: "application/json",
          Referer: SITE_REFERER,
          Origin: "https://hgaihub.com"
        };
        if (method === "POST" || method === "PUT") {
          reqHeaders["Content-Type"] = "application/json";
        }
        const resp = await host.http.request({
          platformId: PLUGIN_ID,
          authMode: "none",
          request: {
            url: url,
            method: method,
            headers: reqHeaders,
            body: body ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined
          }
        });
        const status =
          resp && typeof resp.status === "number"
            ? resp.status
            : resp && typeof resp.statusCode === "number"
              ? resp.statusCode
              : 0;
        const text = asString(
          resp && (resp.bodyText || resp.body || resp.text || resp.data)
        );
        if (status === 0) {
          lastErr = { code: "NETWORK", message: "网络请求失败", context: { api: path, base: base } };
          continue;
        }
        if (status === 429) {
          raiseError("RATE_LIMITED", "请求过于频繁，请稍后再试", {
            api: path,
            httpStatus: String(status)
          });
        }
        if (status === 403 || status === 401) {
          raiseError("BLOCKED", "接口访问被拦截，请稍后再试", {
            api: path,
            httpStatus: String(status)
          });
        }
        if (status < 200 || status >= 300) {
          lastErr = {
            code: "UPSTREAM",
            message: "上游接口返回异常",
            context: { api: path, httpStatus: String(status), base: base }
          };
          continue;
        }
        let parsed = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch (e) {
          raiseError("PARSE", "接口返回无法解析", {
            api: path,
            httpStatus: String(status)
          });
        }
        if (!parsed || typeof parsed !== "object") {
          raiseError("INVALID_RESPONSE", "接口返回结构异常", { api: path });
        }
        if (parsed.status === 0) {
          const msg = asString(parsed.msg) || "上游业务失败";
          raiseError("UPSTREAM", msg, { api: path, upstreamMsg: msg });
        }
        return parsed.data !== undefined ? parsed.data : parsed;
      } catch (e) {
        const msg = asString(e && e.message);
        if (msg.indexOf("LP_PLUGIN_ERROR:") === 0) throw e;
        lastErr = {
          code: "NETWORK",
          message: "网络请求异常",
          context: { api: path, base: base, detail: msg.slice(0, 120) }
        };
      }
    }
    if (lastErr) {
      raiseError(lastErr.code, lastErr.message, lastErr.context);
    }
    raiseError("NETWORK", "所有接口节点均不可用", { api: path });
  }

  function mapVideoToLiveModel(item) {
    const it = asObject(item);
    const id = asString(it.id || it.video_id);
    const title = asString(it.title) || "未命名短剧";
    const cover = normalizeHttpsUrl(it.cover);
    const author = asObject(it.author);
    const authorName = firstNonEmpty([author.name, author.nickname, "黄瓜短剧"]);
    const epCount = positiveInt(it.episode_count, 0, 9999);
    const hot = asString(it.hot || it.like_count || "0");
    const liveState = "2";
    return {
      userName: authorName,
      roomTitle: title + (epCount > 0 ? " · 更新至" + epCount + "集" : ""),
      roomCover: cover,
      userHeadImg: cover,
      liveType: LIVE_TYPE,
      liveState: liveState,
      userId: id,
      roomId: id,
      liveWatchedCount: hot,
      biz: ""
    };
  }

  function extractRoomIdFromShare(shareCode) {
    const raw = asString(shareCode).trim();
    if (!raw) return "";

    if (/^\d{1,10}$/.test(raw)) return raw;

    const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
    if (!urlMatch) return "";

    const url = urlMatch[0].replace(/[),.;]+$/, "");
    if (/^(javascript|data|file|blob):/i.test(url)) return "";
    if (url.indexOf("@") >= 0 || url.indexOf("\\") >= 0) return "";

    const hostMatch = url.match(/^https?:\/\/([^\/:?#]+)/i);
    if (!hostMatch) return "";
    const host = hostMatch[1].toLowerCase();
    if (host.indexOf(":") >= 0) {
      const portPart = host.split(":")[1];
      if (portPart && portPart !== "80" && portPart !== "443") return "";
    }
    const hostOnly = host.split(":")[0];
    if (!ALLOWED_SHARE_HOSTS[hostOnly]) return "";

    const pathMatch = url.match(/\/video\/(\d{1,10})(?:\/|$|\?|#)/i);
    if (pathMatch) return pathMatch[1];

    const apiMatch = url.match(/\/api\/videos\/(\d{1,10})(?:\/|$|\?|#)/i);
    if (apiMatch) return apiMatch[1];

    return "";
  }

  async function fetchPlayUrl(videoId, ep) {
    const vid = asString(videoId).trim();
    const epNum = positiveInt(ep, 1, 9999);
    const data = await httpJson("/api/videos/" + encodeURIComponent(vid) + "/play", {
      method: "GET",
      query: { ep: String(epNum) }
    });
    const url = normalizeHttpsUrl(asObject(data).video_url);
    if (!url) {
      raiseError("NOT_FOUND", "未获取到可播放地址", {
        api: "play",
        roomId: vid,
        ep: String(epNum)
      });
    }
    return url;
  }

  async function fetchDetail(videoId) {
    const vid = asString(videoId).trim();
    if (!vid) raiseError("INVALID_ARGS", "缺少视频编号", { field: "roomId" });
    const data = await httpJson("/api/videos/" + encodeURIComponent(vid), { method: "GET" });
    if (!data || !data.id) {
      raiseError("NOT_FOUND", "未找到该短剧", { api: "room_detail", roomId: vid });
    }
    return data;
  }

  const plugin = {
    apiVersion: 1,

    async getCategories() {
      return CATEGORIES;
    },

    async getRooms(payload) {
      const p = asObject(payload);
      const id = asString(p.id).trim() || "all";
      const page = positiveInt(p.page, 1, 200);
      const pageSize = positiveInt(p.pageSize, 20, 50);
      const parentId = asString(p.parentId).trim();
      const biz = asString(p.biz).trim();

      let items = [];
      try {
        if (biz === "rank" || parentId === "hot" || id === "hot" || id === "recommend" || id === "potential") {
          const rankType = id === "recommend" || id === "potential" ? id : "hot";
          const data = await httpJson("/api/ranks/" + encodeURIComponent(rankType), {
            method: "GET"
          });
          items = (data && data.items) || [];
        } else if (id === "all" || id === "cate") {
          const data = await httpJson("/api/videos", {
            method: "GET",
            query: { page: String(page), size: String(pageSize) }
          });
          items = (data && data.items) || [];
        } else {
          const data = await httpJson(
            "/api/videos/category/" + encodeURIComponent(id),
            {
              method: "GET",
              query: { page: String(page), size: String(pageSize) }
            }
          );
          items = (data && data.items) || [];
        }
      } catch (e) {
        const msg = asString(e && e.message);
        if (msg.indexOf("LP_PLUGIN_ERROR:") === 0) throw e;
        raiseError("NETWORK", "获取列表失败", { api: "rooms", detail: msg.slice(0, 80) });
      }

      const out = [];
      for (let i = 0; i < items.length; i += 1) {
        try {
          out.push(mapVideoToLiveModel(items[i]));
        } catch (e) {
          // skip bad item
        }
      }
      return out;
    },

    async getRoomDetail(payload) {
      const p = asObject(payload);
      const roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少房间号参数", { field: "roomId" });
      }
      const detail = await fetchDetail(roomId);
      return mapVideoToLiveModel(detail);
    },

    async getPlayback(payload) {
      const p = asObject(payload);
      const roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少房间号参数", { field: "roomId" });
      }

      const detail = await fetchDetail(roomId);
      const episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
      const epCount = episodes.length > 0
        ? episodes.length
        : positiveInt(detail.episode_count, 1, 9999);

      let defaultEp = 1;
      if (episodes.length > 0) {
        for (let i = 0; i < episodes.length; i += 1) {
          const ep = asObject(episodes[i]);
          const num = positiveInt(ep.ep_num, 0, 9999);
          if (num > 0 && (ep.status === 1 || ep.status === "1" || typeof ep.status === "undefined")) {
            defaultEp = num;
            break;
          }
        }
      }

      const playUrl = await fetchPlayUrl(roomId, defaultEp);
      const qualitys = [];

      if (episodes.length > 0) {
        for (let i = 0; i < episodes.length; i += 1) {
          const ep = asObject(episodes[i]);
          const num = positiveInt(ep.ep_num, i + 1, 9999);
          const title = asString(ep.title) || ("第" + num + "集");
          const isDefault = num === defaultEp;
          qualitys.push({
            roomId: roomId,
            title: title,
            qn: num,
            url: isDefault ? playUrl : "",
            liveCodeType: "m3u8",
            liveType: LIVE_TYPE,
            userAgent: DEFAULT_UA,
            headers: stripUserAgentHeader({
              Referer: SITE_REFERER
            }),
            playbackHints: {
              selectionBehavior: "refreshOnSelect",
              isLive: false
            }
          });
        }
      } else {
        for (let n = 1; n <= epCount; n += 1) {
          const isDefault = n === defaultEp;
          qualitys.push({
            roomId: roomId,
            title: "第" + n + "集",
            qn: n,
            url: isDefault ? playUrl : "",
            liveCodeType: "m3u8",
            liveType: LIVE_TYPE,
            userAgent: DEFAULT_UA,
            headers: stripUserAgentHeader({
              Referer: SITE_REFERER
            }),
            playbackHints: {
              selectionBehavior: "refreshOnSelect",
              isLive: false
            }
          });
        }
      }

      if (qualitys.length === 0) {
        qualitys.push({
          roomId: roomId,
          title: "第1集",
          qn: 1,
          url: playUrl,
          liveCodeType: "m3u8",
          liveType: LIVE_TYPE,
          userAgent: DEFAULT_UA,
          headers: stripUserAgentHeader({
            Referer: SITE_REFERER
          })
        });
      }

      return [
        {
          cdn: "主线路",
          qualitys: qualitys
        }
      ];
    },

    async refreshPlayback(payload) {
      const p = asObject(payload);
      const roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少房间号参数", { field: "roomId" });
      }
      const qn = positiveInt(p.qn, 0, 9999);
      const title = asString(p.title);
      let ep = qn;
      if (!ep && title) {
        const m = title.match(/(\d+)/);
        if (m) ep = positiveInt(m[1], 1, 9999);
      }
      if (!ep) ep = 1;

      const playUrl = await fetchPlayUrl(roomId, ep);
      return [
        {
          cdn: "主线路",
          qualitys: [
            {
              roomId: roomId,
              title: title || ("第" + ep + "集"),
              qn: ep,
              url: playUrl,
              liveCodeType: "m3u8",
              liveType: LIVE_TYPE,
              userAgent: DEFAULT_UA,
              headers: stripUserAgentHeader({
                Referer: SITE_REFERER
              }),
              playbackHints: {
                selectionBehavior: "refreshOnSelect",
                isLive: false
              }
            }
          ]
        }
      ];
    },

    async getLiveState(payload) {
      const p = asObject(payload);
      const roomId = firstNonEmpty([p.roomId, p.userId, p.id]);
      if (!roomId) {
        raiseError("INVALID_ARGS", "缺少房间号参数", { field: "roomId" });
      }
      try {
        await fetchDetail(roomId);
        return { liveState: "2" };
      } catch (e) {
        const msg = asString(e && e.message);
        if (msg.indexOf("LP_PLUGIN_ERROR:") === 0) {
          throw e;
        }
        return { liveState: "3" };
      }
    },

    async search(payload) {
      const p = asObject(payload);
      const keyword = asString(p.keyword).trim();
      if (!keyword) return [];
      const page = positiveInt(p.page, 1, 100);
      const pageSize = positiveInt(p.pageSize, 20, 50);

      const data = await httpJson("/api/search", {
        method: "GET",
        query: { q: keyword, page: String(page), size: String(pageSize) }
      });
      const items = (data && data.items) || [];
      const out = [];
      for (let i = 0; i < items.length; i += 1) {
        try {
          out.push(mapVideoToLiveModel(items[i]));
        } catch (e) {
          // skip
        }
      }
      return out;
    },

    async resolveShare(payload) {
      const p = asObject(payload);
      const shareCode = asString(p.shareCode).trim();
      if (!shareCode) {
        raiseError("INVALID_ARGS", "缺少分享内容", { field: "shareCode" });
      }
      const roomId = extractRoomIdFromShare(shareCode);
      if (!roomId) return null;
      try {
        const detail = await fetchDetail(roomId);
        return mapVideoToLiveModel(detail);
      } catch (e) {
        const msg = asString(e && e.message);
        if (msg.indexOf("LP_PLUGIN_ERROR:") === 0) {
          return null;
        }
        return null;
      }
    },

    async getDanmaku() {
      return { args: {}, headers: null };
    }
  };

  globalThis.LiveParsePlugin = plugin;
})();
