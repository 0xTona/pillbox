// Supabase REST giữ source và op, thay payload bằng kết quả và thêm statusCode.
// dashboard → trả HTTP, timer/check_due → kiểm tra còi và SMS, mqtt/lid_open → cập nhật trạng thái.
// Cổng 1 → Phản hồi riêng   Cổng 2 → còi MQTT và Debug   Cổng 3 → SMS Android
// createSession() tạo phiên trong flow.get("sessions") khi đăng nhập thành công.

const { source, op, statusCode, payload } = msg;
const querySucceeded = statusCode === 200 && Array.isArray(payload);
return routeResult();

function routeResult() {
    switch (source) {
        case "timer":
            if (op !== "check_due" || msg.req || msg.res) return null;
            return handleDueDoses();
        case "mqtt":
            if (msg.req || msg.res) return null;
            if (op === "lid_open") return reportLidEvent();
            if (op === "temperature") {
                reportDeviceRequest("nhiệt độ", statusCode === 200);
                return null;
            }
            if (op === "device_config") return publishDeviceConfig();
            return null;
        case "dashboard":
            if (!msg.req) return null;
            return handleDashboardResult();
        default:
            return null;
    }
}

function outputs({ http = null, buzzers = null, sms = null }) {
    return [http, buzzers, sms];
}

function handleDashboardResult() {
    // INSERT hộp trả HTTP 201. Các yêu cầu đọc và RPC trả HTTP 200.
    if (op === "add_box") return handleNewBox();
    if (op === "monitor") return monitorReply();
    if (!querySucceeded) return databaseError();
    if (op === "register") return handleRegistration();
    if (op === "login") return createSession();

    const user = activeSession();
    if (!user) return fail(401, "Phiên đã hết hạn");

    switch (op) {
        case "boxes":
            return reply(200, { name: user.name, boxes: payload });
        case "config":
        case "save_config":
            if (payload.length !== 1) return fail(403, "Không tìm thấy hộp thuộc tài khoản này");
            return reply(200, { settings: payload[0] });
        case "test":
        case "stop_buzzer":
            if (payload.length !== 1) return fail(403, "Không tìm thấy hộp thuộc tài khoản này");
            if (flow.get("mqttConnected") !== true) return fail(503, "Node-RED chưa kết nối Mosquitto. Kiểm tra broker MQTT.");
            return outputs({
                http: httpMessage(200, { ok: true }),
                buzzers: buzzerCommand(payload[0].device_id, op === "test" ? "TEST" : "OFF")
            });
        case "load":
        case "save":
            return scheduleReply();
        default:
            return fail(400, "Yêu cầu không hợp lệ");
    }
}

// Đăng ký chỉ tạo tài khoản. Đăng nhập mới tạo phiên.
function handleRegistration() {
    if (payload[0]?.registered === false) return fail(409, "Tên đăng nhập đã được sử dụng");
    if (payload[0]?.registered !== true) return fail(502, "Chưa xác nhận được việc tạo tài khoản");
    return reply(201, { ok: true });
}

function createSession() {
    const user = payload[0];
    if (!user) return fail(401, "Tên đăng nhập hoặc mật khẩu không đúng");

    const lifetimeSeconds = 8 * 60 * 60;
    const sessions = flow.get("sessions") || {};
    delete sessions[msg.sid];
    sessions[user.sid] = {
        id: user.user_id,
        name: user.full_name,
        until: Date.now() + lifetimeSeconds * 1000
    };
    flow.set("sessions", sessions);

    const cookie = "pillbox_sid=" + user.sid + "; HttpOnly; SameSite=Strict; Path=/api/pillbox" +
        "; Max-Age=" + lifetimeSeconds + (msg.req.secure ? "; Secure" : "");
    return reply(200, { ok: true }, cookie);
}

// Trong lúc chờ Supabase, người dùng có thể đã đăng xuất.
function activeSession() {
    const user = flow.get("sessions")?.[msg.sid];
    return user && user.until > Date.now() ? user : null;
}

function handleNewBox() {
    if (!activeSession()) return fail(401, "Phiên đã hết hạn");
    if (payload?.code === "23505") {
        return fail(409, "Mã thiết bị đã được sử dụng. Hãy kiểm tra lại mã ESP32.");
    }
    if (statusCode !== 201 || !Array.isArray(payload) || payload.length !== 1 ||
        !Number.isSafeInteger(payload[0].id)) {
        return fail(502, "Chưa xác nhận được việc thêm hộp. Kiểm tra kết nối Supabase.");
    }
    const { id, name, device_id } = payload[0];
    return reply(201, { box: { id, name, device_id } });
}

