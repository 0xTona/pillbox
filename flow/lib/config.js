// Đọc lại khi hỏi AI hoặc gửi SMS để lần ghép nối mới có hiệu lực ngay.
function readConfig() {
    const path = env.get("PILLBOX_ENV_FILE");
    const file = path ? nodeUtil.parseEnv(fs.readFileSync(path, "utf8")) : {};
    return name => file[name] ?? env.get(name);
}
