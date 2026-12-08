export const spaScope = /^\/(?:(?:index\.html)?(?:\?[^#]*)?(?:#.*)?|(?:reports|security|admin)(?:\.html)?(?:\?[^#]*)?)$/;
export const spaPaths = ['/', '/index.html', '/reports', '/reports.html', '/security', '/security.html', '/admin', '/admin.html'];

export function installHistoryFallback() {
  addEventListener('popstate', (event) => {
    if (!spaPaths.includes(location.pathname)) {
      event.stopImmediatePropagation();
      location.reload();
    }
  }, true);
}
