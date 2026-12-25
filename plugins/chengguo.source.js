export const meta = {
  id: 'chengguo.source',
  name: '橙果短剧',
  version: '1.0.5',
  protocol: 1,
  kind: 'source',
  description: '橙果短剧（chengguodj.com）：首页分区、五个频道分页、搜索、详情与 HLS 直连；接口走 AES+签名，插件内自解。',
  mature: true,
  linkDomains: ['chengguodj.com', 'www.chengguodj.com', 'api2.chengguodj.com', 'hls.ohjzmm.cn', 'pic.gyezbp.cn', 'pic.mmgbaa.cn', 'pic.utukdp.cn', 'imgpublic.ycomesc.live'],
  timeouts: { read: 20, playback: 30 },
};

const SITE = 'https://chengguodj.com';
const API = 'https://api2.chengguodj.com';
const PLAIN_PIC_HOST = 'imgpublic.ycomesc.live';

// 上游 WAF 会拦截 okhttp/curl 等工具 UA，需伪装成浏览器
const UA = 'Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.179 Mobile Safari/537.36';

// 站点运行时下发的默认值（bundle 内的 fallback）
const CRYPT_KEY = '2acf7e91e9864673';
const CRYPT_IV = '1c29882d3ddfcfd6';
const SIGN_KEY = '5589d41f92a597d016b037ac37db243d';
const CRYPT_VER = 'v0';

const CHANNELS = [
  { code: 'yuanchuang', name: '橙果原创' },
  { code: 'aiduanju', name: 'AI短剧' },
  { code: 'mogai', name: 'AI魔改' },
  { code: 'manju', name: 'AI漫剧' },
];

const HOME_SECTIONS = [
  { title: '热播榜', path: '/api/v1/dramas?page=1' },
  { title: '橙果原创', path: '/api/v1/channels/yuanchuang?page=1' },
  { title: 'AI短剧', path: '/api/v1/channels/aiduanju?page=1' },
  { title: 'AI魔改', path: '/api/v1/channels/mogai?page=1' },
  { title: 'AI漫剧', path: '/api/v1/channels/manju?page=1' },
];

const DRAMA_RE = /^https?:\/\/(?:www\.)?chengguodj\.com\/(?:drama|play)\/([A-Za-z0-9\-_]+)/i;

const norm = s => (typeof s === 'string' ? s : '');
const trim = s => norm(s).replace(/\s+/g, ' ').trim();
const pageNo = cursor => {
  const n = Number(cursor);
  return Number.isInteger(n) && n > 0 ? n : 1;
};

const CRYPT_PIC_HOSTS = /(?:gyezbp\.cn|mmgbaa\.cn|utukdp\.cn|chengguopic\.|cglive\.)/i;

