const http = require("http");
const fs = require("fs");
const path = require("path");

const root = __dirname;
const port = Number(process.env.PORT || 4173);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".wasm": "application/wasm"
};

function safeJoin(urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]).replace(/^\/+/, "");
  const target = path.resolve(root, clean || "index.html");
  return target.startsWith(root) ? target : path.join(root, "index.html");
}

const server = http.createServer((req, res) => {
  let filePath = safeJoin(req.url || "/");
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    filePath = path.join(root, "index.html");
  }

  const ext = path.extname(filePath);
  res.setHeader("Content-Type", types[ext] || "application/octet-stream");
  if (path.basename(filePath) === "service-worker.js") {
    res.setHeader("Cache-Control", "no-cache");
  }
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, () => {
  console.log(`Concrete Blueprint AI running at http://localhost:${port}`);
});
