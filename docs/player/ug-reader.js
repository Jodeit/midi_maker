// Runs inside Ultimate Guitar pages in the iPad app's UG browser (UltimateGuitarView.swift fetches this file from
// the player's site, so fixes reach the app without reinstalling it; the app keeps a built-in copy as a fallback).
// Defines window.__ugReader = { tab(), status(), meta(), videos(), search(), library(), debug() }; each returns a JSON string.
window.__ugReader = (() => {
  const store = () => {
    // the page removes its .js-store once its scripts have read it; the app keeps a copy taken as the page loaded
    if (window.__ugStore) { try { return JSON.parse(window.__ugStore); } catch (e) {} }
    for (const el of document.querySelectorAll('.js-store, [data-content]')) {
      const raw = el.getAttribute('data-content');
      if (!raw || raw[0] !== '{') continue;
      try { return JSON.parse(raw); } catch (e) {}
    }
    return null;
  };
  const dig = (o, path) => path.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
  const ugUrl = (raw) => {
    if (typeof raw !== 'string') return '';
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:') return '';
      if (u.hostname !== 'ultimate-guitar.com' && !u.hostname.endsWith('.ultimate-guitar.com')) return '';
      return u.origin + u.pathname;
    } catch (e) { return ''; }
  };
  return {
    // bumped whenever a function is added; the app keeps its built-in reader if the site's copy is older
    version: 5,
    /**
     * The open tab's data, as one JSON bundle for the player (docs/player/import-ug.js readUG):
     * { kind: 'ug-bundle', proMeta (an Official tab's timed JSON, captured as the page loaded, or null),
     *   page: { tab, tab_view } (the page's own data, trimmed to what the player reads), url }.
     */
    tab() {
      let pro = null;
      try { pro = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      const d = store();
      const data = dig(d, ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      if (!pro && !data.tab && !tv.wiki_tab) return '';
      const page = { tab: data.tab || null, tab_view: { meta: tv.meta || null, wiki_tab: tv.wiki_tab || null,
        lyrics_lines: tv.lyrics_lines || null, strummings: tv.strummings || null } };
      return JSON.stringify({ kind: 'ug-bundle', proMeta: pro, page, url: location.href });
    },
    /**
     * What the open tab has so far (the app waits on this before reading it):
     * { official, proMeta, wiki, chords (count), lyrics (timed lines), ready }.
     */
    status() {
      let pro = null;
      try { pro = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      const data = dig(store(), ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      const type = String((data.tab || {}).type || '');
      const content = String((pro && pro.lyrics) || (tv.wiki_tab && tv.wiki_tab.content) || '');
      const chords = (content.match(/\[ch[\]\s]/g) || []).length;
      const syl = (content.match(/\[syllable/g) || []).length;
      const lines = ((tv.lyrics_lines || {}).lyrics || []).length;
      return JSON.stringify({ official: /official/i.test(type), type, proMeta: !!pro, wiki: !!(tv.wiki_tab && tv.wiki_tab.content),
        chords, syllables: syl, lines, ready: chords > 0 });
    },
    /** For finding out why a tab reads wrong: what the page asked UG's servers for, and what it shows. */
    debug() {
      const data = dig(store(), ['store', 'page', 'data']) || {};
      const tv = data.tab_view || {};
      const res = (performance.getEntriesByType ? performance.getEntriesByType('resource') : [])
        .map((r) => r.name).filter((u) => /ultimate-guitar\.com\/(?!static)/.test(u)).slice(0, 80);
      return JSON.stringify({ url: location.href, ua: navigator.userAgent, platform: navigator.platform,
        captured: window.__ugApi || [], resources: res, storeKeys: Object.keys(data), tabViewKeys: Object.keys(tv),
        tab: data.tab || null, meta: tv.meta || null, lyricsLines: tv.lyrics_lines || null,
        wikiTab: tv.wiki_tab ? Object.keys(tv.wiki_tab) : null, xtz: data.xtz_player_mode, best_pro_tab_url: data.best_pro_tab_url,
        text: (document.body && document.body.innerText || '').slice(0, 6000) });
    },
    /** { title, artist } of the open tab. */
    meta() {
      let o = null;
      try { o = window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null; } catch (e) {}
      if (o && o.name) return JSON.stringify({ title: String(o.name), artist: String(o.artist || '') });
      const t = dig(store(), ['store', 'page', 'data', 'tab']) || {};
      return JSON.stringify({ title: String(t.song_name || document.title || ''), artist: String(t.artist_name || '') });
    },
    /**
     * YouTube videos UG found for this song (its video panel searches "<artist> <song>", "... live", "... cover",
     * "... guitar lesson"; the app keeps those answers as the page loads them). The plain search comes first:
     * its top hit is usually the original recording. -> [{ id, title, thumb, plain }]
     */
    videos() {
      const out = [], seen = new Set();
      const lists = (window.__ugVideos || []).map((v) => {
        let q = ''; try { q = new URL(v.url, location.href).searchParams.get('q') || ''; } catch (e) {}
        let items = []; try { items = JSON.parse(v.text).items || []; } catch (e) {}
        return { plain: !/\b(live|cover|lesson|tutorial|acoustic|karaoke)\b/i.test(q), items };
      }).sort((a, b) => b.plain - a.plain);
      for (const l of lists) for (const it of l.items) {
        const id = it && it.id && it.id.videoId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const sn = it.snippet || {};
        out.push({ id, title: String(sn.title || id), thumb: String(((sn.thumbnails || {}).medium || {}).url || ''), plain: l.plain });
      }
      // a video the page shows right now (an embed with its id in the address) goes first
      for (const f of document.querySelectorAll('iframe[src*="youtube"]')) {
        const m = /\/embed\/([\w-]{11})/.exec(f.src);
        if (m && !seen.has(m[1])) { seen.add(m[1]); out.unshift({ id: m[1], title: 'Video on this page', thumb: '', plain: true }); }
      }
      // ahead of all: the recording the tab itself is synced to. Official tabs name it in their page data
      // (tab_view.lyrics_lines.youtube_id), so it's there without scrolling to UG's video section.
      const own = [], found = new Set();
      const scan = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 8) return;
        for (const [k, v] of Object.entries(o)) {
          if (/^youtube_ids?$/.test(k)) for (const x of [].concat(v || [])) {
            if (typeof x === 'string' && /^[\w-]{11}$/.test(x) && !found.has(x)) { found.add(x); own.push(x); }
          } else if (v && typeof v === 'object') scan(v, depth + 1);
        }
      };
      scan(dig(store(), ['store', 'page', 'data', 'tab_view']), 0);
      try { scan(window.__ugProMeta ? JSON.parse(window.__ugProMeta) : null, 0); } catch (e) {}
      const t = dig(store(), ['store', 'page', 'data', 'tab']) || {};
      const name = [t.artist_name, t.song_name].filter(Boolean).join(' – ') || 'This song';
      own.reverse().forEach((id, i) => {
        const at = out.findIndex((v) => v.id === id);
        const known = at >= 0 ? out.splice(at, 1)[0] : null;
        out.unshift(known || { id, title: name + (own.length > 1 && i < own.length - 1 ? ' (another version)' : ' (the recording this tab follows)'),
          thumb: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg', plain: true });
      });
      return JSON.stringify(out.slice(0, 12));
    },
    /**
     * A search results page (ultimate-guitar.com/search.php) -> { tabs: [{ title, artist, url, type, id, rating, votes }],
     * reason, url }. Takes every tab listed in the page data (wherever it sits), else the tab links on the page.
     */
    search() {
      const d = store();
      const out = [], seen = new Set();
      const walk = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 7) return;
        if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
        const u = ugUrl(o.tab_url || o.song_url);
        if (u && /\/tab\//.test(u) && (o.song_name || o.name)) {
          if (!seen.has(u) && !/^(Pro|Power|Video|Drums|Bass|Ukulele)$/i.test(String(o.type || ''))) {
            seen.add(u);
            out.push({ title: String(o.song_name || o.name || ''), artist: String(o.artist_name || o.band_name || ''), url: u,
              type: String(o.type || o.type_name || ''), id: Number(o.id || o.tab_id) || 0,
              rating: Number(o.rating) || 0, votes: Number(o.votes) || 0 });
          }
          return;
        }
        for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, depth + 1);
      };
      walk(dig(d, ['store', 'page', 'data']), 0);
      let reason = out.length ? 'ok' : d ? 'no-results' : 'no-store';
      if (!out.length) {
        for (const a of document.querySelectorAll('a[href*="tabs.ultimate-guitar.com/tab/"]')) {
          const u = ugUrl(a.href);
          const m = u && /\/tab\/([^/]+)\/(.+)-(chords|tabs|official)-(\d+)$/.exec(u);
          if (!m || seen.has(u)) continue;
          seen.add(u);
          const nice = (x) => x.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          out.push({ title: (a.textContent || '').trim() || nice(m[2]), artist: nice(m[1]), url: u, type: nice(m[3]), id: Number(m[4]), rating: 0, votes: 0 });
        }
        if (out.length) reason = 'links';
      }
      return JSON.stringify({ tabs: out, reason, url: location.href });
    },
    /** My Tabs -> { tabs: [{ title, artist, url, type, id }], reason, url, signedIn } */
    library() {
      const d = store();
      const signedIn = !!(dig(d, ['store', 'user', 'id']) || dig(d, ['config', 'user', 'id']));
      let items = dig(d, ['store', 'page', 'data', 'list', 'list']);
      if (!Array.isArray(items)) items = dig(d, ['store', 'page', 'data', 'list']);
      let tabs = Array.isArray(items) ? items.map((x) => {
        const url = x && ugUrl(x.song_url || x.tab_url);
        return url ? { title: String(x.song_name || ''), artist: String(x.band_name || ''), url,
          type: String(x.type || ''), id: Number(x.tab_id) || 0 } : null;
      }).filter(Boolean) : [];
      let reason = tabs.length ? 'ok' : !d ? 'no-store' : !signedIn ? 'signed-out' : 'no-list';
      if (!tabs.length) { // another page layout: take the tab links on the page
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="tabs.ultimate-guitar.com/tab/"]')) {
          const url = ugUrl(a.href);
          if (!url || seen.has(url) || !/\/tab\/[^/]+\/[^/]+-\d+$/.test(url)) continue;
          seen.add(url);
          const m = /\/tab\/([^/]+)\/(.+)-(chords|tabs|official|ukulele|bass|guitar-pro|power|video|pro|drums)?-?(\d+)$/.exec(url) || [];
          const nice = (s) => (s || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          tabs.push({ title: (a.textContent || '').trim() || nice(m[2]), artist: nice(m[1]), url,
            type: m[3] ? nice(m[3]) : '', id: Number(m[4]) || 0 });
        }
        if (tabs.length) reason = 'links';
      }
      return JSON.stringify({ tabs, reason, url: location.href, signedIn });
    },
  };
})();
