// Stamp index.html with a hash of app.js so phones load the new version right after a deploy.
const fs = require("fs"), crypto = require("crypto");
const h = crypto.createHash("md5").update(fs.readFileSync("app.js")).digest("hex").slice(0, 8);
fs.writeFileSync("index.html", fs.readFileSync("index.html", "utf8").replace(/app\.js(\?v=[a-f0-9]*)?"/, `app.js?v=${h}"`));
