const items = [
  { label: 'Overview', path: '/#overview', icon: '<path d="M3 12h4l3-7 4 14 3-7h4" />' },
  { label: 'Users', path: '/admin.html', admin: true, icon: '<circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1" />' },
  { label: 'Add reading', path: '/#quick-log', icon: '<path d="M12 5v14m-7-7h14" />' },
  { label: 'Settings', path: '/security.html', viewBox: '0 0 48 48', icon: '<path d="M39.23,26a16.52,16.52,0,0,0,.14-2,16.52,16.52,0,0,0-.14-2l4.33-3.39a1,1,0,0,0,.25-1.31l-4.1-7.11a1,1,0,0,0-1.25-.44l-5.11,2.06a15.68,15.68,0,0,0-3.46-2l-.77-5.43a1,1,0,0,0-1-.86H19.9a1,1,0,0,0-1,.86l-.77,5.43a15.36,15.36,0,0,0-3.46,2L9.54,9.75a1,1,0,0,0-1.25.44L4.19,17.3a1,1,0,0,0,.25,1.31L8.76,22a16.66,16.66,0,0,0-.14,2,16.52,16.52,0,0,0,.14,2L4.44,29.39a1,1,0,0,0-.25,1.31l4.1,7.11a1,1,0,0,0,1.25.44l5.11-2.06a15.68,15.68,0,0,0,3.46,2l.77,5.43a1,1,0,0,0,1,.86h8.2a1,1,0,0,0,1-.86l.77-5.43a15.36,15.36,0,0,0,3.46-2l5.11,2.06a1,1,0,0,0,1.25-.44l4.1-7.11a1,1,0,0,0-.25-1.31ZM24,31.18A7.18,7.18,0,1,1,31.17,24,7.17,7.17,0,0,1,24,31.18Z" />' },
  { label: 'Reports', path: '/reports.html', icon: '<path d="M5 3h10l4 4v14H5zM15 3v4h4M8 17v-3m4 3v-6m4 6V9" />' }
];

export function showNavigation(role, onQuickLog) {
  const brand = document.querySelector('.dashboard-header .brand');
  let onBrandClick;
  if (brand && (location.pathname === '/' || location.pathname === '/index.html')) {
    onBrandClick = (event) => {
      // Let the browser handle removing a section hash and dispatch hashchange.
      if (location.hash) event.stopPropagation();
    };
    brand.addEventListener('click', onBrandClick);
  }
  const nav = document.createElement('nav');
  nav.className = `bottom-nav${role === 'admin' ? ' has-users' : ''}`;
  nav.setAttribute('aria-label', 'App navigation');
  for (const item of items) {
    if (item.admin && role !== 'admin') continue;
    const link = document.createElement('a');
    link.className = 'nav-link';
    link.href = item.path;
    if (item.path.startsWith('/#')) {
      link.addEventListener('click', (event) => {
        if (location.pathname === '/' || location.pathname === '/index.html') {
          if (item.path === '/#quick-log' && !event.defaultPrevented && !event.ctrlKey && !event.metaKey &&
              !event.shiftKey && !event.altKey && (event.button == null || event.button === 0)) onQuickLog?.();
          event.stopPropagation();
        }
      });
    }
    link.innerHTML = `<svg aria-hidden="true" viewBox="${item.viewBox || '0 0 24 24'}" fill="none" stroke="currentColor" stroke-width="${item.viewBox ? '3.6' : '1.8'}" stroke-linecap="round" stroke-linejoin="round">${item.icon}</svg><span>${item.label}</span>`;
    nav.append(link);
  }
  document.body.append(nav);

  function updateActive() {
    for (const link of nav.querySelectorAll('a')) {
      const currentPath = location.pathname === '/index.html' ? '/' : location.pathname.replace(/\.html$/, '');
      const active = link.pathname.replace(/\.html$/, '') === currentPath &&
        (link.hash ? link.hash === (location.hash || '#overview') : true);
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', link.hash ? 'location' : 'page');
      else link.removeAttribute('aria-current');
    }
  }
  addEventListener('hashchange', updateActive);
  updateActive();
  return () => {
    removeEventListener('hashchange', updateActive);
    if (onBrandClick) brand.removeEventListener('click', onBrandClick);
    nav.remove();
  };
}
