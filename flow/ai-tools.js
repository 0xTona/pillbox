// chat → tạo danh sách tool và bắt đầu câu hỏi. Chưa truy vấn dữ liệu ở bước này.
// run_tools → chạy các tool OpenRouter yêu cầu, ghép kết quả vào đúng câu hỏi.
// Cổng 1 → ask_model. Cổng 2 → trả lỗi cho Dashboard.

if (msg.source !== "dashboard" || !msg.req) return null;
if (!["chat", "run_tools"].includes(msg.op)) return null;

const user = readSession();
if (!user) return fail(401, "Phiên đã hết hạn. Vui lòng đăng nhập lại.");

try {
    if (msg.op === "chat") {
        const { question, box } = msg.payload;
        msg.chat = { owner: user.id, question, box, turn: 0, messages: [], cache: {} };
    }

    // Chỉ lưu dữ liệu tạm trên msg của câu hỏi này. Không gửi cache hay mã người dùng cho AI.
    const chat = msg.chat;
    const { definitions, execute } = createTools({
        session: readSession, box: chat.box, cache: chat.cache,
        db: { listBoxes, readSchedule, readStatus, readRows }
    });

    if (msg.op === "run_tools") {
        for (const call of msg.payload.calls) {
            const result = await handleCall(call, execute);
            chat.messages.push(result);
        }
    }

    msg.op = "ask_model";
    msg.payload = { tools: definitions };
    return [msg, null];
} catch {
    if (!readSession()) return fail(401, "Phiên đã hết hạn. Vui lòng đăng nhập lại.");
    return fail(502, "Không tra cứu được dữ liệu hộp thuốc. Vui lòng thử lại.");
}

function readSession() {
    const session = flow.get("sessions")?.[msg.sid];
    if (!session || session.until <= Date.now()) return null;
    if (msg.chat && session.id !== msg.chat.owner) return null;
    return session;
}

function fail(status, error) {
    return [null, httpReply(status, { error })];
}

function listBoxes(userId) {
    const path = "pillboxes?select=name,medication_schedules(count)&order=id&user_id=eq." + userId;
    return querySupabase(path);
}

function readSchedule(userId, box) {
    // Không truyền p_rows nên RPC chỉ đọc lịch sau khi kiểm tra chủ hộp.
    return querySupabase("rpc/pillbox_sync", { p_user_id: userId, p_pillbox_id: box });
}

async function readStatus(userId, box) {
    const data = await querySupabase("rpc/pillbox_monitor", { p_user_id: userId, p_pillbox_id: box });
    const device = flow.get("deviceStatus")?.["device:" + data.device_id];
    const broker = flow.get("mqttConnected") === true;
    const online = Boolean(broker && device?.online && Date.now() - device.receivedAt <= 35000);
    const { temperature_threshold, on_time_minutes, response_window_minutes } = data.settings;
    return {
        as_of: data.now, broker_connected: broker, online,
        last_heartbeat: device?.lastHeartbeatAt ? new Date(device.lastHeartbeatAt).toISOString() : null,
        lid: online ? device.lid : "unknown", led_on: online ? device.ledOn : null,
        temperature_threshold, on_time_minutes, response_window_minutes,
        latest_sample_in_24h: data.temperatures.at(-1) ?? null, pending_dose: data.active
    };
}

// Chỉ dùng tên bảng và cột trong mã máy chủ. Lọc chủ hộp trên từng trang dữ liệu.
async function readRows(userId, box, source, start, end, limit) {
    const { table, columns, time } = source;
    const daily = table === "pillbox_daily_stats";
    const owner = daily ? "user_id" : "pillboxes.user_id";
    const select = columns + (daily ? "" : ",pillboxes!inner(id)");
    const order = time + (daily ? ".asc" : ".desc,id.desc");
    const path = table + "?select=" + select + "&pillbox_id=eq." + box +
        "&" + owner + "=eq." + userId + "&order=" + order +
        "&" + time + "=gte." + encodeURIComponent(start) +
        "&" + time + "=lt." + encodeURIComponent(end);
    const rows = [];
    while (rows.length < limit) {
        if (!readSession()) throw new Error("Session expired");
        const size = Math.min(1000, limit - rows.length);
        const page = await querySupabase(path + "&limit=" + size + "&offset=" + rows.length);
        if (!page.length) break;
        for (const row of page) {
            delete row.pillboxes;
            rows.push(row);
        }
        // Supabase có thể giới hạn số dòng mỗi trang thấp hơn size.
        if (page.length < size && limit <= 31) break;
    }
    return rows;
}

async function querySupabase(path, data) {
    const url = env.get("SUPABASE_URL") + "/rest/v1/" + path;
    const response = await requestJson(url, {
        method: data ? "POST" : "GET",
        headers: { apikey: env.get("SUPABASE_SECRET_KEY") },
        data
    });
    if (!response.ok) throw new Error("Supabase");
    return response.json();
}
