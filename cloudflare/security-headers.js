export function withTransportSecurity(request, response) {
  // Skip for non-HTTPS or WebSocket upgrades
  if (new URL(request.url).protocol !== 'https:' || response.status === 101) {
    return response;
  }

  const headers = new Headers(response.headers);

  // HSTS – 2 years + includeSubDomains (stronger than the current 1-year value)
  headers.set(
    'Strict-Transport-Security',
    'max-age=63072000; includeSubDomains; preload'
  );

  // Prevent MIME-type sniffing
  headers.set('X-Content-Type-Options', 'nosniff');

  // Clickjacking protection (modern equivalent is also covered by CSP frame-ancestors)
  headers.set('X-Frame-Options', 'DENY');

  // Referrer control
  headers.set('Referrer-Policy', 'no-referrer');

  // Restrict powerful browser features
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );

  headers.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://static.cloudflareinsights.com/beacon.min.js https://static.cloudflareinsights.com/beacon.min.js/",
      "style-src 'self' https://fonts.googleapis.com 'sha256-G3WU1AkpQz6cFpq5p61lPDpn1Tvki/WZkOgzzeHjHPk='",
      "style-src-attr 'unsafe-inline'",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "manifest-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
      "upgrade-insecure-requests",
    ].join('; ')
  );

  // Optional but useful bonuses that help push toward A+
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  // COEP is more disruptive (requires CORP on every subresource), so left out
  // unless you specifically need cross-origin isolation.

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// export function withTransportSecurity(request, response) {
//   if (new URL(request.url).protocol !== 'https:' || response.status === 101) return response;
//   const headers = new Headers(response.headers);
//   headers.set('strict-transport-security', 'max-age=31536000');
//   return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
// }
