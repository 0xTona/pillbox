// Master Unified Dashboard — chạy trong trình duyệt.
// Mỗi ng-click hoặc ng-submit trong HTML gọi một hàm trên scope.
// postToPillbox() gửi POST /api/pillbox. Trình duyệt tự đính kèm cookie pillbox_sid.
(function dashboard(ui) {
    let savedRows = [];
    let nextRowKey = 0;
    let monitorVersion = 0;
    let monitorLoading = false;
    const smsCostLabel = "Mỗi lượt thử hoặc gửi cảnh báo SMS có giá 400đ.";

    // Các thao tác trên màn hình, theo thứ tự từ trên xuống.
    ui.switchAuth = switchAuth;
    ui.submitAuth = () => run(submitAuth);
    ui.logout = () => run(logout);

    ui.loadBox = reloadBox;
    ui.showNewBox = () => setAddingBox(true);
    ui.cancelNewBox = () => setAddingBox(false);
    ui.createBox = () => run(createBox);
    ui.saveConfig = () => run(saveConfig);
    ui.testBox = () => run(testBox);
    ui.stopBuzzer = () => run(stopBuzzer);

    ui.changeDose = markEdited;
    ui.addDose = addDose;
    ui.removeDose = removeDose;
    ui.restoreDoses = restoreDoses;
    ui.saveDoses = () => run(saveDoses);

    ui.savePhone = remove => run(() => savePhone(remove));
    ui.sendPhoneTest = () => run(sendPhoneTest);
    ui.ask = () => run(ask);
    ui.refreshMonitor = refreshMonitor;
    const refreshTimer = setInterval(refreshMonitor, 15000);
    const clockTimer = setInterval(() => {
        const monitor = ui.monitor;
        if (!monitor) return;
        const now = Date.now() + monitor.clockOffset;
        // Supabase có thể đã ẩn cữ hết hạn trước khi Node-RED ghi trạng thái bỏ cữ.
        if (monitor.active) {
            monitor.elapsed = pillboxDuration((now - Date.parse(monitor.active.alarm_at)) / 60000);
            if (now >= Date.parse(monitor.active.expires_at)) refreshMonitor();
        } else if (monitor.history.some(row => row.status === "pending")) {
            refreshMonitor();
        } else {
            return;
        }
        ui.$evalAsync();
    }, 1000);
    ui.$on("$destroy", () => {
        monitorVersion++;
        clearInterval(refreshTimer);
        clearInterval(clockTimer);
    });

    ui.auth = {};
    ui.registering = false;
    clearAccount();
    run(loadAccount);

    // API hộp thuốc nhận { op, ...data } trong msg.payload. route.js tự gắn nguồn dashboard.
    async function postToPillbox(op, data = {}) {
        const response = await fetch("/api/pillbox", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Pillbox": "1" },
            body: JSON.stringify({ ...data, op }),
            signal: op === "notify" ? AbortSignal.timeout(31000) : undefined
        });
        if (response.status === 401) clearAccount();
        const result = await response.json();
        if (op === "save" && response.status === 409) ui.retryLoad = true;
        if (!response.ok) throw Error(result.error || "Không thể xử lý yêu cầu");
        return result;
    }

    // Chặn thao tác trùng trong lúc chờ và báo AngularJS cập nhật màn hình sau fetch.
    async function run(action) {
        if (ui.busy) return;
        ui.busy = true;
        ui.notice = "";
        try {
            await action();
        } catch (error) {
            ui.notice = error.message;
        } finally {
            ui.busy = false;
            ui.$evalAsync();
        }
    }

    // Tài khoản và đăng nhập
    function clearAccount() {
        ui.account = null;
        ui.boxes = [];
        ui.pick = {};
        ui.addingBox = false;
        ui.newBox = {};
        ui.phone = { value: "", saved: "", note: "", costLabel: smsCostLabel };
        ui.saving = false;
        ui.retryLoad = false;
        clearBox();
    }

    async function loadAccount() {
        const info = await postToPillbox("boxes");
        ui.account = info.name;
        ui.boxes = info.boxes;
        await readPhone();
        if (!ui.account || !ui.boxes.length) return;
        ui.pick.box = ui.boxes[0].id;
        await loadBox();
    }

    function switchAuth() {
        ui.registering = !ui.registering;
        ui.auth = { username: ui.auth.username };
        ui.notice = "";
    }

    async function submitAuth() {
        const username = (ui.auth.username || "").trim();
        const password = ui.auth.password || "";
        if (!username || !password) throw Error("Nhập tên đăng nhập và mật khẩu");

        if (ui.registering) {
            const fullName = (ui.auth.fullName || "").trim();
            if (!fullName) throw Error("Nhập họ và tên");
            if (password !== ui.auth.confirm) throw Error("Hai mật khẩu chưa khớp");
            await postToPillbox("register", { username, fullName, password });
            switchAuth();
            ui.notice = "Đã tạo tài khoản. Nhập mật khẩu để đăng nhập.";
            return;
        }

        try {
            await postToPillbox("login", { username, password });
        } finally {
            ui.auth.password = "";
        }
        await loadAccount();
    }

    async function logout() {
        await postToPillbox("logout");
        clearAccount();
    }

    // Hộp thuốc và cấu hình
    function clearBox() {
        monitorVersion++;
        monitorLoading = false;
        ui.monitor = null;
        ui.monitorError = "";
        ui.ready = false;
        ui.dirty = false;
        ui.rows = [];
        savedRows = [];
        ui.saveNote = "";
        ui.chat = { text: "", answer: "" };
    }

    function reloadBox() {
        if (ui.dirty && !window.confirm("Bỏ chỉnh sửa chưa lưu và tải lại lịch?")) return;
        return run(loadBox);
    }

    async function loadBox() {
        clearBox();
        ui.retryLoad = true;
        const box = ui.pick.box;
        const [config, schedule] = await Promise.all([
            postToPillbox("config", { box }),
            postToPillbox("load", { box })
        ]);
        applyConfig(config.settings);
        savedRows = schedule.rows;
        resetDraft();
        ui.ready = true;
        ui.retryLoad = false;
        refreshMonitor();
    }

    async function refreshMonitor() {
        if (!ui.account || !ui.ready || !ui.pick.box || monitorLoading) return;
        const version = monitorVersion;
        monitorLoading = true;
        try {
            const data = await postToPillbox("monitor", { box: ui.pick.box });
            if (version !== monitorVersion) return;
            const selected = ui.boxes.find(box => box.id === ui.pick.box);
            ui.monitor = pillboxMonitorView(data, selected?.name || "");
            ui.monitorError = "";
        } catch (error) {
            if (version === monitorVersion) ui.monitorError = error.message;
        } finally {
            if (version === monitorVersion) {
                monitorLoading = false;
                ui.$evalAsync();
            }
        }
    }

    function setAddingBox(adding) {
        ui.newBox = {};
        ui.addingBox = adding;
        ui.notice = "";
    }

    async function createBox() {
        const name = (ui.newBox.name || "").trim();
        const device = (ui.newBox.device || "").trim();
        if (!name || name.length > 100) throw Error("Nhập tên hộp từ 1 đến 100 ký tự.");
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(device)) {
            throw Error("Mã thiết bị chỉ dùng chữ không dấu, số, dấu gạch ngang hoặc gạch dưới.");
        }
        const { box } = await postToPillbox("add_box", { name, device });
        ui.boxes.push(box);
        ui.pick.box = box.id;
        setAddingBox(false);
        await loadBox();
        ui.notice = "Đã thêm " + box.name + ". Chọn Thêm cữ để đặt giờ nhắc.";
    }

    function applyConfig(settings) {
        ui.pick.threshold = settings.temperature_threshold;
        // Căn bước 1°C theo phần lẻ của ngưỡng đã lưu, từ giới hạn dưới -273,15°C.
        const thresholdCents = Math.round(ui.pick.threshold * 100);
        ui.pick.thresholdMin = (-27315 + (thresholdCents + 27315) % 100) / 100;
        ui.pick.saved = settings.temperature_threshold;
        ui.pick.onTime = settings.on_time_minutes;
        ui.pick.windowMinutes = settings.response_window_minutes;
        ui.pick.savedWindow = settings.response_window_minutes;
    }

    async function saveConfig() {
        const { box, threshold, onTime, windowMinutes } = ui.pick;
        const result = await postToPillbox("save_config", { box, threshold, onTime, windowMinutes });
        applyConfig(result.settings);
        ui.notice = "Đã lưu cấu hình hộp thuốc.";
        refreshMonitor();
    }

    async function testBox() {
        await postToPillbox("test", { box: ui.pick.box });
        ui.notice = "Đã chuyển lệnh thử còi tới Node-RED";
    }

    async function stopBuzzer() {
        await postToPillbox("stop_buzzer", { box: ui.pick.box });
        ui.notice = "Đã gửi lệnh tắt còi qua MQTT.";
    }

    // Lịch uống thuốc. savedRows là bản đã lưu, ui.rows là bản nháp trên màn hình.
    function resetDraft() {
        ui.rows = savedRows.map(dose => ({
            key: ++nextRowKey,
            id: dose.id,
            name: dose.name,
            // AngularJS cần Date cho input time, còn API dùng chuỗi HH:mm.
            at: new Date("2000-01-01T" + dose.time + ":00")
        }));
        ui.dirty = false;
    }

    function markEdited() {
        ui.dirty = true;
        ui.notice = "";
        ui.saveNote = "Chưa lưu · Lưu hoặc hoàn tác trước khi đổi hộp";
    }

    function addDose() {
        ui.rows.push({ key: ++nextRowKey, id: null, name: "", at: null });
        markEdited();
    }

    function removeDose(index) {
        ui.rows.splice(index, 1);
        markEdited();
    }

    function restoreDoses() {
        resetDraft();
        ui.notice = "";
        ui.saveNote = "Đã hoàn tác.";
    }

    function readDose(row, index) {
        const name = (row.name || "").trim();
        const label = "Cữ " + (index + 1);
        if (!name) throw Error(label + " còn thiếu tên.");
        if (!(row.at instanceof Date) || !Number.isFinite(row.at.getTime())) {
            throw Error(label + " cần chọn đủ giờ và phút.");
        }
        return { id: row.id, name, time: row.at.toTimeString().slice(0, 5) };
    }

    function matchesSavedSchedule(rows) {
        if (rows.length !== savedRows.length) return false;
        return rows.every((row, index) => {
            const saved = savedRows[index];
            return row.id === saved.id && row.name === saved.name && row.time === saved.time;
        });
    }

    async function saveDoses() {
        if (!ui.ready || !ui.pick.box) {
            ui.saveNote = "Hãy chọn hộp và chờ tải lịch.";
            return;
        }
        try {
            const rows = ui.rows.map(readDose);
            if (matchesSavedSchedule(rows)) {
                ui.dirty = false;
                ui.saveNote = rows.length
                    ? "Lịch không có thay đổi."
                    : "Lịch đang trống. Nhấn “Thêm cữ” để bắt đầu.";
                return;
            }

            ui.saving = true;
            ui.saveNote = "Đang lưu…";
            // Supabase so sánh before để phát hiện chỉnh sửa từ cửa sổ khác.
            const saved = await postToPillbox("save", { box: ui.pick.box, rows, before: savedRows });
            if (!Array.isArray(saved.rows)) throw Error("Chưa nhận được lịch đã lưu.");
            savedRows = saved.rows;
            resetDraft();
            ui.retryLoad = false;
            ui.saveNote = savedRows.length ? "Đã lưu " + savedRows.length + " cữ." : "Đã lưu lịch trống.";
        } catch (error) {
            // Chỉ thay bản nháp khi máy chủ đã xác nhận.
            ui.saveNote = error.message;
            if (!ui.account) ui.notice = error.message;
        } finally {
            ui.saving = false;
        }
    }

    // Số nhận SMS dùng chung cho các hộp trong tài khoản.
    function applyPhone(result) {
        ui.phone.saved = result.phone || "";
        ui.phone.value = ui.phone.saved;
    }

    async function readPhone() {
        try {
            const result = await postToPillbox("read_phone");
            applyPhone(result);
        } catch (error) {
            ui.phone.note = error.message;
        }
    }

    async function savePhone(remove) {
        const result = await postToPillbox("save_phone", { phone: remove ? null : ui.phone.value });
        applyPhone(result);
        ui.phone.note = remove ? "Đã gỡ số nhận SMS." : "Đã lưu số nhận SMS.";
    }

    async function sendPhoneTest() {
        const expectedPhone = ui.phone.saved;
        const box = ui.pick.box;
        if (!ui.ready || !expectedPhone || ui.phone.value !== expectedPhone) return;
        if (!window.confirm("Gửi 1 SMS thật đến " + expectedPhone + "?\n" +
            ui.phone.costLabel)) return;

        ui.phone.note = "Đang gửi…";
        try {
            const result = await postToPillbox("notify", { box, expectedPhone });
            ui.phone.note = result.message + " Hãy kiểm tra điện thoại nhận.";
        } catch (error) {
            ui.phone.note = error.name === "TimeoutError"
                ? "Kiểm tra gateway trước khi gửi lại."
                : error.message;
        }
    }

    // Trợ lý AI. Form gọi ask() khi người dùng nhấn Enter.
    async function ask() {
        const question = (ui.chat.text || "").trim();
        if (!question) return;
        ui.chat.answer = "Đang trả lời…";
        try {
            const result = await postToPillbox("chat", { box: ui.pick.box, question });
            ui.chat.answer = result.answer || "Chưa có câu trả lời. Vui lòng thử lại.";
        } catch (error) {
            if (!ui.account) {
                ui.notice = "Phiên đã hết hạn. Vui lòng đăng nhập lại.";
            } else if (error instanceof TypeError) {
                ui.chat.answer = "Không kết nối được máy chủ. Hãy kiểm tra mạng.";
            } else if (error instanceof SyntaxError) {
                ui.chat.answer = "Máy chủ trả về dữ liệu không hợp lệ.";
            } else {
                ui.chat.answer = error.message || "Không nhận được câu trả lời.";
            }
        }
    }
})(scope);
