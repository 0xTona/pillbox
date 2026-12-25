function pillboxDuration(minutes) {
    if (minutes == null || !Number.isFinite(Number(minutes))) return "—";
    const seconds = Math.max(0, Math.round(minutes * 60));
    return Math.floor(seconds / 60) + " phút " + String(seconds % 60).padStart(2, "0") + " giây";
}

function pillboxMonitorView(data) {
    const dayMs = 86400000;
    const minuteMs = 60000;
    const vn = "Asia/Ho_Chi_Minh";
    const timeFormat = new Intl.DateTimeFormat("vi-VN", {
        timeZone: vn, hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
    const dateFormat = new Intl.DateTimeFormat("vi-VN", { timeZone: vn, dateStyle: "short" });
    const clock = value => value ? timeFormat.format(new Date(value)) : "—";
    const heartbeatLabels = {
        broker_offline: "Node-RED chưa kết nối broker.",
        waiting: "Node-RED đang chờ heartbeat mới của hộp này.",
        offline: "Broker đã báo ESP32 ngắt kết nối.",
        expired: "Node-RED đã quá 35 giây chưa nhận heartbeat mới."
    };
    const now = Date.parse(data.now);
    const today = Date.parse(data.today + "T00:00:00Z");
    const todayWeekday = new Date(today).getUTCDay();
    const monday = today - ((todayWeekday + 6) % 7) * dayMs;
    const dayByDate = new Map(data.daily.map(day => [day.local_date, day]));
    const threshold = Number(data.settings.temperature_threshold);
    const windowMinutes = Number(data.settings.response_window_minutes);
    const status = { on_time: "Đã mở nắp đúng giờ", late: "Đã mở nắp trễ", missed: "Bỏ cữ", pending: "Chờ mở nắp" };
    const sms = { queued: "Đang chờ", pending: "Đang gửi", accepted: "Gateway đã nhận", failed: "Gửi lỗi", unknown: "Cần kiểm tra" };
    const history = data.history.map(row => ({
        ...row, stamp: dateFormat.format(new Date(row.scheduled_at)) + " " + clock(row.scheduled_at),
        alarm: clock(row.alarm_at), opened: clock(row.opened_at), delay: pillboxDuration(row.delay_minutes),
        statusLabel: status[row.status], smsLabel: sms[row.sms_status] || "—"
    }));

    const week = data.daily.filter(day => Date.parse(day.local_date + "T00:00:00Z") >= monday);
    const compliance = [
        ["Đúng giờ", "on_time_count", "on_time"],
        ["Trễ", "late_count", "late"],
        ["Bỏ cữ", "missed_count", "missed"]
    ].map(([label, key, css]) => ({
        label, css, count: week.reduce((sum, day) => sum + Number(day[key]), 0)
    }));
    const total = compliance.reduce((sum, item) => sum + item.count, 0);
    compliance.forEach(item => { item.percent = total ? Math.round(item.count * 100 / total) : 0; });

    const days = Array.from({ length: 7 }, (_, index) => {
        const day = new Date(today - (6 - index) * dayMs);
        const stats = dayByDate.get(day.toISOString().slice(0, 10));
        return {
            label: day.getUTCDay() ? "T" + (day.getUTCDay() + 1) : "CN",
            delay: stats?.avg_delay_minutes == null ? null : Number(stats.avg_delay_minutes),
            x: 42 + 42 * index
        };
    });
    const scale = Math.max(20, windowMinutes, ...days.map(day => day.delay || 0));
    for (const day of days) {
        day.height = day.delay == null ? 0 : Math.max(1, (day.delay / scale) * 78);
        day.y = 93 - day.height;
    }

    const values = data.temperatures.map(item => Number(item.temperature_c));
    const min = Math.min(threshold, ...values) - 2;
    const max = Math.max(threshold, ...values) + 2;
    const tempY = value => 93 - (value - min) / (max - min) * 78;
    let previous = 0;
    let lastPoint = null;
    const path = data.temperatures.map((sample, index) => {
        const stamp = Date.parse(sample.measured_at);
        const x = 36 + Math.max(0, Math.min(1, (stamp - (now - dayMs)) / dayMs)) * 290;
        const y = tempY(values[index]);
        const startSegment = stamp - previous > 11 * minuteMs;
        previous = stamp;
        lastPoint = { x, y };
        return (startSegment ? "M" : "L") + x + "," + y + (startSegment ? " l0,0" : "");
    }).join(" ");
    const latest = data.temperatures.at(-1);

    return {
        device: data.device, mqttConnected: data.mqttConnected, active: data.active,
        deviceId: data.device_id,
        lastHeartbeat: data.device.lastHeartbeatAt ? clock(data.device.lastHeartbeatAt) : "",
        heartbeatNote: heartbeatLabels[data.device.heartbeatState] || "",
        clockOffset: now - Date.now(), history, threshold, windowMinutes,
        elapsed: data.active ? pillboxDuration((now - Date.parse(data.active.alarm_at)) / minuteMs) : "",
        historyActive: data.active?.schedule_name,
        compliance, total, days, delayLine: 93 - (windowMinutes / scale) * 78,
        path, lastPoint, tempLine: tempY(threshold),
        latest: latest ? Number(latest.temperature_c).toFixed(1) + "°C lúc " + clock(latest.measured_at) : "Chưa có mẫu"
    };
}
