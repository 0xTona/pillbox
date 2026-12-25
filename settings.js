const { existsSync } = require("node:fs");
const { join } = require("node:path");

const envFile = join(__dirname, ".env");
if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
    process.env.PILLBOX_ENV_FILE = envFile;
}
process.env.MQTT_HOST ||= "127.0.0.1";
process.env.MQTT_PORT ||= "1883";
const host = process.env.PILLBOX_HOST || "127.0.0.1";
const maxRequestBytes = 512 * 1024;

module.exports = {
    uiHost: host,
    uiPort: Number(process.env.PILLBOX_PORT || 1880),
    httpAdminRoot: process.env.PILLBOX_EDITOR === "1" && host === "127.0.0.1" ? "/editor" : false,
    apiMaxLength: maxRequestBytes,
    httpNodeMiddleware(req, res, next) {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        if (Number(req.headers["content-length"]) > maxRequestBytes) {
            return res.status(413).json({ error: "Yêu cầu vượt quá kích thước cho phép." });
        }
        next();
    },
    ui: { path: "ui" },
    functionExternalModules: true,
    externalModules: {
        autoInstall: false,
        palette: {
            allowInstall: false,
            allowUpload: false,
            allowUpdate: false,
            allowList: ["node-red-dashboard"],
            denyList: ["*"]
        },
        modules: {
            allowInstall: false,
            allowList: ["https", "http", "net", "crypto", "fs", "util"],
            denyList: ["*"]
        }
    }
};
