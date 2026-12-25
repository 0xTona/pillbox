const { join } = require("node:path");

process.argv.splice(2, 0, "--userDir", __dirname, "--settings", join(__dirname, "settings.js"),
    join(__dirname, "pillbox-flow.json"));
require("node-red/red.js");
