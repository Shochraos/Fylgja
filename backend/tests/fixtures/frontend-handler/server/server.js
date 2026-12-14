// Stands in for the built frontend's dist/server/server.js: echoes the method and path as a page
// with its own page headers, so a test sees whether the API server overwrote them.
export default {
  fetch(request) {
    const { pathname } = new URL(request.url);
    const echo = `${request.method} ${pathname}`;
    return new Response(request.method === 'HEAD' ? null : echo, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'",
        'x-frontend-stub': echo,
      },
    });
  },
};
