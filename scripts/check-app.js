const fs = require("fs");

const required = [
  "index.html",
  "src/app.js",
  "src/styles.css",
  "manifest.webmanifest",
  "service-worker.js",
  "public/vendor/react.production.min.js",
  "public/vendor/react-dom.production.min.js",
  "public/vendor/jspdf.umd.min.js",
  "public/vendor/opencv.js"
];

let ok = true;
for (const file of required) {
  if (!fs.existsSync(file)) {
    console.error(`Missing ${file}`);
    ok = false;
  }
}

if (!ok) process.exit(1);
console.log("Static PWA assets are ready.");
