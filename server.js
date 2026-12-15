'use strict';

// Local dev server: serves public/ and mounts the same handlers Vercel runs
// from api/. Not used on Vercel itself. Run with: npm run dev

const http = require('http');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname.startsWith('/api/')) {
    const name = pathname.slice(5);
    if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(path.join(__dirname, 'api', name + '.js'))) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    require(path.join(__dirname, 'api', name + '.js'))(req, res);
    return;
  }

  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`rail-scanner running at http://localhost:${PORT}`));
}

module.exports = server;
