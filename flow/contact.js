// dashboard/read_phone → đọc số của tài khoản đang đăng nhập.
// dashboard/save_phone → lưu số mới hoặc gỡ số nếu phone là null.
// Cổng 1 → trả số đã lưu cho Dashboard. Thao tác này không liên hệ điện thoại.

if (msg.source !== "dashboard" || !msg.req) return null;
if (!["read_phone", "save_phone"].includes(msg.op)) return null;

const user = flow.get("sessions")?.[msg.sid];
if (!Number.isSafeInteger(user?.id) || user.until <= Date.now()) {
    return httpReply(401, { error: "Phiên đã hết hạn." });
}

const path = "users?select=phone_number&id=eq." + user.id;
const saving = msg.op === "save_phone";
const phone = normalizePhone(msg.payload.phone);
if (saving && msg.payload.phone !== null && !phone) {
    return httpReply(400, { error: "Nhập số di động Việt Nam bắt đầu bằng 0 hoặc +84." });
}

// Trong lúc lưu số, chặn cả yêu cầu gửi thử trên cùng tài khoản.
const lock = "smsUser_" + user.id;
if (flow.get(lock)) return httpReply(409, { error: "Đang xử lý yêu cầu SMS." });
flow.set(lock, true);
try {
    const rows = saving
        ? await supabase(path, "PATCH", { phone_number: phone })
        : await supabase(path);
    if (rows.length !== 1) throw new Error("Không tìm thấy tài khoản.");
    const rawCost = String(env.get("SMS_COST_PER_MESSAGE_VND") ?? "").trim();
    const cost = Number(rawCost);
    const smsCostVnd = /^\d+$/.test(rawCost) && Number.isSafeInteger(cost) ? cost : null;
    return httpReply(200, { phone: rows[0].phone_number, smsCostVnd });
} catch {
    return httpReply(503, { error: "Không truy cập được số điện thoại trên Supabase." });
} finally {
    flow.set(lock, undefined);
}
