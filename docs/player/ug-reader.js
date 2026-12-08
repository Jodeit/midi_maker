// Runs inside Ultimate Guitar pages in the iPad app's UG browser (UltimateGuitarView.swift fetches this file from
// the player's site, so fixes reach the app without reinstalling it; the app keeps a built-in copy as a fallback).
// Defines window.__ugReader = { tab(), library() }; each returns a JSON string.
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
  return {
    // bumped whenever a function is added; the app keeps its built-in reader if the site's copy is older
    version: 2,
    /** The open tab's chord data: an Official tab's timed JSON (captured as the page loaded), else the page's store. */
    tab() {
      if (window.__ugProMeta) return window.__ugProMeta;
      const d = store();
      return d ? JSON.stringify(d) : '';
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
        if (m && !seen.has(m[1])) out.unshift({ id: m[1], title: 'Video on this page', thumb: '', plain: true });
      }
      return JSON.stringify(out.slice(0, 12));
    },
    /** My Tabs -> { tabs: [{ title, artist, url, type, id }], reason, url, signedIn } */
    library() {
      const d = store();
      const signedIn = !!(dig(d, ['store', 'user', 'id']) || dig(d, ['config', 'user', 'id']));
      let items = dig(d, ['store', 'page', 'data', 'list', 'list']);
      if (!Array.isArray(items)) items = dig(d, ['store', 'page', 'data', 'list']);
      let tabs = Array.isArray(items) ? items.filter((x) => x && x.song_url).map((x) => ({
        title: String(x.song_name || ''), artist: String(x.band_name || ''), url: String(x.song_url),
        type: String(x.type || ''), id: Number(x.tab_id) || 0 })) : [];
      let reason = tabs.length ? 'ok' : !d ? 'no-store' : !signedIn ? 'signed-out' : 'no-list';
      if (!tabs.length) { // another page layout: take the tab links on the page
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="tabs.ultimate-guitar.com/tab/"]')) {
          const url = a.href.split('?')[0];
          if (seen.has(url) || !/\/tab\/[^/]+\/[^/]+-\d+$/.test(url)) continue;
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
