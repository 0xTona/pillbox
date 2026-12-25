// API hộp thuốc → POST /api/pillbox. Trình duyệt gửi { op, ...dữ liệu } trong msg.payload.
// Node này gắn source = "dashboard" và chọn một cổng theo op.
// Cổng 1 → Supabase REST     Cổng 2 → Phản hồi riêng
// Cổng 3 → Tool AI           Cổng 4 → Số điện thoại     Cổng 5 → Gửi SMS thử
//
// Node phản hồi tạo sessions[sid] = { id, name, until } trong bộ nhớ của tab.
// Cookie pillbox_sid chỉ chứa sid. Chủ hộp luôn lấy từ phiên đã đăng nhập.

if (!msg.req?.headers) return null;

const input = msg.payload || {};
const op = input.op;
const clientIp = msg.req.ip || msg.req.socket?.remoteAddress || "unknown";
const sid = readSessionId(msg.req.headers.cookie);
const sessions = flow.get("sessions") || {};
const supabaseUrl = env.get("SUPABASE_URL") || "";
const apiKey = env.get("SUPABASE_SECRET_KEY");

return routeDashboard();

function routeDashboard() {
    if (!apiKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(supabaseUrl)) {
        return fail(503, "Kiểm tra .env");
    }
    if (!isDashboardRequest(msg.req.headers)) return fail(403, "Nguồn không hợp lệ");

    // Đăng ký, đăng nhập và xóa cookie không yêu cầu phiên còn hiệu lực.
    switch (op) {
        case "login":
        case "register":
            if (!takeRequest("auth:" + clientIp, 30, 300)) return tooManyRequests();
            return authenticate();
        case "logout":
            return logout();
    }

    const session = sessions[sid];
    if (!session || session.until <= Date.now()) return fail(401, "Vui lòng đăng nhập");

    // Chỉ nhận các thao tác của Dashboard. Lệnh định kỳ có đường vào riêng.
    const ownerId = session.id;
    const selectedBox = { p_user_id: ownerId, p_pillbox_id: input.box };
    switch (op) {
        case "chat":
            if (!takeRequest("chat:" + ownerId, 10, 60)) return tooManyRequests();
            return askAssistant();
        case "read_phone":
            return outputs({ phone: dashboardMessage({}) });
        case "save_phone":
            return outputs({ phone: dashboardMessage({ phone: input.phone }) });
        case "notify":
            if (!takeRequest("sms:" + ownerId, 2, 60)) return tooManyRequests();
            return outputs({ sms: dashboardMessage({ box: input.box, expectedPhone: input.expectedPhone }) });
        case "add_box":
            return addBox(ownerId);
        case "boxes":
            return listBoxes(ownerId);
        case "test":
        case "stop_buzzer":
            return withSelectedBox(selectedBox, findBoxForBuzzer);
        case "config":
            return withSelectedBox(selectedBox, loadConfig);
        case "monitor":
            return withSelectedBox(selectedBox, box => rpc("pillbox_monitor", box));
        case "save_config":
            return withSelectedBox(selectedBox, saveConfig);
        case "load":
            return withSelectedBox(selectedBox, loadSchedule);
        case "save":
            return withSelectedBox(selectedBox, saveSchedule);
        default:
            return fail(400, "Yêu cầu không hợp lệ");
    }
}

// Dọn các bộ đếm hết hạn ngay trên tuyến HTTP. Lịch thuốc và SMS tự động đi tuyến riêng.
function takeRequest(key, limit, seconds) {
    const now = Date.now();
    const counters = context.get("requestCounters") || {};
    if (now >= (context.get("requestCountersSweepAt") || 0)) {
        for (const [id, counter] of Object.entries(counters)) {
            if (counter.until <= now) delete counters[id];
        }
        context.set("requestCountersSweepAt", now + 60000);
        context.set("requestCounters", counters);
    }
    let counter = counters[key];
    if (!counter || counter.until <= now) counter = counters[key] = { count: 0, until: now + seconds * 1000 };
    if (counter.count >= limit) return false;
    counter.count++;
    context.set("requestCounters", counters);
    return true;
}

function tooManyRequests() {
    return fail(429, "Bạn đã gửi quá nhiều yêu cầu. Vui lòng chờ rồi thử lại.");
}

// Phiên đăng nhập và nguồn HTTP
function readSessionId(cookie = "") {
    const match = cookie.match(/(?:^|;\s*)pillbox_sid=([a-f0-9-]{36})(?:;|$)/);
    return match ? match[1] : "";
}

function isDashboardRequest(headers) {
    const contentType = (headers["content-type"] || "").split(";")[0].trim();
    const sameOrigin = !headers.origin ||
        headers.origin === "http://" + headers.host ||
        headers.origin === "https://" + headers.host;
    return headers["x-pillbox"] === "1" && contentType === "application/json" && sameOrigin;
}

function logout() {
    delete sessions[sid];
    flow.set("sessions", sessions);
    return outputs({
        http: {
            ...dashboardMessage({ ok: true }),
            statusCode: 200,
            headers: { "Set-Cookie": "pillbox_sid=; HttpOnly; SameSite=Strict; Path=/api/pillbox; Max-Age=0" }
        }
    });
}

