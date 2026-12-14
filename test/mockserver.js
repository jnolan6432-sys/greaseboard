// Serves the app and a fake /exec backend (Code.gs on an in-memory sheet) for browser testing.
var http = require('http'), fs = require('fs'), path = require('path');
var mock = require('./mock-sheet.js');
var root = path.join(__dirname, '..');
var types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer(function (req, res) {
  var u = new URL(req.url, 'http://x');
  if (u.pathname === '/exec') {
    var body = '';
    req.on('data', function (d) { body += d; });
    req.on('end', function () {
      var out = req.method === 'POST' ? mock.sandbox.doPost({ postData: { contents: body } })
        : mock.sandbox.doGet({ parameter: Object.fromEntries(u.searchParams) });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(out.text);
    });
    return;
  }
  var f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
  fs.readFile(f, function (err, data) {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); res.end(data);
  });
}).listen(8765, function () { console.log('http://localhost:8765'); });
