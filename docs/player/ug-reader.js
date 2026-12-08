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
    /** The open tab's chord data: an Official tab's timed JSON (captured as the page loaded), else the page's store. */
    tab() {
      if (window.__ugProMeta) return window.__ugProMeta;
      const d = store();
      return d ? JSON.stringify(d) : '';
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