function authenticate() {
    const username = trimmed(input.username);
    if (!username || username.length > 50) return fail(400, "Kiểm tra tên đăng nhập");
    // Khoảng trắng có thể là một phần của mật khẩu.
    if (typeof input.password !== "string" || !input.password.length) {
        return fail(400, "Mật khẩu không được để trống");
    }

    const credentials = { p_username: username, p_password: input.password };
    if (op === "login") return rpc("pillbox_login", credentials);

    const fullName = trimmed(input.fullName);
    if (!fullName || fullName.length > 100) return fail(400, "Kiểm tra họ tên");
    return rpc("pillbox_register", { ...credentials, p_full_name: fullName });
}

// Đọc và tạo hộp theo chủ tài khoản lấy từ phiên.
function addBox(ownerId) {
    const name = trimmed(input.name);
    const device = trimmed(input.device);
    if (!name || name.length > 100) return fail(400, "Tên hộp phải có từ 1 đến 100 ký tự.");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(device)) return fail(400, "Mã thiết bị không hợp lệ.");

    return sendToDatabase("pillboxes?select=id,name,device_id", "POST", {
        user_id: ownerId, name, device_id: device
    });
}

function listBoxes(ownerId) {
    const path = "pillboxes?select=id,name,device_id&order=id&user_id=eq." + ownerId;
    return sendToDatabase(path, "GET");
}

function withSelectedBox(box, handler) {
    if (!Number.isSafeInteger(box.p_pillbox_id)) return fail(400, "Chưa chọn hộp");
    return handler(box);
}

function findBoxForBuzzer(box) {
    // Node phản hồi chỉ phát lệnh MQTT khi Supabase trả về đúng một hộp của người dùng.
    const path = "pillboxes?select=id,name,device_id&user_id=eq." + box.p_user_id +
        "&id=eq." + box.p_pillbox_id;
    return sendToDatabase(path, "GET");
}

// Cấu hình và lịch của hộp đang chọn
function loadConfig(box) {
    return rpc("pillbox_config", box);
}

function saveConfig(box) {
    const { threshold, onTime, windowMinutes } = input;
    const validTemperature = Number.isFinite(threshold) && threshold >= -273.15 &&
        threshold <= 125 && Number(threshold.toFixed(2)) === threshold;
    if (!validTemperature) {
        return fail(400, "Ngưỡng từ -273,15 đến 125°C, tối đa 2 chữ số thập phân.");
    }

    const validWindow = Number.isInteger(onTime) && Number.isInteger(windowMinutes) &&
        onTime >= 1 && windowMinutes > onTime && windowMinutes <= 2147483647;
    if (!validWindow) {
        return fail(400, "Nhập số phút nguyên dương. Hạn phản hồi phải lớn hơn mốc tính trễ.");
    }
    return rpc("pillbox_config", {
        ...box, p_temperature: threshold, p_on_time: onTime, p_window: windowMinutes
    });
}

function loadSchedule(box) {
    return rpc("pillbox_sync", box);
}

function saveSchedule(box) {
    const { rows, before } = input;
    if (!Array.isArray(before) || !Array.isArray(rows) || !rows.every(validDose)) {
        return fail(400, "Kiểm tra tên và giờ từng cữ");
    }
    // rows rỗng nghĩa là xóa hết lịch. before giúp phát hiện lịch bị sửa ở cửa sổ khác.
    return rpc("pillbox_sync", { ...box, p_rows: rows, p_before: before });
}

function validDose(dose) {
    return dose && (dose.id === null || Number.isSafeInteger(dose.id)) &&
        trimmed(dose.name).length > 0 && dose.name.length <= 100 &&
        typeof dose.time === "string" && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(dose.time);
}

function trimmed(value) {
    return typeof value === "string" ? value.trim() : "";
}

// Cổng ra của node, theo thứ tự từ trên xuống trong editor.
function outputs({ database = null, http = null, assistant = null, phone = null, sms = null }) {
    return [database, http, assistant, phone, sms];
}

// req/res nối với trình duyệt. Chỉ payload được gửi đi trong thân yêu cầu HTTP.
function dashboardMessage(payload) {
    return { source: "dashboard", op, sid, req: msg.req, res: msg.res, payload };
}

function rpc(name, params) {
    return sendToDatabase("rpc/" + name, "POST", params);
}

function sendToDatabase(endpoint, method, payload) {
    const headers = { apikey: apiKey, "Content-Type": "application/json" };
    if (op === "add_box") headers.Prefer = "return=representation";

    return outputs({
        database: {
            ...dashboardMessage(payload),
            method,
            url: supabaseUrl + "/rest/v1/" + endpoint,
            headers,
            requestTimeout: 9000,
            followRedirects: false
        }
    });
}

function fail(statusCode, error) {
    return outputs({
        http: {
            ...dashboardMessage({ error }),
            statusCode,
            headers: { "Cache-Control": "no-store" }
        }
    });
}

function askAssistant() {
    const question = trimmed(input.question);
    if (!question || question.length > 500) return fail(400, "Nhập câu hỏi từ 1 đến 500 ký tự.");
    return outputs({ assistant: dashboardMessage({ question, box: input.box }) });
}
