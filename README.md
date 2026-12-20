# Hộp thuốc thông minh

## Đọc flow Node-RED

Mở [Hộp thuốc · Điều phối](http://localhost:1880/#flow/7450d888563f8149). Khi một node nhận `msg` qua dây nối, Node-RED chạy code của node đó. Tên hàm được gọi nằm trong code. Rê chuột lên cổng ra để xem dữ liệu được chuyển đi.

Sau mỗi node đầu vào, đọc ba trường của message. `msg.source` cho biết nguồn sự kiện, `msg.op` chọn thao tác, `msg.payload` chứa dữ liệu cho bước tiếp theo. Node **Supabase REST** giữ `source` và `op`, thay `payload` bằng kết quả và ghi mã HTTP vào `statusCode`.

| Nguồn | Thao tác | Dữ liệu và hàm xử lý |
| --- | --- | --- |
| `timer` | `check_due` | Inject gửi hai trường này mỗi 5 giây → `checkDueDoses()` tạo POST với `{}` → Supabase chạy `pillbox_due()` → `handleDueDoses()` đọc danh sách hộp đến giờ |
| `timer` | `dispatch` | Sau mỗi lần đọc lịch thành công, node **Gửi SMS và lưu kết quả** gọi `claimJob({})` để lấy một cảnh báo đang chờ kể cả khi không có hộp nào cần bật còi |
| `mqtt` | `lid_open` | `recordLidOpen()` lấy mã thiết bị từ topic và giờ mở nắp từ payload → `pillbox_lid_open()` → `reportLidEvent()` |
| `dashboard` | `save` | `saveDoses()` → `postToPillbox("save", { box, rows, before })` → `saveSchedule()` → `pillbox_sync()` → `scheduleReply()` |
| `dashboard` | `chat` | `ask()` → `askAssistant()` chuyển `{ question, box }` đến **AI · Tool Supabase** |
| `dashboard` | `ask_model` | **AI · Hỏi OpenRouter** gửi `messages` và mô tả tool. Nếu có câu trả lời, cổng 1 trả HTTP |
| `dashboard` | `run_tools` | Cổng 2 chuyển `calls` lại cho **AI · Tool Supabase**. Mỗi kết quả gắn với `tool_call_id` rồi gửi lại bằng `ask_model` |
| `dashboard` | `read_phone`, `save_phone` | **Đọc / lưu số điện thoại** đọc số, lưu số mới hoặc xóa khi `phone` là `null` |
| `dashboard` | `notify` | **Gửi SMS và lưu kết quả** nhận `{ box }`, lấy số từ Supabase rồi gửi tin thử |
| `timer` hoặc `dashboard` | `buzzer_on` | `buzzerCommand(deviceId)` tạo topic `pillbox/<device_id>/buzzer/cmd` và payload `ON` khi đến giờ hoặc thử còi |

Trình duyệt gửi `op` trong body của `POST /api/pillbox`. Node API đặt body vào `msg.payload`. Hàm `routeDashboard()` chỉ nhận các thao tác được liệt kê trong `switch`. Khi chuyển tiếp, `dashboardMessage()` gắn nguồn `dashboard`. Hai trường `req` và `res` giữ liên kết với HTTP để trả kết quả về đúng trình duyệt.

| Node trong editor | Mã nguồn | Nhiệm vụ |
| --- | --- | --- |
| Master Unified Dashboard | [HTML](./flow/dashboard.html), [CSS](./flow/dashboard.css), [JavaScript](./flow/dashboard.js) | Hiển thị giao diện và gọi API bằng HTTP, nên không có dây nối trực tiếp đến node API |
| Phiên và yêu cầu Supabase | [route.js](./flow/route.js) | Nhận HTTP từ Dashboard. Cổng 1 đến Supabase, 2 trả HTTP ngay, 3 hỏi AI, 4 quản lý số điện thoại, 5 gửi SMS thử |
| Gọi pillbox_due() | [check-due.js](./flow/check-due.js) | Nhận lệnh từ Inject, dọn phiên hết hạn và yêu cầu Supabase kiểm tra lịch |
| Phản hồi và lệnh theo hộp | [response.js](./flow/response.js) | Đọc kết quả Supabase. Cổng 1 trả HTTP, 2 bật còi, 3 kiểm tra hàng đợi SMS |
| AI · Tool Supabase | [ai-tools.js](./flow/ai-tools.js), [tools.js](./flow/lib/tools.js) | `createTools()` khai báo 3 tool. `execute()` tra cứu theo tài khoản và hộp đã chọn |
| AI · Hỏi OpenRouter | [assistant.js](./flow/assistant.js) | `startConversation()` tạo chỉ dẫn, `askOpenRouter()` gọi mô hình, `requestTools()` chuyển yêu cầu tra cứu |
| Đọc / lưu số điện thoại | [contact.js](./flow/contact.js) | Dùng GET hoặc PATCH bảng `users` theo tài khoản đăng nhập |
| Gửi SMS và lưu kết quả | [sms.js](./flow/sms.js) | `claimJob()` lấy tin → `composeMessage()` soạn lời nhắn → `sendSms()` gọi điện thoại → `saveResult()` ghi trạng thái |
| Ghi nhận mở nắp | [lid-open.js](./flow/lid-open.js) | Đọc MQTT từ ESP32 và gửi yêu cầu ghi nhận mở nắp qua Supabase REST |

### Phiên đăng nhập được lưu ở đâu?

Với cấu hình hiện tại, Node-RED lưu `sessions` trong RAM, dùng chung giữa các node trên cùng tab. Khởi động lại Node-RED sẽ xóa các phiên. Trình duyệt giữ cookie `pillbox_sid` để tra đúng phiên.

1. Sau khi Supabase xác nhận đăng nhập, `createSession()` trong [response.js](./flow/response.js) ghi `sessions[sid] = { id, name, until }` bằng `flow.set("sessions", sessions)`. Phiên có hiệu lực 8 giờ.
2. Khi Dashboard gọi API, `readSessionId()` trong [route.js](./flow/route.js) đọc cookie, `routeDashboard()` tra người dùng từ `sessions[sid]` và kiểm tra thời hạn. Các node AI và SMS đọc lại phiên khi xử lý yêu cầu.
3. `logout()` xóa phiên và yêu cầu trình duyệt xóa cookie. `removeExpiredSessions()` trong [check-due.js](./flow/check-due.js) dọn các phiên hết hạn mỗi 5 giây.

Riêng `context.get("last")` trong [response.js](./flow/response.js) chỉ lưu phút đã phát còi gần nhất của từng thiết bị trong node đó.

### Sửa trực tiếp trên Node-RED

Mở Function node, sửa **On Message**, bấm **Done → Deploy**. Ví dụ, để đổi lời nhắc cho người thân, tìm `composeMessage()` trong **Gửi SMS và lưu kết quả**. Để đổi cách trợ lý trả lời, sửa `startConversation()` trong **AI · Hỏi OpenRouter**.

- Flow đã chứa đủ mã xử lý. Các thư viện khai báo trong **Setup** đều có sẵn trong Node.js. Dùng Node.js 24 và bật `functionExternalModules` trong Node-RED.
- Đặt `SUPABASE_URL` và `SUPABASE_SECRET_KEY` trong môi trường của Node-RED. Máy hiện tại đọc hai biến này từ `.env` khi khởi động.
- Hai nhóm **Trợ lý AI** và **Số điện thoại và SMS** đều có biến `PILLBOX_ENV_FILE` trỏ tới file `.env` trên máy chủ. Khi chuyển máy, cập nhật đường dẫn ở phần **Environment Variables** của cả hai nhóm. Các node đọc lại khóa AI và cấu hình SMS mỗi lần xử lý. Biến môi trường được ưu tiên. Không dán khóa vào flow.
- Khi nâng cấp từ bản cũ, bỏ hai dòng `pillboxChat` và `pillboxNotify` trong `functionGlobalContext` của `~/.node-red/settings.js` trước lần khởi động tiếp theo. Máy này đã bỏ cả hai.

### Lưu thay đổi vào dự án

Sau khi sửa trong editor, dùng **Export** để giữ bản flow mới. Nếu sửa từ dự án, chạy `node flow/build.cjs` để ghép mã trong `flow/` và `flow/lib/` vào [pillbox-flow.json](./pillbox-flow.json). Xem mã của node điều hướng tại [flow/route.js](./flow/route.js). Trước khi build, đồng bộ các thay đổi đã thực hiện trên editor về file nguồn tương ứng để giữ chúng.

## Khởi tạo lại Supabase

**Chạy [pillbox.sql](./pillbox.sql) sẽ xóa toàn bộ schema public** và có thể xóa cả đối tượng phụ thuộc ở schema khác. Script tạo lại 7 bảng, chỉ mục, quyền truy cập, 8 hàm backend, 1 trigger và 2 view trong một giao dịch.

1. Sao lưu dữ liệu cần giữ và dừng Node-RED để xóa phiên đăng nhập trong RAM trước khi cấp lại ID.
2. Trong Supabase SQL Editor, chạy toàn bộ file một lần.
3. Khởi động lại bằng `node-red`, đăng ký tài khoản và thêm hộp thuốc trên Dashboard.

## Cảnh báo SMS qua SIM dùng chung

### App Hộp thuốc SMS trên Android 13

Từ [Hộp thuốc SMS 1.3](./pillbox-sms/PillboxSMS.apk), app nhận nội dung do Node-RED gửi mà không so khớp với mẫu có sẵn. Để đổi lời nhắn, sửa `composeMessage()` trong **Gửi SMS và lưu kết quả** rồi bấm **Deploy**. Giữ nội dung vừa một SMS.

1. Chép [PillboxSMS.apk](./pillbox-sms/PillboxSMS.apk) sang điện thoại và cài đặt. Chọn SIM 1 hoặc SIM 2, nhập số nhận rồi bấm **Gửi bằng SIM** nếu muốn gửi trực tiếp. Tin thật có thể tính cước.
2. Để nhận lệnh từ Node-RED, cho điện thoại và máy tính dùng chung Wi-Fi riêng. Trên app 1.2 trở lên, chọn SIM gửi, bật **Kết nối Node-RED** và mở **Xem thông tin ghép nối**. Không cần nhập số nhận trên điện thoại.
3. Từ thư mục chứa `pillbox-flow.json`, chạy `node tools/pair-sms.cjs` bằng Node.js 22 trở lên. Nhập địa chỉ, mã máy và mật khẩu từ app. Bấm `y` để lưu các dòng SMS vào `.env`. Lệnh này không gửi tin nhắn.
4. Kiểm tra đường dẫn `PILLBOX_ENV_FILE` trong nhóm **Số điện thoại và SMS**. Khi ghép nối lại, node tự đọc cấu hình mới.
5. Trên Dashboard của từng tài khoản, chọn hộp, nhập số di động người thân và bấm **Lưu số**. Tất cả hộp thuộc tài khoản đó dùng chung số nhận. Đổi số hoặc thêm tài khoản không cần ghép nối lại. **Gửi SMS thử** sẽ gửi tin thật. Mọi tin dùng cước của SIM đã chọn.

**Nâng cấp Supabase đang có dữ liệu** — backend tương thích với hàm cũ bằng cách tự lấy số từ tài khoản hoặc hàng đợi. Có thể chạy riêng [migrations/sms-tai-khoan.sql](./migrations/sms-tai-khoan.sql) trong SQL Editor để bỏ tham số cũ và giảm số truy vấn. Không chạy lại `pillbox.sql` để nâng cấp.

Chế độ `SMS_SIM_NUMBER=app` dùng SIM đã chọn trên điện thoại. Tắt kết nối để đổi SIM rồi bật lại. Xem [hướng dẫn app, quyền và cách build](./pillbox-sms/README.md).

<details>
<summary>Cấu hình cũ cho người đang dùng SMS Gateway for Android</summary>

Node-RED gọi [SMS Gateway for Android ở chế độ Local Server](https://docs.sms-gate.app/getting-started/local-server/) trên điện thoại gửi. Người nhận dùng ứng dụng SMS có sẵn. Không cần cài thêm ứng dụng ở máy nhận.

1. Trên Android có SIM gửi, bật Local Server và cho phép gửi SMS. Kết nối điện thoại và máy chạy Node-RED với cùng mạng riêng đáng tin cậy. Giữ ứng dụng hoạt động. Không mở cổng này ra Internet.
2. Kiểm tra `PILLBOX_ENV_FILE` trỏ đến `.env` trên máy chạy Node-RED.
3. Điền các dòng sau trong `.env` của dự án theo thông tin trên điện thoại và chọn đúng khe SIM gửi.

```dotenv
SMS_GATEWAY_URL=http://192.168.1.50:8080
SMS_GATEWAY_USERNAME=
SMS_GATEWAY_PASSWORD=
SMS_SIM_NUMBER=1
```

4. Dùng flow trong [pillbox-flow.json](./pillbox-flow.json). Mỗi tài khoản lưu một số cho tất cả các hộp. Chọn hộp, nhập số dạng 0 hoặc +84, bấm **Lưu số**. Nút **Gửi SMS thử** gửi tin thật. **Gỡ số** dừng nhận cảnh báo mới.
5. Nhà mạng có thể tính cước khi hết ưu đãi hoặc gửi ngoại mạng.

</details>

Khi có nhiều cữ trùng giờ trên cùng hộp, hệ thống xếp một tin. Node-RED kiểm tra mỗi 5 giây. Chỉ gửi cảnh báo trong vòng 5 phút tính từ hạn phản hồi, nếu số nhận chưa thay đổi và chưa có bản tin mở nắp hợp lệ. Không tự thử lại sau khi gọi gateway. Tin nhắn ghi giờ nhắc và mã hộp, không chứa tên thuốc.

> Từ 08:00 chưa thấy hộp thuốc 2 được mở!

**Lưu ý khi demo** — ESP32 cần phát JSON lên `pillbox/<device_id>/lid/open` khi mở nắp. Kiểm tra đường truyền trước khi bật SMS. Nếu không có dữ liệu, cữ quá hạn được coi là bỏ cữ. Để SMS_SIM_NUMBER trống để tắt gửi.

## Trợ lý AI trên Dashboard

1. Tạo API key trên [OpenRouter](https://openrouter.ai/settings/keys). Trong file `.env` ở thư mục `source`, điền khóa sau `OPENROUTER_API_KEY=`. Không đưa khóa vào flow hoặc mã giao diện.
2. Kiểm tra `PILLBOX_ENV_FILE` trỏ đến đúng file `.env`. Node **AI · Hỏi OpenRouter** đọc lại khóa ở lần hỏi tiếp theo.
3. Mở [Dashboard](http://localhost:1880/ui), đăng nhập và chọn hộp. Nhập câu hỏi, ví dụ “Cữ tiếp theo lúc mấy giờ?”, rồi nhấn Enter. Câu trả lời hiện ngay bên dưới.

Node [AI · Hỏi OpenRouter](./flow/assistant.js) dùng `openrouter/free` và tối đa 4 lượt gọi mô hình cho mỗi câu hỏi. Model có thể thay đổi giữa các lượt. Mỗi câu hỏi là một hội thoại độc lập.

Mọi câu hỏi hợp lệ trên Dashboard đều đi qua OpenRouter, kể cả “Có bao nhiêu cữ thuốc?”. Mô hình chọn tool để đọc dữ liệu và tạo câu trả lời. Nếu dịch vụ gặp lỗi, Dashboard hiển thị lỗi và không tự tạo câu trả lời thay thế.

Câu hỏi và kết quả tool được gửi tới OpenRouter và nhà cung cấp mô hình. Không có dữ liệu nhiệt độ hay lịch sử uống thuốc trong bộ tool hiện tại.

### Các tool trên Dashboard

Node [AI · Tool Supabase](./flow/ai-tools.js) lấy chủ tài khoản từ phiên đăng nhập và mã hộp từ lựa chọn trên Dashboard. AI chỉ được truyền những tham số trong bảng dưới đây.

| Tool | Tham số tùy chọn | Kết quả |
| --- | --- | --- |
| `get_pillboxes` | Không có | Tên và số cữ đã đặt của từng hộp thuộc tài khoản |
| `get_schedules` | `name`, `from_time`, `to_time` | Lịch của hộp đang chọn, lọc theo tên hoặc khoảng giờ. Khoảng giờ bao gồm cả hai đầu mút và có thể qua nửa đêm |
| `get_next_dose` | Không có | Các cữ gần nhất trên hộp đang chọn, giờ nhắc và số phút chờ theo giờ Việt Nam |

Hai tool về lịch dùng chung kết quả đọc từ Supabase trong một câu hỏi. Lịch đặt trước không xác nhận người dùng đã uống thuốc.

Trong `createTools()`, mỗi mục của `registry` mô tả một tool cùng hàm `run` tương ứng. Backend tạo danh sách gửi tới AI từ các mục này. Khi AI chọn tool, `execute(name, args)` kiểm tra phiên, tên tool, tham số và yêu cầu chọn hộp trước khi gọi `run(args)`.

Để thêm tool, viết hàm xử lý trong `createTools()` của node **AI · Tool Supabase** rồi khai báo `description`, `properties` và `run` trong `registry`. Đặt `needsBox: true` nếu cần hộp đang chọn và bỏ tên khỏi `pending` nếu có. Giữ truy vấn Supabase trong backend và chỉ trả về dữ liệu cần thiết cho câu trả lời.

### Chạy demo tại máy

CLI dùng [dữ liệu mẫu trong bộ nhớ](./local/demo-data.cjs) và cùng các hàm xử lý tool với Dashboard. Chạy từ thư mục `source` bằng Node.js 24. Không cần kết nối mạng hay khóa API. Tham số CLI `pillbox_id` mô phỏng thao tác chọn hộp trên giao diện, mặc định là hộp 1. Tài khoản demo có hộp 1, 2 và 4. Hộp 4 chưa có lịch, hộp 3 thuộc tài khoản khác.

```powershell
node local/demo.cjs
node local/demo.cjs get_pillboxes
node local/demo.cjs get_schedules "name=Sau ăn"
node local/demo.cjs get_schedules from_time=19:00 to_time=08:00
node local/demo.cjs get_next_dose pillbox_id=2
```

## Schema cơ sở dữ liệu

[pillbox.sql](./pillbox.sql) dùng PostgreSQL 15 trở lên trên Supabase. Bảy bảng thuộc schema `public` đều bật RLS. `anon` và `authenticated` không có quyền gọi các RPC hay đọc trực tiếp các bảng và view của dự án. Node-RED dùng khóa `service_role` nên mọi đường đọc dữ liệu của người dùng phải lọc theo phiên đăng nhập.

```mermaid
erDiagram
    users ||--o{ pillboxes : "sở hữu"
    pillboxes ||--o{ medication_schedules : "lên lịch"
    pillboxes ||--o{ medication_logs : "ghi từng cữ"
    pillboxes ||--o{ temperature_logs : "đo nhiệt độ"
    medication_schedules o|--o{ medication_logs : "phát sinh"
    pillboxes ||--o{ notification_logs : "cảnh báo"
    medication_logs o|--o{ notification_logs : "liên quan"

    users {
        bigint id PK
        varchar username UK
        text password_hash
        varchar full_name
        varchar phone_number
        timestamptz created_at
    }
    pillboxes {
        bigint id PK
        bigint user_id FK
        varchar name
        varchar device_id UK
        timestamptz created_at
    }
    pillboxes ||--|| pillbox_settings : "cấu hình"
    pillbox_settings {
        bigint pillbox_id PK,FK
        numeric temperature_threshold
        integer on_time_minutes
        integer response_window_minutes
    }
    medication_schedules {
        bigint id PK
        bigint pillbox_id FK
        varchar name
        time scheduled_time
        timestamptz created_at
    }
    temperature_logs {
        bigint id PK
        bigint pillbox_id FK
        timestamptz measured_at
        numeric temperature_c
        numeric humidity_pct
        numeric threshold_at_measurement
        boolean over_threshold
        timestamptz received_at
    }
    medication_logs {
        bigint id PK
        bigint pillbox_id FK
        bigint schedule_id FK
        varchar schedule_name
        timestamptz scheduled_at
        timestamptz alarm_at
        integer on_time_minutes
        integer response_window_minutes
        timestamptz opened_at
        timestamptz missed_at
        numeric delay_minutes
        text status
        timestamptz created_at
    }
    notification_logs {
        bigint id PK
        bigint pillbox_id FK
        bigint medication_log_id FK
        text status
        timestamptz requested_at
        varchar recipient
        timestamptz dispatched_at
        text provider_message_id
        text error_message
    }
```

### Gửi dữ liệu từ Node-RED vào Supabase (CB2, NC1, NC4)

Đăng ký hộp trên Dashboard trước. Dùng **mã ESP32** đã đăng ký trong `pillboxes.device_id` thay cho `ESP32-01`. ESP32 gửi MQTT tới backend. Chỉ backend gửi HTTP POST tới `SUPABASE_URL/rest/v1/rpc/<tên hàm>`, dùng cùng header `apikey` lấy từ `SUPABASE_SECRET_KEY` và `Content-Type: application/json` như flow hiện tại. Không chép khóa vào ESP32, Dashboard hoặc bản tin MQTT. Lấy mã thiết bị từ topic đã xác thực và giới hạn quyền phát theo thiết bị tại broker.

**Nhiệt độ** — POST `/rest/v1/rpc/pillbox_temperature`. Mỗi lần đo gửi một mẫu, độ ẩm có thể bỏ qua. Kết quả là ID mẫu. Cột `over_threshold` tự tính khi nhiệt độ lớn hơn ngưỡng của hộp khi lưu mẫu lần đầu (threshold_at_measurement). Trên Dashboard, chọn hộp, nhập ngưỡng rồi nhấn **Lưu cấu hình**. Mặc định là 35°C. Đổi ngưỡng không ảnh hưởng mẫu đã lưu.

```json
{
  "p_device_id": "ESP32-01",
  "p_temperature_c": 28.5,
  "p_measured_at": "2026-12-18T08:04:00+07:00",
  "p_humidity_pct": 65
}
```

**Mở nắp** — ESP32 tự xác định trạng thái nắp. Chỉ khi nắp chuyển từ đóng sang mở, ESP32 gửi một bản tin đến `pillbox/ESP32-01/lid/open` với QoS 1 và retain=false. Không gửi lặp khi nắp vẫn mở. Nếu truyền lại, giữ nguyên thời điểm gốc.

```json
{"p_opened_at": "2026-12-18T08:05:12+07:00"}
```

Node-RED lấy mã hộp từ topic và gọi POST `/rest/v1/rpc/pillbox_lid_open` với hai trường bên dưới. Kết quả ví dụ `[{"updated_doses":2}]`. Giá trị 0 ở `updated_doses` có thể là lần mở ngoài giờ, cữ đã có phản hồi hoặc gói trùng.

```json
{
  "p_device_id": "ESP32-01",
  "p_opened_at": "2026-12-18T08:05:12+07:00"
}
```

- Hai hàm tự tra `pillbox_id`. Không cần gửi `user_id`, tên cữ, độ trễ hay trạng thái. RPC mở nắp chỉ cập nhật medication_logs.opened_at cho các cữ hợp lệ.
- Giờ gửi theo ISO 8601 kèm `+07:00` hoặc `Z`. Khi gọi trực tiếp RPC mà bỏ qua thời gian thì dùng giờ nhận của database. Muốn chống trùng khi MQTT phát lại, phải gửi lại cùng thời gian gốc và cùng số đo. Mã thiết bị lạ và mẫu nhiệt độ trùng thời điểm nhưng khác dữ liệu sẽ bị từ chối.
- MQTT mở nắp bắt buộc có `p_opened_at`. Phần nhiệt độ vẫn cần nối riêng. File SQL không tự đăng ký MQTT, ngắt còi hay bật LED.

### Quy tắc nhật ký cữ thuốc

- Node-RED gọi `pillbox_due()` mỗi 5 giây. Khi đến giờ Việt Nam, mỗi hộp có một lệnh trong một phút, mỗi cữ có một dòng lịch sử. Nút thử còi không tạo log. `scheduled_at` là giờ dự kiến, `alarm_at` là lúc backend bắt đầu phát lệnh. Hiện chưa có xác nhận còi thực sự kêu từ ESP32. Nếu backend dừng cả phút đến hạn thì sẽ không có lệnh hoặc log giả cho phút đó.
- `schedule_name` và `scheduled_at` được lưu tại lúc nhắc. Khi xóa lịch, chỉ `schedule_id` trong log thành NULL. Không xóa lịch sử. Một cữ và một lần mở nắp luôn thuộc cùng hộp.
- Lần mở nắp hợp lệ đầu tiên cập nhật nhóm cữ gần nhất đã reo. Các cữ cùng giờ có thể dùng chung một lần mở. Bản tin đến muộn được xét theo giờ mở nắp gốc. Bỏ qua lần mở trước khi báo hoặc sau hạn phản hồi của cữ. Mở nắp là tín hiệu quan sát được, không chứng minh đã uống thuốc.
- Trên Dashboard, chọn hộp và nhập hai mốc theo số phút nguyên dương. Hạn phản hồi phải lớn hơn mốc bắt đầu tính trễ. Nhấn **Lưu cấu hình** để lưu cả hai mốc và ngưỡng nhiệt độ. Khi báo, hệ thống lưu hai mốc vào từng dòng `medication_logs`. Đổi cấu hình không ảnh hưởng cữ đã báo. Bảng dưới dùng giá trị mặc định 10 và 15 phút. Độ trễ tính từ `alarm_at` tới `opened_at`, ví dụ 5 phút 12 giây là 5,2 phút. Độ trễ chưa biết giữ NULL.

| Trạng thái | Điều kiện |
| --- | --- |
| `pending` | Chưa có lần mở hợp lệ và bộ lập lịch chưa chốt bỏ cữ |
| `on_time` | Từ 0 đến dưới 10 phút |
| `late` | Từ 10 đến hết 15 phút |
| `missed` | Quá 15 phút chưa mở, được chốt ở nhịp kiểm tra kế tiếp |

### Đọc lịch sử và biểu đồ (NC4, NC5)

Ví dụ truy vấn cho backend. Thay `$1` bằng ID lấy từ phiên và `$2` bằng ID hộp đang chọn qua tham số truy vấn. Hai view chạy với quyền người gọi.

```sql
-- Nhiệt độ 24 giờ và cờ vượt ngưỡng.
select t.measured_at, t.temperature_c, t.threshold_at_measurement, t.over_threshold
from public.temperature_logs t join public.pillboxes b on b.id=t.pillbox_id
where b.user_id=$1 and b.id=$2 and t.measured_at between now()-interval '24 hours' and now()
order by t.measured_at;

-- Lịch sử và độ trễ từng cữ 7 ngày gần nhất. measured_at cho biết tuổi mẫu nhiệt độ
-- gần nhất trước hoặc đúng lúc mở nắp, hoặc trước lúc nhắc nếu chưa mở.
select schedule_name, scheduled_at, alarm_at, opened_at, delay_minutes, status,
       measured_at, temperature_c, humidity_pct
from public.pillbox_history
where user_id=$1 and pillbox_id=$2 and alarm_at between now()-interval '7 days' and now()
order by alarm_at desc, id desc;

-- Ba tỷ lệ trong tuần hiện tại (thứ hai đến chủ nhật theo giờ Việt Nam).
-- Không đưa pending vào mẫu số. Chưa có cữ đã chốt thì các tỷ lệ là NULL.
with totals as (
  select sum(on_time_count) as ok, sum(late_count) as late, sum(missed_count) as missed
  from public.pillbox_daily_stats
  where user_id=$1 and pillbox_id=$2
    and local_date between date_trunc('week',now() at time zone 'Asia/Ho_Chi_Minh')::date
                       and (now() at time zone 'Asia/Ho_Chi_Minh')::date
)
select round(100*ok/nullif(ok+late+missed,0),2) as on_time_pct,
       round(100*late/nullif(ok+late+missed,0),2) as late_pct,
       round(100*missed/nullif(ok+late+missed,0),2) as missed_pct
from totals;
```

### Thông báo và kiểm thử

Bảng `notification_logs` lưu số nhận và trạng thái. `queued` là chờ xử lý, `pending` là đang gửi, `accepted` là gateway đã tiếp nhận, `failed` là bị từ chối hoặc hủy, `unknown` là chưa xác nhận. Gateway tiếp nhận chưa chứng minh người nhận đã nhận SMS. Chạy `node --test local/sms.test.cjs local/tools.test.cjs` để kiểm thử không gửi SMS thật.

Sau khi tạo schema, chạy [local/pillbox.test.sql](./local/pillbox.test.sql) trên **database thử nghiệm** có các role Supabase. Script kiểm tra quyền truy cập, phiên, lịch, log, sự kiện trùng, mốc thời gian và hai view. Dữ liệu thử được rollback, số identity có thể tăng.

## Node-RED truy cập dữ liệu

| Hàm SQL | Cách sử dụng |
| --- | --- |
| `pillbox_register(p_username, p_full_name, p_password)` | Tạo tài khoản và băm mật khẩu bằng bcrypt. Tên đăng nhập phải duy nhất. Tài khoản mới chưa có hộp thuốc. |
| `pillbox_login(p_username, p_password)` | Xác thực bằng bcrypt và trả về mã người dùng, họ tên, mã phiên. Node-RED lưu phiên trong RAM trong 8 giờ. Khởi động lại Node-RED sẽ kết thúc phiên. |
| `pillbox_sync(p_user_id, p_pillbox_id, p_rows, p_before)` | Kiểm tra hộp thuộc người dùng trong phiên. Bỏ qua hai tham số cuối để đọc lịch. Khi lưu, so sánh bản gốc với dữ liệu hiện tại rồi thêm, sửa và xóa trong một giao dịch. |
| `pillbox_sms(...)` | Tạo tin thử hoặc lấy một cảnh báo đang chờ gửi. |
| `pillbox_due()` | Trả về `device_id` và `minute_key` của các hộp đến giờ. Ghi lịch sử và chốt cữ quá hạn kể cả khi người dùng đã đăng xuất. |
| `pillbox_temperature(...)` | Lưu một mẫu DHT11 từ mã thiết bị và thời điểm đo. |
| `pillbox_config(...)` | Đọc hoặc lưu cấu hình của hộp thuộc tài khoản đang đăng nhập. |
| `pillbox_lid_open(...)` | Ghi giờ mở hợp lệ sớm nhất cho nhóm cữ của đúng hộp. |

Khi lưu, `p_rows` là **toàn bộ lịch mới của hộp đang chọn** và `p_before` là lịch trước khi chỉnh sửa. Hai tham số dùng JSONB để truyền danh sách. Gửi `p_rows = []` với bản gốc khớp sẽ xóa mọi cữ của riêng hộp đó.

### Đăng ký trên Dashboard

1. Nếu đã khởi tạo Supabase, dùng ngay Dashboard để đăng ký. Không chạy lại script mỗi lần thêm tài khoản.
2. Mở [Dashboard](http://localhost:1880/ui), chọn **Đăng ký**, nhập họ tên, tên đăng nhập và hai lần mật khẩu. Mật khẩu chỉ cần khác rỗng và hai lần nhập phải khớp. Tài khoản mới dùng SHA-256 trước bcrypt để xử lý toàn bộ mật khẩu dài.
3. Chọn **Tạo tài khoản**, sau đó đăng nhập. Dashboard chỉ liệt kê các hộp đã được gán cho tài khoản qua `pillboxes.user_id`.
# pillbox