function scheduleReply() {
    const rows = payload.map(dose => ({
        id: dose.id,
        name: dose.name,
        time: dose.scheduled_time.slice(0, 5)
    }));
    return reply(200, { rows });
}

// Mỗi thiết bị chỉ nhận một lệnh còi cho cùng một phút, kể cả khi trùng cữ.
function handleDueDoses() {
    if (!querySucceeded) {
        node.status({ fill: "red", shape: "ring", text: "Lỗi tải lịch " + statusCode });
        return null;
    }

    const lastMinute = context.get("last") || {};
    const commands = [];
    for (const dose of payload) {
        const device = "device:" + dose.device_id;
        if (lastMinute[device] === dose.minute_key) continue;
        lastMinute[device] = dose.minute_key;
        commands.push(buzzerCommand(dose.device_id));
    }
    context.set("last", lastMinute);
    node.status({ fill: "green", shape: "dot", text: "Đã đọc lịch" });

    // Cảnh báo của cữ trước có thể đang chờ dù phút này không có lệnh còi.
    return outputs({
        buzzers: commands,
        sms: { source: "timer", op: "dispatch", payload: {} }
    });
}

function buzzerCommand(deviceId, action = "ON") {
    return {
        source,
        op: action === "OFF" ? "buzzer_off" : "buzzer_on",
        topic: "pillbox/" + deviceId + "/buzzer/cmd",
        payload: action,
        qos: 1,
        retain: false
    };
}

function reportLidEvent() {
    reportDeviceRequest("mở nắp", querySucceeded);
    return null;
}

function reportDeviceRequest(label, ok) {
    node.status({
        fill: ok ? "green" : "red",
        shape: "dot",
        text: (ok ? "Đã xử lý " : "Lỗi ghi ") + label
    });
}

function publishDeviceConfig() {
    if (!querySucceeded || payload.length !== 1 || !/^[A-Za-z0-9_-]{1,100}$/.test(msg.deviceId)) return null;
    const { temperature_threshold, response_window_minutes } = payload[0];
    return outputs({
        buzzers: {
            topic: "pillbox/" + msg.deviceId + "/config",
            payload: JSON.stringify({ temperature_threshold, response_window_minutes }),
            qos: 1, retain: true
        }
    });
}

function monitorReply() {
    if (!activeSession()) return fail(401, "Phiên đã hết hạn");
    if (Number(statusCode) === 404) return fail(503, "Cần chạy monitoring.sql trên Supabase");
    if (statusCode !== 200 || !payload || typeof payload.device_id !== "string") return databaseError();
    const mqttConnected = flow.get("mqttConnected") === true;
    const device = (flow.get("deviceStatus") || {})["device:" + payload.device_id];
    const online = Boolean(mqttConnected && device?.online && Date.now() - device.receivedAt <= 35000);
    const heartbeatState = !mqttConnected ? "broker_offline"
        : !device ? "waiting"
        : !device.online ? "offline"
        : online ? "online" : "expired";
    return reply(200, {
        ...payload,
        mqttConnected,
        device: {
            online, heartbeatState, lastHeartbeatAt: device?.lastHeartbeatAt || null,
            lid: online ? device.lid : "unknown", ledOn: online ? device.ledOn : null
        }
    });
}

// Tạo phản hồi mới để không chuyển header và dữ liệu nội bộ của Supabase về trình duyệt.
function httpMessage(code, body, cookie) {
    const headers = { "Cache-Control": "no-store" };
    if (cookie) headers["Set-Cookie"] = cookie;
    return { source, op, req: msg.req, res: msg.res, statusCode: code, payload: body, headers };
}

function reply(code, body, cookie) {
    return outputs({ http: httpMessage(code, body, cookie) });
}

function fail(code, error) {
    return reply(code, { error });
}

function databaseError() {
    if (op === "register" && Number(statusCode) === 404) {
        return fail(503, "Cần chạy phần pillbox_register trong pillbox.sql trên Supabase");
    }
    if (payload?.code === "42501") return fail(403, "Bạn không sở hữu hộp này");
    if (payload?.code === "P0001") return fail(409, "Lịch đã đổi. Tải lại trước khi lưu.");
    return fail(502, "Không đọc được Supabase. Kiểm tra pillbox.sql và .env.");
}
