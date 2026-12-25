// Inject mỗi giây → pillbox_due() ghi bỏ cữ, xếp SMS và tìm cữ đến giờ.
// Mỗi nhịp dọn phiên hết hạn rồi gọi pillbox_due() để tìm các hộp đến giờ.
// Supabase trả danh sách { device_id, minute_key } cho handleDueDoses() ở response.js.

if (msg.source !== "timer" || msg.op !== "check_due") return null;
if (msg.req || msg.res) return null;

removeExpiredSessions();
return checkDueDoses();

function checkDueDoses() {
    const baseUrl = env.get("SUPABASE_URL") || "";
    const apiKey = env.get("SUPABASE_SECRET_KEY");
    if (!apiKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(baseUrl)) return null;

    return {
        source: "timer",
        op: "check_due",
        method: "POST",
        url: baseUrl + "/rest/v1/rpc/pillbox_due",
        headers: { apikey: apiKey, "Content-Type": "application/json" },
        payload: {},
        requestTimeout: 9000,
        followRedirects: false
    };
}

// Dọn cả khi không có ai mở Dashboard. Mỗi yêu cầu HTTP vẫn kiểm tra thời hạn riêng.
function removeExpiredSessions() {
    const sessions = flow.get("sessions") || {};
    const now = Date.now();
    let changed = false;
    for (const sid of Object.keys(sessions)) {
        if (sessions[sid].until <= now) {
            delete sessions[sid];
            changed = true;
        }
    }
    if (changed) flow.set("sessions", sessions);
}
