export const spaScope = /^\/(?:(?:index\.html)?(?:\?[^#]*)?(?:#.*)?|reports(?:\.html)?(?:\?[^#]*)?)$/;
export const spaPaths = ['/', '/index.html', '/reports', '/reports.html'];

export function installHistoryFallback() {
  addEventListener('popstate', (event) => {
    if (!spaPaths.includes(location.pathname)) {
      event.stopImmediatePropagation();
      location.reload();
    }
  }, true);
}