function plainPic(url, encrypted) {
  const raw = norm(url);
  if (!/^https?:\/\//i.test(raw)) return '';
  // 加密图床只吐 AES 密文，换成同路径的明文图床
  return encrypted || CRYPT_PIC_HOSTS.test(raw)
    ? raw.replace(/^https?:\/\/[^/]+/i, `https://${PLAIN_PIC_HOST}`)
    : raw;
}

export default hg => {
  const utf8 = text => hg.codec.utf8Encode(text);

  function hexOf(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += b < 16 ? `0${b.toString(16)}` : b.toString(16);
    }
    return out;
  }

  function aesEncode(obj) {
    const cipher = hg.crypto.aesEncrypt(
      { mode: 'cbc', key: utf8(CRYPT_KEY), iv: utf8(CRYPT_IV), padding: 'pkcs7' },
      utf8(JSON.stringify(obj)),
    );
    return hg.codec.base64Encode(cipher);
  }

  function aesDecode(text) {
    const data = hg.codec.base64Decode(norm(text).replace(/ /g, '+'));
    return hg.codec.utf8Decode(
      hg.crypto.aesDecrypt({ mode: 'cbc', key: utf8(CRYPT_KEY), iv: utf8(CRYPT_IV), padding: 'pkcs7' }, data),
    );
  }

  // sign = md5(sha256(sorted("k=v"&...) + sign_key))，sha256 取 hex
  function signature(fields) {
    const parts = Object.keys(fields)
      .filter(k => k !== 'sign' && k !== '_ver' && fields[k] !== null && fields[k] !== undefined)
      .sort()
      .map(k => `${k}=${k === 'data' ? String(fields[k]).replace(/ /g, '+') : fields[k]}`);
    const sha = hexOf(hg.crypto.digest('sha256', parts.join('&') + SIGN_KEY));
    return hexOf(hg.crypto.digest('md5', sha));
  }

  async function apiCall(path, body, ctx, jsonBody) {
    const headers = { Accept: 'application/json', Origin: SITE, 'User-Agent': UA };
    let payload;
    if (jsonBody) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body || {});
    } else {
      const fields = {
        _ver: CRYPT_VER,
        data: aesEncode(body || {}),
        timestamp: Math.floor(Date.now() / 1000),
        client: 'ios',
      };
      fields.sign = signature(fields);
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = ['_ver', 'client', 'data', 'sign', 'timestamp']
        .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(fields[k])}`)
        .join('&');
    }

    const res = await hg.http.fetch({
      url: `${API}${path}`,
      method: 'POST',
      headers,
      body: payload,
      signal: ctx.signal,
    });
    let envelope;
    try {
      envelope = JSON.parse(res.data);
    } catch {
      throw new hg.PluginError('UPSTREAM_CHANGED', `接口返回格式已变化（HTTP ${res.status}）`);
    }
    if (!envelope || typeof envelope.data !== 'string') {
      throw new hg.PluginError('UPSTREAM_CHANGED', `接口返回格式已变化（HTTP ${res.status}）`);
    }
    let parsed;
    try {
      parsed = JSON.parse(aesDecode(envelope.data));
    } catch {
      throw new hg.PluginError('UPSTREAM_CHANGED', '接口数据解密失败');
    }
    return parsed;
  }

  async function apiData(path, body, ctx, jsonBody) {
    const parsed = await apiCall(path, body, ctx, jsonBody);
    if (!parsed || parsed.success === false) {
      const message = (parsed && parsed.error && parsed.error.message) || '接口请求失败';
      throw new hg.PluginError('UPSTREAM_ERROR', message);
    }
    return parsed.data || {};
  }

  function coverOf(row) {
    const cover = row && row.cover;
    const url = typeof cover === 'string' ? cover : (cover && cover.url) || '';
    const encrypted = !!(cover && typeof cover === 'object' && cover.encrypted);
    const fallback = typeof cover === 'string' ? row.cover_fallback_url : cover && cover.fallback_url;
    const plain = plainPic(url, encrypted);
    if (plain) return plain;
    const fb = norm(fallback);
    if (!fb) return '';
    return /^https?:\/\//i.test(fb) ? fb : `${SITE}${fb.charAt(0) === '/' ? '' : '/'}${fb}`;
  }

  function itemOf(row) {
    if (!row || !row.slug) return null;
    const item = { id: trim(row.slug), title: trim(row.title), type: 'short' };
    if (!item.title) return null;
    const cover = coverOf(row);
    if (cover) item.cover = cover;
    const intro = trim(row.intro);
    if (intro) item.description = intro.slice(0, 2000);
    const channel = row.channel || row.line;
    if (channel && channel.name) item.badge = trim(channel.name).slice(0, 8);
    const total = Number(row.total_episode_count);
    if (Number.isInteger(total) && total > 0) item.totalEpisodes = total;
    const published = Number(row.published_episode_count);
    if (Number.isInteger(published) && published > 0) item.episodeCount = published;
    const tags = [];
    if (Array.isArray(row.tags)) {
      for (const t of row.tags) {
        const name = trim(typeof t === 'string' ? t : t && t.name);
        if (name && name.length <= 30 && tags.indexOf(name) < 0) tags.push(name);
      }
    }
    if (tags.length) item.tags = tags.slice(0, 20);
    return item;
  }

  function itemsOf(data) {
    const rows = Array.isArray(data.items) ? data.items : Array.isArray(data.dramas) ? data.dramas : [];
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const item = itemOf(row);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  }

  // 自检：用固定向量验证桥的 digest / base64 / AES 与实现是否一致
  function selfTest() {
    const out = [];
    try {
      const enc = hg.crypto.aesEncrypt({ mode: 'cbc', key: utf8(CRYPT_KEY), iv: utf8(CRYPT_IV), padding: 'pkcs7' }, utf8('{}'));
      const dec = hg.codec.utf8Decode(hg.crypto.aesDecrypt({ mode: 'cbc', key: utf8(CRYPT_KEY), iv: utf8(CRYPT_IV), padding: 'pkcs7' }, enc));
      out.push('aes=' + (dec === '{}' ? 'OK' : 'MISMATCH:' + dec));
    } catch (e) { out.push('aes throw: ' + (e && e.message || e)); }
    try {
      const md5 = hexOf(hg.crypto.digest('md5', 'abc'));
      out.push('md5=' + (md5 === '900150983cd24fb0d6963f7d28e17f72' ? 'OK' : md5));
    } catch (e) { out.push('md5 throw: ' + (e && e.message || e)); }
    try {
      const b64 = hg.codec.base64Encode('hello');
      const back = hg.codec.utf8Decode(hg.codec.base64Decode(b64));
      out.push('b64=' + (back === 'hello' ? 'OK' : 'MISMATCH:' + back));
    } catch (e) { out.push('b64 throw: ' + (e && e.message || e)); }
    return out.join(' | ');
  }

  async function probeMedia(url, ctx) {
    try {
      let res = await hg.http.fetch({ url, method: 'HEAD', headers: { 'User-Agent': UA }, signal: ctx.signal });
      if (!res.ok) {
        res = await hg.http.fetch({ url, headers: { 'User-Agent': UA, Range: 'bytes=0-1' }, signal: ctx.signal });
      }
      return { res };
    } catch (error) {
      return { res: null, error };
    }
  }

  return {
    home: {
      async getSections(params, ctx) {
        const sections = [];
        const reasons = [];
        for (const sec of HOME_SECTIONS) {
          let items = [];
          try {
            const data = await apiData(sec.path, {}, ctx, false);
            items = itemsOf(data);
          } catch (error) {
            hg.log.warn(`首页分区 ${sec.title} 取数失败：${error && error.message}`);
            reasons.push(`${sec.title}: ${error && error.message || String(error)}`);
            continue;
          }
          if (!items.length) { reasons.push(`${sec.title}: 空列表`); continue; }
          sections.push({ id: `s${sections.length}`, title: sec.title, layout: 'grid', items });
        }
        if (!sections.length) throw new hg.PluginError('UPSTREAM_CHANGED', '自检: ' + selfTest() + ' || 分区: ' + reasons.slice(0, 3).join(' | '));
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories() {
        return [{ id: 'all', label: '全部' }].concat(CHANNELS.map(c => ({ id: c.code, label: c.name })));
      },

      async list(params, ctx) {
        const id = trim(params.categoryId) || 'all';
        if (id !== 'all' && !CHANNELS.some(c => c.code === id)) {
          throw new hg.PluginError('INVALID_ARGUMENT', '分类 ID 不合法');
        }
        const want = pageNo(params.cursor);
        const path = id === 'all'
          ? `/api/v1/dramas?page=${want}`
          : `/api/v1/channels/${id}?page=${want}`;
        let data;
        try {
          data = await apiData(path, {}, ctx, false);
        } catch (error) {
          // 频道只有一页时翻过头会 404，按没有更多处理
          if (want > 1) return { items: [], next: null };
          throw error;
        }
        const items = itemsOf(data);
        const out = { items };
        const page = data.pagination || {};
        const totalPages = Number(page.total_pages);
        if (items.length && Number.isFinite(totalPages) && totalPages > want) out.next = String(want + 1);
        return out;
      },
    },

    search: {
      async search(params, ctx) {
        const query = trim(params.query);
        if (!query) return { items: [], next: null };
        const want = pageNo(params.cursor);
        const path = `/api/v1/search?q=${encodeURIComponent(query)}&page=${want}`;
        let data;
        try {
          data = await apiData(path, {}, ctx, false);
        } catch (error) {
          if (want > 1) return { items: [], next: null };
          throw error;
        }
        const items = itemsOf(data);
        const out = { items };
        const page = data.pagination || {};
        if (items.length && page.dramas_has_more) out.next = String(want + 1);
        return out;
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = trim(params.id);
        if (!/^[A-Za-z0-9\-_]+$/.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        const data = await apiData(`/api/v1/dramas/${encodeURIComponent(id)}`, {}, ctx, false);
        if (!data.slug && !data.title) throw new hg.PluginError('UPSTREAM_CHANGED', '详情结构已变化');

        const detail = itemOf({ ...data, slug: data.slug || id }) || { id, title: id, type: 'short' };
        detail.type = 'short';

        const tags = [];
        if (Array.isArray(data.tags)) {
          for (const t of data.tags) {
            const name = trim(typeof t === 'string' ? t : t && t.name);
            if (name && name.length <= 30 && tags.indexOf(name) < 0) tags.push(name);
          }
        }
        const channelName = trim(data.channel && data.channel.name);
        if (channelName && tags.indexOf(channelName) < 0) tags.unshift(channelName);
        if (tags.length) detail.tags = tags.slice(0, 20);
        if (data.serial_status === 'completed' || data.status === 'completed') detail.status = 'finished';
        else if (data.serial_status === 'ongoing' || data.status === 'ongoing') detail.status = 'ongoing';

        const rows = Array.isArray(data.episodes) ? data.episodes : [];
        const episodes = [];
        for (const row of rows) {
          const number = Number(row.number);
          if (!Number.isFinite(number) || number < 0) continue;
          const index = episodes.length + 1;
          const ep = { id: String(number), index, label: trim(row.title) || String(number) };
          const dur = Number(row.duration_seconds);
          if (Number.isFinite(dur) && dur > 0) ep.durationSec = dur;
          episodes.push(ep);
        }
        if (!episodes.length) throw new hg.PluginError('CONTENT_LOCKED', '这部剧还没有可播放的分集');
        detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes }];
        if (Number.isInteger(Number(data.total_episode_count))) detail.totalEpisodes = Number(data.total_episode_count);
        detail.episodeCount = episodes.length;
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const id = trim(params.mediaId);
        if (!/^[A-Za-z0-9\-_]+$/.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        const episode = trim(params.episodeId);
        if (!/^\d+$/.test(episode)) throw new hg.PluginError('INVALID_ARGUMENT', '分集 ID 不合法');

        // 取播放地址的接口偶发 503，重试一次再判失败
        const path = `/api/v1/dramas/${encodeURIComponent(id)}/episodes/${episode}`;
        let data;
        let lastError = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            data = await apiData(path, {}, ctx, true);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (lastError) {
          hg.log.warn(`取流失败：${lastError && lastError.message}`);
          if (lastError instanceof hg.PluginError) {
            throw new hg.PluginError('CONTENT_LOCKED', '这一集暂时取不到地址，换一集试试');
          }
          throw lastError;
        }

        const media = data.media || {};
        // 同一分集上游给出两条同分辨率 1080p 编码流：H264(source_url，高码率/官网默认) 与 HEVC(h265_url)。
        // 择优策略：先取可达的高码率 H264，取不到再回退 HEVC；上游无 720/480 等更低或更高档位。
        const candidates = [
          { url: trim(media.source_url), codec: 'h264' },
          { url: trim(media.h265_url), codec: 'hevc' },
        ].filter(c => /^https?:\/\//i.test(c.url));

        if (!candidates.length) throw new hg.PluginError('CONTENT_LOCKED', '这一集没有播放地址');

        let chosen = null;
        let chosenProbe = null;
        for (const cand of candidates) {
          const probe = await probeMedia(cand.url, ctx);
          if (probe.res && !probe.res.ok) {
            hg.log.warn(`取流地址不可用（${probe.res.status}），尝试备用编码`);
            continue;
          }
          chosen = cand;
          chosenProbe = probe;
          break;
        }
        if (!chosen) throw new hg.PluginError('CONTENT_LOCKED', '这一集的播放地址暂时不可用');
        if (!chosenProbe.res) hg.log.warn('取流地址探测失败，直接返回上游地址');

        const headers = (chosenProbe.res && chosenProbe.res.headers) || {};
        const finalUrl = (chosenProbe.res && chosenProbe.res.url) || chosen.url;
        const contentType = norm(headers['content-type']).toLowerCase();
        const isHls = norm(media.format) === 'hls'
          || /\.m3u8(\?|$)/i.test(finalUrl)
          || /mpegurl/.test(contentType);

        return { streams: [{ url: finalUrl, kind: 'media', format: isHls ? 'hls' : 'progressive', codec: chosen.codec }] };
      },

      async matchUrl(params) {
        const m = norm(params.url).match(DRAMA_RE);
        if (!m) return null;
        const play = norm(params.url).match(/\/play\/[A-Za-z0-9\-_]+\/(\d+)/i);
        return play ? { mediaId: m[1], episodeId: play[1] } : { mediaId: m[1] };
      },
    },
  };
};
