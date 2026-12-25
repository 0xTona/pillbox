// dashboard/notify → gửi thử cho tài khoản đang đăng nhập và trả HTTP.
// timer/dispatch → lấy một cảnh báo đang chờ, chỉ báo kết quả dưới node.
// Cả hai đều lấy số nhận từ Supabase. Sửa lời nhắn trong composeMessage().

const automatic = msg.source === "timer" && msg.op === "dispatch";
const manual = msg.source === "dashboard" && msg.op === "notify";
if (msg.req && !manual) return httpReply(401, { error: "Yêu cầu SMS không hợp lệ." });
if (!manual && !automatic) return null;
if (automatic && (msg.req || msg.res)) return null;
if (manual && !msg.req) return null;

const params = {};
let expectedPhone;
if (manual) {
    const user = flow.get("sessions")?.[msg.sid];
    if (!Number.isSafeInteger(user?.id) || user.until <= Date.now()) return finish(401, "Phiên đã hết hạn.");
    if (!Number.isSafeInteger(msg.payload.box)) return finish(400, "Hãy chọn hộp thuốc.");
    if (msg.payload.expectedPhone !== undefined) {
        expectedPhone = normalizePhone(msg.payload.expectedPhone);
        if (!expectedPhone) return finish(400, "Số nhận SMS thử không hợp lệ.");
    }
    params.p_user_id = user.id;
    params.p_pillbox_id = msg.payload.box;
}

// Một lần xử lý cho mỗi tài khoản và một lần riêng cho hàng đợi tự động.
const lock = automatic ? "smsDispatch" : "smsUser_" + params.p_user_id;
if (flow.get(lock)) return automatic ? null : finish(409, "Đang xử lý yêu cầu SMS.");
flow.set(lock, true);
try {
    const gateway = readGateway();
    if (!gateway) return finish(503, "Chưa cấu hình đầy đủ SMS Gateway trong .env.");

    const job = await claimJob(params);
    if (!job) return automatic ? null : finish(502, "Không tạo được yêu cầu gửi SMS.");
    if (expectedPhone && job.recipient !== expectedPhone) {
        await supabase("notification_logs?id=eq." + job.log_id + "&select=id", "PATCH", {
            status: "failed", error_message: "Test cancelled: recipient changed"
        });
        return finish(409, "Số nhận đã thay đổi. Tải lại dashboard rồi xác nhận số mới.");
    }

    const text = composeMessage(job);
    const result = await sendSms(gateway, job.recipient, text);
    return await saveResult(job.log_id, result);
} catch {
    return finish(503, "Kiểm tra cấu hình SMS, kết nối Supabase, quyền sở hữu hộp và số nhận.");
} finally {
    flow.set(lock, undefined);
}

function composeMessage(job) {
    if (automatic) return "Từ " + job.alarm_time + " chưa thấy hộp thuốc " + job.box_id + " được mở!";
    return "Hop thuoc " + job.box_id + ": tin nhan thu tu Dashboard.";
}

// Kiểm tra kết nối đã cấu hình trước khi lấy tin khỏi hàng đợi.
function readGateway() {
    const config = readConfig();
    const url = config("SMS_GATEWAY_URL")?.trim().replace(/\/+$/, "");
    const username = config("SMS_GATEWAY_USERNAME");
    const password = config("SMS_GATEWAY_PASSWORD");
    const sim = config("SMS_SIM_NUMBER");
    if (!url || !username || !password) return null;

    const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
    if (sim === "app") {
        const cert = config("SMS_GATEWAY_CERT");
        if (!cert || username !== "pillbox" || !phoneAddress(url)) return null;
        return { url, authorization, cert };
    }
    if (![1, 2, 3].includes(Number(sim))) return null;
    return { url, authorization, sim: Number(sim) };
}

function phoneAddress(url) {
    const host = /^https:\/\/([0-9.]+):8443$/.exec(url)?.[1];
    return net.isIPv4(host) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

async function claimJob(params) {
    const [job] = await claimFromSupabase(params);
    if (!job) return null;
    if (!job.recipient || normalizePhone(job.recipient) !== job.recipient ||
        !Number.isSafeInteger(job.log_id) || !Number.isSafeInteger(job.box_id)) {
        throw new Error("Dữ liệu SMS không hợp lệ.");
    }
    return job;
}

// Một số bản pillbox_sms cũ cần p_allowed. Chỉ thử chữ ký còn lại nếu RPC không tồn tại.
async function claimFromSupabase(params) {
    const legacy = context.get("legacySms") === true;
    try {
        return await callSmsRpc(params, legacy);
    } catch (error) {
        if (error.code !== "PGRST202") throw error;
        const rows = await callSmsRpc(params, !legacy);
        context.set("legacySms", !legacy);
        return rows;
    }
}

async function callSmsRpc(params, legacy) {
    if (!legacy) return supabase("rpc/pillbox_sms", "POST", params);
    const [row] = automatic
        ? await supabase("notification_logs?select=recipient&status=eq.queued&order=id.asc&limit=1")
        : await supabase("users?select=phone_number&id=eq." + params.p_user_id);
    const phone = normalizePhone(row?.recipient ?? row?.phone_number);
    return supabase("rpc/pillbox_sms", "POST", { ...params, p_allowed: phone ? [phone] : [] });
}

async function sendSms(gateway, recipient, text) {
    const unknown = { status: "unknown", provider_message_id: null, error_message: "Unconfirmed" };
    const failed = { status: "failed", provider_message_id: null, error_message: "Gateway rejected" };
    try {
        const options = {
            method: "POST", timeout: 12000,
            headers: { Authorization: gateway.authorization },
            data: { phoneNumbers: [recipient], textMessage: { text }, simNumber: gateway.sim }
        };
        if (gateway.cert) {
            // Chỉ tin chứng chỉ đã ghép nối khi kết nối đến app Hộp thuốc SMS.
            const cert = new nodeCrypto.X509Certificate(Buffer.from(gateway.cert, "base64"));
            options.tls = { ca: cert.toString(), servername: "pillbox.local", rejectUnauthorized: true, agent: false };
            options.maxLength = 2048;
        } else if (gateway.url.startsWith("http://")) {
            options.transport = http;
        }

        const response = await requestJson(gateway.url + "/message", options);
        if (response.status >= 400 && response.status < 500) return failed;
        if (!response.ok || (gateway.cert && response.status !== 202)) return unknown;
        const body = response.json();
        if (body.state === "Failed") return failed;
        if (!body.id) return unknown;
        return { status: "accepted", provider_message_id: String(body.id), error_message: null };
    } catch {
        // Mất kết nối có thể xảy ra sau khi điện thoại đã nhận tin. Không tự gửi lại.
        return unknown;
    }
}

async function saveResult(logId, result) {
    try {
        const rows = await supabase("notification_logs?id=eq." + logId + "&select=id", "PATCH", result);
        if (rows.length !== 1) throw new Error("Thiếu bản ghi SMS.");
    } catch {
        return finish(502, "Chưa lưu được kết quả. Kiểm tra gateway trước khi gửi lại.");
    }
    if (result.status === "accepted") return finish(200, "Gateway đã nhận yêu cầu gửi SMS.");
    if (result.status === "failed") return finish(502, "Gateway từ chối SMS.");
    return finish(502, "Chưa rõ kết quả. Kiểm tra điện thoại trước khi gửi lại.");
}

function finish(status, message) {
    node.status({ fill: status === 200 ? "green" : "red", shape: "dot", text: message });
    if (automatic) return null;
    return httpReply(status, status === 200 ? { message } : { error: message });
}
