// Mỗi câu hỏi có phiên, hộp đang chọn và dữ liệu tạm riêng.
function createTools({ session, box, now = Date.now, db, cache = {} }) {
    const time = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" };
    const filters = {
        name: { type: "string", minLength: 1, maxLength: 100, description: "Một phần tên cữ, giữ dấu tiếng Việt." },
        from_time: { ...time, description: "Từ HH:mm, tính cả mốc này." },
        to_time: { ...time, description: "Đến HH:mm, tính cả mốc này. Có thể qua nửa đêm." }
    };

    // Các tên dành cho chức năng chưa triển khai, không gửi cho AI.
    const pending = new Set([
        "get_pillbox_status", "get_medication_logs", "get_medication_statistics",
        "get_medication_trends", "get_temperature_logs", "get_temperature_statistics",
        "get_alert_logs"
    ]);

    const zone = "Asia/Ho_Chi_Minh";

    function currentUser() {
        const user = session();
        if (!Number.isSafeInteger(user?.id) || user.id < 1 ||
            !Number.isFinite(user.until) || user.until <= now())
            throw new Error("Phiên đã hết hạn. Vui lòng đăng nhập lại.");
        return user.id;
    }
    const userId = currentUser();
    function checkSession() {
        if (currentUser() !== userId) throw new Error("Phiên đã thay đổi.");
    }

    async function getPillboxes() {
        cache.boxes ??= await db.listBoxes(userId);
        return { boxes: cache.boxes.map(b => ({
            name: b.name,
            schedule_count: b.medication_schedules[0].count
        })) };
    }

    // Hai tool dùng chung lịch của hộp đã chọn trên Dashboard.
    async function loadDoses() {
        if (!cache.doses) {
            const rows = await db.readSchedule(userId, box);
            cache.doses = rows.map(row => ({ name: row.name, time: row.scheduled_time.slice(0, 5) }));
        }
        return cache.doses;
    }

    async function getSchedules({ name = "", from_time = "00:00", to_time = "23:59" }) {
        const rows = await loadDoses();
        const fold = text => text.normalize("NFC").toLocaleLowerCase("vi-VN");
        const query = fold(name.trim());
        const schedules = rows.filter(row => {
            if (!fold(row.name).includes(query)) return false;
            if (from_time <= to_time) return row.time >= from_time && row.time <= to_time;
            return row.time >= from_time || row.time <= to_time;
        });
        return { time_zone: zone, count: schedules.length, schedules };
    }

    async function getNextDose() {
        return nextDose(await loadDoses(), now(), zone);
    }

    // Đăng ký mô tả, tham số và hàm xử lý của từng tool tại một chỗ.
    const registry = {
        get_pillboxes: {
            description: "Liệt kê các hộp của tài khoản và số cữ đã đặt của từng hộp.",
            properties: {},
            run: getPillboxes
        },
        get_schedules: {
            description: "Tra lịch hằng ngày của hộp đang chọn.",
            properties: filters,
            needsBox: true,
            run: getSchedules
        },
        get_next_dose: {
            description: "Tìm tất cả cữ gần nhất của hộp đang chọn từ phút hiện tại theo giờ Việt Nam.",
            properties: {},
            needsBox: true,
            run: getNextDose
        }
    };

    // AI chỉ nhận mô tả và các tham số được phép truyền.
    const definitions = Object.entries(registry).map(([name, tool]) => ({
        type: "function",
        function: {
            name, description: tool.description,
            parameters: { type: "object", properties: tool.properties, additionalProperties: false, required: [] }
        }
    }));

    async function execute(name, args = {}) {
        checkSession();
        if (typeof name !== "string" || !Object.hasOwn(registry, name))
            return { error: pending.has(name) ? "NOT IMPLEMENTATION" : "UNKNOWN_TOOL" };
        const tool = registry[name];
        if (!validArguments(args, tool.properties)) return { error: "INVALID_ARGUMENTS" };
        if (tool.needsBox && (!Number.isSafeInteger(box) || box < 1)) return { error: "NO_BOX_SELECTED" };

        const result = await tool.run(args);
        checkSession();
        return result;
    }

    return { definitions, execute };
}

function validArguments(args, properties) {
    if (!args || typeof args !== "object" || Array.isArray(args)) return false;
    return Object.entries(args).every(([key, value]) => {
        if (!Object.hasOwn(properties, key) || typeof value !== "string") return false;
        const rule = properties[key];
        if (rule.pattern) return new RegExp(rule.pattern).test(value);
        return value.trim().length >= rule.minLength && value.length <= rule.maxLength;
    });
}

function minuteOfDay(hhmm) {
    const [hour, minute] = hhmm.split(":").map(Number);
    return hour * 60 + minute;
}

// Tính theo phút như bộ lập lịch. Nếu hai cữ trùng giờ thì giữ cả hai.
// Dịch đồng hồ tới cữ gần nhất trước khi lấy ngày để xử lý cả giao thừa.
function nextDose(rows, now, zone) {
    const clock = new Intl.DateTimeFormat("sv-SE", {
        timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    });
    const local = clock.format(now);
    const minute = minuteOfDay(local.slice(-5));
    let wait = Infinity;
    let doses = [];
    for (const row of rows) {
        const delta = (minuteOfDay(row.time) - minute + 1440) % 1440;
        if (delta < wait) {
            wait = delta;
            doses = [];
        }
        if (delta === wait) doses.push(row);
    }

    return {
        time_zone: zone, as_of: local, doses,
        scheduled_at: doses.length ? clock.format(now + wait * 60000) : null,
        minutes_until: doses.length ? wait : null
    };
}

// Ghép kết quả với đúng yêu cầu khi mô hình gọi nhiều tool cùng lúc.
async function handleCall(call, execute) {
    const { name, arguments: raw } = call.function;
    let args;
    try {
        args = JSON.parse(raw);
    } catch {
        return { role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "INVALID_ARGUMENTS" }) };
    }
    const result = await execute(name, args);
    return { role: "tool", tool_call_id: call.id, content: JSON.stringify(result) };
}

module.exports = { createTools, handleCall };
