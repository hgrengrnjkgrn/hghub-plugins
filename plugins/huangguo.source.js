export const meta = {
  id: 'huangguo.source',
  name: '黄果短剧',
  version: '2.0.0',
  protocol: 1,
  kind: 'source',
  description:
    '黄果短剧（huangguotv.tv）：同域 /data/catalog 静态目录 + ops 首页布局，原创短剧/AI短剧/AI漫剧、真人/动漫/精选AV、榜单与标签筛选、详情选集与 HLS 直连；封面为 media CDN 明文 WebP，分片 AES-128 密钥由播放器按剧集地址自动取用。',
  mature: true,
  linkDomains: ['huangguotv.tv', 'media.huangguotv.tv'],
  defaultHeaders: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://huangguotv.tv/',
  },
  timeouts: { read: 15, playback: 20 },
};

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SITE = 'https://huangguotv.tv';
const MEDIA = 'https://media.huangguotv.tv';

// 首访 WAF 需要一个访客标识；页面内是随机 UUID，这里用稳定随机串即可。
const FID =
  'rnd_' +
  Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

const SOURCES = ['huangguo', 'zhenren', 'dongman', 'av'];
const SOURCE_LABEL = { huangguo: '黄果原创', zhenren: '真人', dongman: '动漫', av: '精选AV' };
const CHANNELS = [
  ['original', '原创短剧'],
  ['ai-duanju', 'AI短剧'],
  ['ai-manju', 'AI漫剧'],
];
const LISTS = [
  ['updated', '最新更新'],
  ['hot', '最热'],
  ['recommend', '编辑推荐'],
];

const norm = s => (typeof s === 'string' ? s : '');
const trim = s => norm(s).replace(/\s+/g, ' ').trim();
const pageNo = c => {
  const n = Number(cursorOf(c));
  return Number.isInteger(n) && n > 0 ? n : 1;
};
function cursorOf(c) {
  return c == null ? '' : c;
}

// 目录条目有两种形态：扁平数组，或列式 { _t:1, cols, rows }。
function rowsOf(payload) {
  const items = payload && payload.items;
  if (!items) return [];
  if (Array.isArray(items)) return items;
  if (items && Array.isArray(items.cols) && Array.isArray(items.rows)) {
    return items.rows.map(row => {
      const o = {};
      for (let i = 0; i < items.cols.length; i += 1) o[items.cols[i]] = row[i];
      return o;
    });
  }
  return [];
}

function encSeg(key) {
  return norm(key)
    .replace(/^\/+/, '')
    .split('/')
    .map(s => encodeURIComponent(s))
    .join('/');
}

