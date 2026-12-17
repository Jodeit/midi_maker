// Load a browser library from a CDN the first time a file type needs it.
const pending = {};
export function need(globalName, src) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return (pending[src] ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => ok(window[globalName]);
    s.onerror = () => {
      delete pending[src];
      s.remove();
      fail(new Error('Could not load a reader for this file type. Check your connection.'));
    };
    document.head.append(s);
  }));
}
