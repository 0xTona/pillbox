// Chép mã nguồn vào bản flow dùng để import. Giữ nguyên ID, dây nối và cấu hình Node-RED.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const flowFile = join(__dirname, "..", "pillbox-flow.json");
const nodes = JSON.parse(readFileSync(flowFile, "utf8"));

function source(file) {
    return readFileSync(join(__dirname, file), "utf8").replace(/\r\n/g, "\n").trimEnd();
}

function findNode(id, type) {
    const node = nodes.find(item => item.id === id && item.type === type);
    if (!node) throw Error("Không tìm thấy node " + id);
    return node;
}

// Mỗi node chứa toàn bộ mã cần chạy. Chỉ CLI và bản thử cục bộ dùng module.exports.
function embedFunction(id, file, labels, helpers = []) {
    const node = findNode(id, "function");
    if (labels.length !== node.outputs) throw Error("Sai số cổng ở " + node.name);
    const files = [file, ...helpers.map(name => "lib/" + name + ".js")];
    node.func = files.map(path => source(path).replace(/\nmodule\.exports = .*;$/, "").trimEnd()).join("\n\n");
    // Kiểm tra cú pháp trong cùng kiểu hàm async mà Node-RED sử dụng.
    const AsyncFunction = (async () => {}).constructor;
    new AsyncFunction("msg", "flow", "context", "env", "node", ...(node.libs || []).map(lib => lib.var), node.func);
    node.outputLabels = labels;
    const intro = node.func.split("\n\n")[0].replace(/^\/\/ ?/gm, "");
    if (helpers.length) node.info = intro + "\n\nMã đã nằm trong node. Có thể sửa trực tiếp và bấm Deploy.";
    else node.info = intro + "\n\nMã nguồn trong `flow/" + file + "`.";
}

embedFunction("4a797cc6b5dc762a", "route.js", [
    "Supabase REST · method, url, payload", "HTTP · statusCode, payload",
    "chat · question, box", "read_phone / save_phone · phone", "notify · box"
]);
embedFunction("889211027049b9f4", "response.js", [
    "HTTP · statusCode, payload", "buzzer_on · MQTT theo device_id", "dispatch · kiểm tra SMS chờ"
]);
embedFunction("58179ece4e806fba", "ai-tools.js", [
    "ask_model · tools, msg.chat.messages", "HTTP · lỗi tra cứu"
], ["tools", "response", "request"]);
embedFunction("713675c5a6dc2d1b", "assistant.js", [
    "HTTP · answer hoặc error", "run_tools · calls"
], ["config", "response", "request"]);
embedFunction("95cc269c680865e7", "contact.js", [
    "HTTP · phone hoặc error"
], ["sms-db", "response", "request"]);
embedFunction("43a92df8b8d48171", "sms.js", [
    "HTTP · kết quả gửi thử, không trả HTTP cho timer"
], ["sms-db", "config", "response", "request"]);
embedFunction("1b7a32436b214ffc", "lid-open.js", ["lid_open → POST rpc/pillbox_lid_open"]);
embedFunction("merged-telemetry", "telemetry.js", ["Nhiệt độ hoặc cấu hình thiết bị → Supabase REST"]);
embedFunction("fdd4f654d9c84c52", "check-due.js", ["check_due → POST rpc/pillbox_due"]);

const dashboard = findNode("2eeb6cb1c9b71703", "ui_template");
dashboard.info = "postToPillbox(op, data) gửi POST /api/pillbox đến node API hộp thuốc. " +
    "Xem dashboard.html, dashboard.css và dashboard.js trong thư mục flow.";
dashboard.format = [
    "<style>", source("dashboard.css"), "</style>",
    source("dashboard.html").replace("<!-- LIVE_MONITOR -->", source("monitor.html")),
    "<script>", source("monitor.js"), source("dashboard.js"), "</script>"
].join("\n");

writeFileSync(flowFile, JSON.stringify(nodes, null, 2) + "\n");
