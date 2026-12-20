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
        db: { listBoxes, readSchedule }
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