function mediaUrl(base, key) {
  const k = trim(key);
  if (!k) return '';
  if (/^https?:\/\//i.test(k)) return k;
  const b = trim(base) || MEDIA;
  return `${b.replace(/\/+$/, '')}/${encSeg(k)}`;
}

// 封面键以 .aes 结尾，CDN 上对应的是明文 .webp。
function coverUrl(base, coverKey) {
  const k = trim(coverKey).replace(/(\.webp)?\.aes$/i, '.webp');
  return mediaUrl(base, k);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function badgeOf(row) {
  const b = Array.isArray(row.badges) ? row.badges.filter(Boolean).slice(0, 1) : [];
  if (b.length) return String(b[0]).slice(0, 20);
  const ep = num(row.episodeCount);
  if (ep && ep > 1) return `${ep}集`;
  return '';
}

function itemOf(row) {
  const id = norm(row.id || row.video_id);
  const title = trim(row.title);
  if (!id || !title) return null;
  const ep = num(row.episodeCount) || num(row.totalEpisodes) || 1;
  const item = {
    id,
    title: title.slice(0, 200),
    type: ep > 1 ? 'series' : 'short',
  };
  const cover = coverUrl(null, row.coverKey);
  if (cover) item.cover = cover;
  const badge = badgeOf(row);
  if (badge) item.badge = badge;
  const tags = Array.isArray(row.tags) ? row.tags.filter(Boolean).slice(0, 12) : [];
  if (tags.length) item.tags = tags;
  const score = num(row.score);
  if (score != null && score > 0) item.score = score;
  const stats = {};
  const plays = num(row.browseBaseline);
  if (plays != null) stats.plays = plays;
  const likes = num(row.likeCount);
  if (likes != null) stats.likes = likes;
  const fav = num(row.collectCount);
  if (fav != null) stats.favorites = fav;
  const cmt = num(row.commentCount);
  if (cmt != null) stats.comments = cmt;
  if (Object.keys(stats).length) item.stats = stats;
  if (ep > 1) {
    item.episodeCount = ep;
    item.totalEpisodes = ep;
  }
  if (row.source) item.source = String(row.source);
  return item;
}

export default function (hg) {
  let tagCache = null;
  const bookCache = new Map();

  function fail(code, message) {
    throw new hg.PluginError(code, message);
  }

  async function fetchJson(path, ctx, ttl) {
    let res;
    try {
      res = await hg.http.fetch({
        url: SITE + path,
        headers: {
          Accept: 'application/json',
          Cookie: `hg_fid=${FID}`,
          Referer: `${SITE}/`,
        },
        responseType: 'json',
        retry: 1,
        signal: ctx && ctx.signal,
        ...(ttl ? { cache: { ttlSec: ttl, staleIfErrorSec: 600 } } : {}),
      });
    } catch (err) {
      if (err && err.code === 'CANCELLED') throw err;
      fail('NETWORK', '站点连不上，稍后再试');
    }
    if (res.status === 404) fail('NOT_FOUND', '内容不存在或已下架');
    if (res.status === 403) fail('UPSTREAM_BLOCKED', '站点临时拦截，请稍后重试');
    if (!res.ok) fail('UPSTREAM_ERROR', `站点返回 ${res.status}`);
    const raw = res.data;
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (s.startsWith('<') || /cloudflare|challenge|just a moment/i.test(s)) {
        fail('UPSTREAM_BLOCKED', '站点临时拦截，请稍后重试');
      }
      fail('UPSTREAM_CHANGED', '返回结构已变化');
    }
    const body = raw;
    if (!body || typeof body !== 'object') fail('UPSTREAM_CHANGED', '返回结构已变化');
    if (body.ok === false) {
      const msg = typeof body.error === 'string' ? body.error : '';
      if (/not found|不存在|下架/i.test(msg)) fail('NOT_FOUND', msg || '内容不存在');
      fail('UPSTREAM_CHANGED', msg || '返回结构已变化');
    }
    return body;
  }

  function listPath(channelId, page) {
    const id = trim(channelId);
    if (!id || id === 'all') return `/data/catalog/huangguo/home.json`;
    if (id.startsWith('ch:')) {
      const ch = id.slice(3);
      return `/data/catalog/huangguo/channels/${ch}/page-${page}.json`;
    }
    if (id.startsWith('ls:')) {
      const ls = id.slice(3);
      return `/data/catalog/huangguo/lists/${ls}/page-${page}.json`;
    }
    if (id.startsWith('src:')) {
      const src = id.slice(4);
      return `/data/catalog/${src}/home.json`;
    }
    if (id.startsWith('tag:')) {
      const t = encodeURIComponent(id.slice(4));
      return `/data/catalog/tags/${t}/page-${page}.json`;
    }
    fail('INVALID_ARGUMENT', '分类 ID 不合法');
  }

  async function listItems(channelId, page, ctx, ttl) {
    const body = await fetchJson(listPath(channelId, page), ctx, ttl);
    const rows = rowsOf(body);
    const items = [];
    const seen = new Set();
    for (const row of rows) {
      const it = itemOf(row);
      if (!it || seen.has(it.id)) continue;
      seen.add(it.id);
      items.push(it);
    }
    const total = num(body.total);
    const out = { items };
    const pageSize = num(body.pageSize) || items.length || 28;
    if (total != null && page * pageSize < total) out.next = String(page + 1);
    else if (items.length >= pageSize) out.next = String(page + 1);
    return out;
  }

  async function fetchTags(ctx) {
    if (tagCache) return tagCache;
    const body = await fetchJson('/data/ops/tags-index.json', ctx, 600);
    const rows = rowsOf(body);
    const byId = {};
    for (const r of rows) byId[norm(r.id)] = r;
    const popular = Array.isArray(body.popularIds) ? body.popularIds : [];
    const order = popular.filter(id => byId[id]);
    const rest = rows.map(r => norm(r.id)).filter(id => byId[id] && !order.includes(id));
    const kids = order.concat(rest).slice(0, 16).map(id => ({
      id: `tag:${id}`,
      label: trim(byId[id].name) || id,
    }));
    tagCache = kids;
    return kids;
  }

  async function loadBook(id, ctx) {
    const cached = bookCache.get(id);
    if (cached) return cached;
    let last = null;
    for (const src of SOURCES) {
      try {
        const body = await fetchJson(`/data/catalog/${src}/books/${encodeURIComponent(id)}.json`, ctx, 120);
        const book = body.book;
        if (book && (book.id || titleOf(book))) {
          const entry = { body, book, source: src, mediaBase: body.mediaBase || MEDIA };
          bookCache.set(id, entry);
          if (bookCache.size > 40) bookCache.delete(bookCache.keys().next().value);
          return entry;
        }
      } catch (err) {
        if (err && err.code === 'CANCELLED') throw err;
        last = err;
      }
    }
    throw last || new hg.PluginError('NOT_FOUND', '内容不存在或已下架');
  }

  function titleOf(book) {
    return trim(book && book.title);
  }

  function episodesOf(book) {
    const raw = Array.isArray(book.episodes) ? book.episodes : [];
    const list = [];
    for (const ep of raw) {
      if (!ep || ep.id == null) continue;
      const index = num(ep.index) || list.length + 1;
      const label = trim(ep.title) || `第${index}集`;
      const e = {
        id: String(ep.id),
        index,
        episodeNumber: index,
        label: label.slice(0, 60),
      };
      const dur = num(ep.durationSeconds);
      if (dur != null && dur > 0) e.durationSec = dur;
      list.push(e);
    }
    list.sort((a, b) => a.episodeNumber - b.episodeNumber);
    for (let i = 0; i < list.length; i += 1) list[i].index = i + 1;
    return list;
  }

  return {
    home: {
      async getSections(params, ctx) {
        const sections = [];
        // 首页布局：hero + 站点预拼装的货架；空货架由目录接口二次补齐。
        let layout = null;
        try {
          const body = await fetchJson('/data/ops/home-layout.json', ctx, 600);
          layout = body.layout && body.layout.modules;
        } catch {
          layout = null;
        }

        if (layout && Array.isArray(layout.cols) && Array.isArray(layout.rows)) {
          for (const row of layout.rows) {
            const h = {};
            for (let c = 0; c < layout.cols.length; c += 1) h[layout.cols[c]] = row[c];
            if (h.enabled === false) continue;
            const pool = Array.isArray(h.heroVideos) && h.heroVideos.length ? h.heroVideos : Array.isArray(h.videos) ? h.videos : [];
            const rows = pool.filter(Boolean);
            if (!rows.length) continue;
            const items = [];
            const seen = new Set();
            for (const r of rows) {
              const it = itemOf(r);
              if (!it || seen.has(it.id)) continue;
              seen.add(it.id);
              items.push(it);
            }
            if (!items.length) continue;
            const type = trim(h.type);
            const title = trim(h.title) || (type === 'hero' ? '精选推荐' : '为你推荐');
            sections.push({
              id: `home-${sections.length + 1}`,
              title: title.slice(0, 40),
              layout: type === 'hero' ? 'banner' : 'row',
              items,
              more: true,
            });
          }
        }

        // 补齐标准货架：原创 / 最新 / 最热。
        const fallbacks = [
          ['all', '原创短剧'],
          ['ls:updated', '最新更新'],
          ['ls:hot', '最热'],
        ];
        for (const [cid, label] of fallbacks) {
          try {
            const res = await listItems(cid, 1, ctx, 120);
            if (!res.items.length) continue;
            sections.push({ id: `fb-${cid}`, title: label, layout: 'grid', items: res.items, more: true });
          } catch {
            // 单个货架失败不影响其余分区。
          }
        }

        if (!sections.length) {
          const res = await listItems('all', 1, ctx, 120);
          if (!res.items.length) fail('UPSTREAM_CHANGED', '首页结构已变化');
          sections.push({ id: 'latest', title: '最新更新', layout: 'grid', items: res.items, more: true });
        }
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories(params, ctx) {
        const out = [{ id: 'all', label: '全部' }];
        for (const [id, label] of CHANNELS) out.push({ id: `ch:${id}`, label });
        for (const [id, label] of LISTS) out.push({ id: `ls:${id}`, label });
        for (const src of SOURCES.slice(1)) out.push({ id: `src:${src}`, label: SOURCE_LABEL[src] });
        let tagKids = [];
        try {
          tagKids = await fetchTags(ctx);
        } catch (e) {
          hg.log.error && hg.log.error('tags', e && e.message);
          tagKids = [];
        }
        if (tagKids.length) out.push({ id: 'tags', label: '热门标签', children: tagKids });
        return out;
      },

      async list(params, ctx) {
        const categoryId = trim(params && params.categoryId);
        const page = pageNo(params && params.cursor);
        return listItems(categoryId, page, ctx, 120);
      },
    },

    search: {
      async search(params, ctx) {
        const q = trim(params && params.query);
        if (!q) return { items: [], next: null };
        const page = pageNo(params && params.cursor);
        try {
          const body = await fetchJson(`/data/catalog/search/q/${encodeURIComponent(q)}/${page}.json`, ctx, 300);
          const rows = rowsOf(body);
          const items = [];
          const seen = new Set();
          for (const r of rows) {
            const it = itemOf(r);
            if (!it || seen.has(it.id)) continue;
            seen.add(it.id);
            items.push(it);
          }
          return { items };
        } catch (err) {
          if (err && err.code === 'CANCELLED') throw err;
          // 搜索为预生成缓存，未命中即空结果。
          return { items: [], next: null };
        }
      },

      async trending(ctx) {
        try {
          const kids = await fetchTags(ctx);
          return kids.map(k => k.label);
        } catch {
          return [];
        }
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = trim(params && params.id);
        if (!id) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const entry = await loadBook(id, ctx);
        const { book, mediaBase } = entry;

        const title = titleOf(book) || id;
        const ep = num(book.episodeCount) || num(book.totalEpisodes) || 1;
        const detail = {
          id,
          title: title.slice(0, 200),
          type: ep > 1 ? 'series' : 'short',
          playlists: [],
        };

        const cover = coverUrl(mediaBase, book.coverKey);
        if (cover) detail.cover = cover;
        const synopsis = trim(book.synopsis);
        if (synopsis) detail.overview = synopsis.slice(0, 400);
        const tags = Array.isArray(book.tags) ? book.tags.filter(Boolean).slice(0, 12) : [];
        if (tags.length) detail.tags = tags;
        const score = num(book.score);
        if (score != null && score > 0) detail.score = score;
        const stats = {};
        const plays = num(book.browseBaseline);
        if (plays != null) stats.plays = plays;
        const likes = num(book.likeCount);
        if (likes != null) stats.likes = likes;
        const fav = num(book.collectCount);
        if (fav != null) stats.favorites = fav;
        const cmt = num(book.commentCount);
        if (cmt != null) stats.comments = cmt;
        if (Object.keys(stats).length) detail.stats = stats;
        if (book.createdAt) detail.publishedAt = trim(book.createdAt);

        const episodes = episodesOf(book);
        if (episodes.length) {
          detail.playlists = [{ id: 'main', label: '正片', kind: 'main', episodes }];
          detail.episodeCount = episodes.length;
          detail.totalEpisodes = episodes.length;
        } else {
          detail.playlists = [
            { id: 'main', label: '正片', kind: 'main', episodes: [{ id: 'e1', index: 1, episodeNumber: 1, label: title }] },
          ];
        }
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = trim(params && params.mediaId);
        if (!mediaId) fail('INVALID_ARGUMENT', '缺少作品 ID');
        const wanted = trim(params && params.episodeId);

        const entry = await loadBook(mediaId, ctx);
        const { book, mediaBase } = entry;
        const rawEps = Array.isArray(book.episodes) ? book.episodes : [];

        let ep = rawEps.find(e => String(e.id) === wanted);
        if (!ep && /^\d+$/.test(wanted)) {
          const n = Number(wanted);
          ep = rawEps.find(e => num(e.index) === n);
        }
        if (!ep && rawEps.length === 1) ep = rawEps[0];
        if (!ep) fail('NOT_FOUND', '这一集不存在或已下架');

        const key = trim(ep.m3u8Key || ep.objectKey);
        if (!key) fail('CONTENT_LOCKED', '这一集还没有片源');

        const url = mediaUrl(mediaBase, key);
        if (!/^https?:\/\//i.test(url)) fail('CONTENT_LOCKED', '这一集还没有片源');

        const streams = [
          {
            url,
            kind: 'media',
            format: /\.m3u8(\?|$)/i.test(url) ? 'hls' : 'progressive',
            headers: { 'User-Agent': UA, Referer: `${SITE}/` },
          },
        ];
        const idx = num(ep.index);
        if (idx && idx > 1) streams[0].label = `第${idx}集`;
        return { streams };
      },

      matchUrl(params) {
        const raw = trim(params && params.url);
        if (!raw) return null;
        if (!/^https?:\/\/(?:www\.)?huangguotv\.tv\//i.test(raw)) return null;
        const m = raw.match(/\/video\/([^/]+)/);
        if (!m) return null;
        return { mediaId: decodeURIComponent(m[1]) };
      },
    },
  };
}
