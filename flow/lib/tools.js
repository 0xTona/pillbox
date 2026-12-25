// Mỗi câu hỏi có phiên, hộp đang chọn và dữ liệu tạm riêng.
function createTools({ session, box, now = Date.now, db, cache = {} }) {
    const time = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" };
    const filters = {
        name: { type: "string", minLength: 1, maxLength: 100, description: "Một phần tên cữ, giữ dấu tiếng Việt." },
        from_time: { ...time, description: "Từ HH:mm, tính cả mốc này." },
        to_time: { ...time, description: "Đến HH:mm, tính cả mốc này. Có thể qua nửa đêm." }
    };

    const zone = "Asia/Ho_Chi_Minh";
    const clock = new Intl.DateTimeFormat("sv-SE", {
        timeZone: zone, dateStyle: "short", timeStyle: "medium", hourCycle: "h23"
    });
    function vietnamTime(value) {
        return clock.format(value).replace(" ", "T") + "+07:00";
    }

    // Chỉ đổi mốc có múi giờ. Lịch HH:mm và local_date đã là giờ Việt Nam.
    function localizeTimes(record) {
        if (!record) return record;
        const local = { ...record };
        for (const [key, value] of Object.entries(record)) {
            if (key !== "as_of" && key !== "last_heartbeat" && !key.endsWith("_at")) continue;
            if (typeof value !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(value)) continue;
            local[key] = vietnamTime(Date.parse(value));
        }
        return local;
    }

    async function getStatus() {
        cache.status ??= await db.readStatus(userId, box);
        return {
            ...localizeTimes(cache.status), time_zone: zone,
            latest_sample_in_24h: localizeTimes(cache.status.latest_sample_in_24h),
            pending_dose: localizeTimes(cache.status.pending_dose)
        };
    }
    const date = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" };
    const dates = {
        from_date: { ...date, description: "Ngày đầu YYYY-MM-DD, giờ Việt Nam." },
        to_date: { ...date, description: "Ngày cuối, tính cả ngày này. Mặc định hôm nay." }
    };
    const sources = {
        medication: { table: "medication_logs", time: "scheduled_at",
            columns: "schedule_name,scheduled_at,alarm_at,opened_at,missed_at,status,delay_minutes" },
        daily: { table: "pillbox_daily_stats", time: "local_date",
            columns: "local_date,on_time_count,late_count,missed_count,pending_count,avg_delay_minutes" },
        temperature: { table: "temperature_logs", time: "measured_at",
            columns: "measured_at,temperature_c,humidity_pct,threshold_at_measurement,over_threshold" },
        alerts: { table: "notification_logs", time: "requested_at",
            columns: "requested_at,dispatched_at,status,medication_log_id" }
    };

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

    function dateRange({ from_date, to_date }, defaultDays) {
        const today = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(now());
        const last = to_date || today;
        const dayMs = 86400000;
        const end = Date.parse(last + "T00:00:00Z");
        const start = from_date ? Date.parse(from_date + "T00:00:00Z") : end - (defaultDays - 1) * dayMs;
        const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end ||
            end - start >= 31 * dayMs || last > today || isoDay(end) !== last ||
            (from_date && isoDay(start) !== from_date)) return null;
        return { first: isoDay(start), last, exclusiveEnd: isoDay(end + dayMs) };
    }

    function historyTool(description, kind, summarize, defaultDays = 7) {
        return {
            description: description + " Tối đa 31 ngày, mặc định " + defaultDays + " ngày gần nhất.",
            properties: dates, needsBox: true,
            async run(args) {
                const range = dateRange(args, defaultDays);
                if (!range) return { error: "INVALID_DATE_RANGE", max_days: 31 };
                const suffix = kind === "daily" ? "" : "T00:00:00+07:00";
                const limit = summarize ? (kind === "daily" ? 31 : 50001) : 31;
                const key = [kind, range.first, range.last, limit].join("/");
                cache[key] ??= await db.readRows(userId, box, sources[kind],
                    range.first + suffix, range.exclusiveEnd + suffix, limit);
                const rows = cache[key];
                const period = { time_zone: zone, from_date: range.first, to_date: range.last };
                if (summarize) {
                    if (rows.length > 50000) return { error: "TOO_MANY_SAMPLES" };
                    return { ...period, ...summarize(rows) };
                }
                const logs = rows.slice(0, 30).map(localizeTimes);
                return { ...period, has_more: rows.length > 30, logs: kind === "alerts"
                    ? logs.map(({ medication_log_id, ...row }) => ({
                        ...row, type: medication_log_id == null ? "test" : "missed_dose"
                    })) : logs };
            }
        };
    }

    function medicationStats(days) {
        const sum = field => days.reduce((total, day) => total + Number(day[field]), 0);
        const on_time = sum("on_time_count"), late = sum("late_count"), missed = sum("missed_count");
        const completed = on_time + late + missed;
        const delay = days.reduce((total, day) => total +
            Number(day.avg_delay_minutes) * (Number(day.on_time_count) + Number(day.late_count)), 0);
        return {
            on_time, late, missed, pending: sum("pending_count"),
            on_time_percent_of_completed: completed ? +(100 * on_time / completed).toFixed(2) : null,
            avg_delay_minutes: on_time + late ? +(delay / (on_time + late)).toFixed(2) : null
        };
    }

    function temperatureStats(rows) {
        if (!rows.length) return { samples: 0 };
        let min = Infinity, max = -Infinity, sum = 0, hot = 0;
        for (const row of rows) {
            min = Math.min(min, row.temperature_c);
            max = Math.max(max, row.temperature_c);
            sum += Number(row.temperature_c);
            if (row.over_threshold) hot++;
        }
        return { samples: rows.length, min_c: min, max_c: max,
            average_c: +(sum / rows.length).toFixed(2), above_threshold_samples: hot };
    }

    // Đăng ký mô tả, tham số và hàm xử lý của từng tool tại một chỗ.
    const registry = {
        get_current_time: {
            description: "Xem ngày và giờ hiện tại ở Việt Nam (UTC+7), kể cả khi chưa chọn hộp.",
            properties: {},
            run: () => ({ time_zone: zone, current_time: vietnamTime(now()) })
        },
        get_pillbox_status: {
            description: "Trạng thái kết nối, nắp, LED, cấu hình, mẫu nhiệt ẩm mới nhất trong 24 giờ và cữ đang chờ.",
            properties: {}, needsBox: true,
            run: getStatus
        },
        get_medication_logs: historyTool("30 cữ gần nhất, trạng thái, lúc nhắc và mở nắp.", "medication"),
        get_medication_statistics: historyTool("Tổng cữ đúng giờ, trễ, bỏ, chờ, tỷ lệ và độ trễ.", "daily", medicationStats),
        get_medication_trends: historyTool("Xu hướng theo từng ngày có cữ, số lượng và độ trễ.", "daily",
            days => ({ days })),
        get_temperature_logs: historyTool("30 mẫu nhiệt độ, độ ẩm và vượt ngưỡng mới nhất.", "temperature", null, 1),
        get_temperature_statistics: historyTool("Nhiệt độ thấp nhất, cao nhất, trung bình và số mẫu vượt ngưỡng.",
            "temperature", temperatureStats, 1),
        get_alert_logs: historyTool("30 SMS gần nhất gồm cảnh báo bỏ cữ và tin thử, trạng thái gửi.", "alerts"),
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
            return { error: "UNKNOWN_TOOL" };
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
