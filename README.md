# Hộp thuốc thông minh

Bản gộp dùng Node-RED và Supabase của `src_toan`, firmware HY-SF05/HY-SRF05 và DHT11 của `src`, cùng dữ liệu giám sát thật cho dashboard.

## Những gì có trong src_toan

| Thành phần | Mức triển khai trong bản gốc |
| --- | --- |
| Đăng nhập và nhiều hộp | Đăng ký theo tên người dùng, đăng nhập bằng tài khoản trong PostgreSQL với mật khẩu băm bcrypt, quản lý hộp theo mã thiết bị và tài khoản sở hữu. |
| Lịch uống thuốc | Thêm, sửa và xóa cữ. Node-RED gọi `pillbox_due()` mỗi giây và phát `ON` qua MQTT theo mã thiết bị. Có nút thử còi. |
| Sự kiện mở nắp | Flow nhận MQTT và gọi `pillbox_lid_open()`. Chưa có mã Arduino trong thư mục. |
| Nhiệt độ và trực quan hóa | SQL có RPC lưu nhiệt độ và view lịch sử/thống kê. Flow chưa nối MQTT nhiệt độ. Phần giám sát và biểu đồ trên dashboard dùng dữ liệu minh họa. |
| Cảnh báo SMS | Node-RED quản lý số nhận, hàng đợi và kết quả. Có mã nguồn Android, APK và công cụ ghép nối để gửi bằng SIM. |
| Trợ lý AI | Tra cứu giờ Việt Nam, hộp thuốc, lịch, trạng thái thiết bị, lịch sử, thống kê, nhiệt độ và SMS qua 11 công cụ chỉ đọc. |

## 1. Chuẩn bị Supabase

1. Mở **SQL Editor** của Supabase. Với project mới, chạy [pillbox.sql](pillbox.sql), rồi chạy [monitoring.sql](monitoring.sql). `pillbox.sql` tạo bảng, view và RPC gốc. `monitoring.sql` bổ sung RPC cho dashboard và đồng bộ cấu hình thiết bị.
2. Với project đã chạy schema hiện tại của `src_toan`, chạy riêng `monitoring.sql`. Script này bổ sung hai hàm và giữ nguyên dữ liệu bảng. Nếu schema thuộc phiên bản cũ thiếu `pillbox_settings`, `notification_logs` hoặc các view, cập nhật schema theo phiên bản đang dùng trước.
3. Lấy URL gốc của project dạng `https://<project-ref>.supabase.co` và **Secret key** ở phần **API Keys**. Cấu hình Node-RED bằng `SUPABASE_URL` và `SUPABASE_SECRET_KEY`. Khóa chỉ lưu ở backend. Các tài khoản dashboard được tạo trong bảng `public.users` qua màn hình đăng ký.

| Dữ liệu | Bảng hoặc view |
| --- | --- |
| Tài khoản, số nhận SMS và hộp | `users`, `pillboxes` |
| Ngưỡng nhiệt độ, mốc trễ và thời hạn mở nắp | `pillbox_settings` |
| Lịch và trạng thái mỗi lần nhắc | `medication_schedules`, `medication_logs` |
| Mẫu DHT11, các lần yêu cầu gửi SMS | `temperature_logs`, `notification_logs` |
| Lịch sử và tổng hợp mỗi ngày | `pillbox_history`, `pillbox_daily_stats` |

## 2. Chạy Node-RED và Mosquitto

1. Cài Node.js 24 LTS và chuẩn bị MQTT broker, ví dụ Mosquitto. Cho broker lắng nghe trong mạng mà ESP32 truy cập được. Với broker dùng phân quyền MQTT, tài khoản thiết bị chỉ phát `lid/open`, `temperature`, `status` của chính mã hộp và chỉ đọc `buzzer/cmd`, `config` của mã đó. Tài khoản Node-RED đọc ba topic trạng thái có wildcard `+` và ghi lệnh/cấu hình cho từng hộp.
2. Mở PowerShell ở thư mục gốc dự án và chạy các lệnh sau.

   ```powershell
   Set-Location -LiteralPath '.\src_merged'
   if (-not (Test-Path -LiteralPath '.env')) {
       Copy-Item -LiteralPath '.env.example' -Destination '.env'
   }
   notepad .env
   npm.cmd install
   npm.cmd start
   ```

   Điền hai biến Supabase trước khi chạy `npm.cmd start`. Nếu Mosquitto chạy cùng máy, giữ `MQTT_HOST=127.0.0.1`, `MQTT_PORT=1883`. `npm.cmd start` tự nạp [pillbox-flow.json](pillbox-flow.json) và [settings.js](settings.js). Dashboard dùng node `ui_template` của `node-red-dashboard`; phụ thuộc nằm trong [package.json](package.json).
3. Với broker có tài khoản hoặc TLS, đặt `PILLBOX_EDITOR=1`, chạy lại Node-RED và mở [editor](http://127.0.0.1:1880/editor/). Mở một node MQTT, bấm bút chì cạnh broker, nhập thông tin trong tab **Security** và cấu hình TLS nếu dùng. Bấm **Update → Done → Deploy**. Đặt lại `PILLBOX_EDITOR=0` và chạy lại sau khi lưu.
4. Mở [dashboard](http://127.0.0.1:1880/ui/). Đăng ký, đăng nhập rồi thêm hộp. Dùng chính xác mã từ `DEVICE_ID` trong sketch, ví dụ `ESP32-01`. Thêm ít nhất một cữ và bấm **Lưu lịch**. Lịch tính theo giờ Việt Nam.

Chỉnh mã nguồn flow trong `flow/`, chạy `npm.cmd run build` và khởi động lại Node-RED. Lệnh build cập nhật mã nhúng trong tệp flow và giữ cấu hình broker đã Deploy.

### Xử lý cảnh báo npm audit

Báo cáo audit của cây phụ thuộc Node-RED 4.1.20 đề xuất `npm audit fix --force` hạ xuống Node-RED 1.3.7 cho một số mục. Giữ dòng Node-RED hiện tại và kiểm tra các cập nhật tương thích trước.

```powershell
npm.cmd audit
npm.cmd audit fix --dry-run
```

Mục `cross-spawn` trong báo cáo đi qua bản npm đóng gói theo Node-RED. Khi thử một bản cập nhật Node-RED, kiểm tra các phiên bản npm và `cross-spawn` thực sự được cài bằng `npm.cmd ls npm cross-spawn`. Các thay đổi trong flow không cập nhật thư viện npm đã cài.

Node-RED giới hạn kích thước yêu cầu, tắt cài, tải lên và cập nhật gói từ Palette. Các Function node được phép dùng các mô-đun Node.js tích hợp mà flow hiện có cần. API giới hạn lượt đăng nhập và đăng ký chung theo địa chỉ IP, hỏi AI và gửi SMS thử theo tài khoản. Khi chạm giới hạn, API trả HTTP 429. Lịch uống thuốc, MQTT và SMS tự động đi qua các tuyến riêng.

Giữ khóa Supabase thật trong `.env` trên máy Node-RED. Nếu đã từng đưa khóa thật vào `.env.example` hoặc chia sẻ tệp mẫu có khóa, tạo Secret key mới trong Supabase, cập nhật `.env`, khởi động lại và thu hồi khóa cũ sau khi xác nhận kết nối bằng khóa mới.

## 3. Biên dịch và nạp ESP32

1. Cài Arduino IDE. Trong **File → Preferences → Additional Boards Manager URLs**, thêm `https://espressif.github.io/arduino-esp32/package_esp32_index.json` nếu chưa có. Trong Boards Manager, cài **esp32 by Espressif Systems**. Trong Library Manager, cài **ArduinoJson 7.x** của Benoit Blanchon, **MQTT** của Joel Gaehwiler, **DHT sensor library** và **Adafruit Unified Sensor** của Adafruit.
2. Mở [pillbox.ino](esp32/pillbox/pillbox.ino). Điền `WIFI_SSID`, `WIFI_PASSWORD`, `DEVICE_ID` và thông tin MQTT. `MQTT_HOST` ở đây là IP LAN của broker, ví dụ `192.168.1.10`. Nếu dùng TLS, điền cổng TLS và chứng chỉ CA. ESP32 dùng NTP để gửi timestamp có múi giờ.
3. Đối chiếu dây, chọn board và cổng COM rồi bấm **Verify** và **Upload**.

| Thiết bị | Chân và cách đấu |
| --- | --- |
| HY-SF05/HY-SRF05 | TRIG → GPIO25. ECHO → điện trở 2,2 kΩ → GPIO26. Từ GPIO26 nối thêm điện trở 3,3 kΩ xuống GND. Nguồn module 5 V và GND chung. |
| DHT11 | DATA → GPIO27, nguồn 3,3 V và GND chung. Cảm biến rời dùng điện trở kéo DATA lên 3,3 V. |
| LED đỏ | GPIO23 → điện trở 220 Ω → anode, cathode → GND. |
| Buzzer active 5 V | GPIO33 điều khiển driver tương thích 3,3 V, còi lấy nguồn 5 V qua driver. |

Nếu mô-đun còi có ngõ vào kích mức thấp, đặt `BUZZER_ACTIVE_LOW = true` trong sketch. Với còi hai dây, đấu qua driver để GPIO33 điều khiển nguồn còi. Còi hai dây đấu thẳng vào nguồn sẽ kêu liên tục.

Firmware nhận nắp mở khi khoảng cách đạt 10 cm và nhận đóng ở 9 cm trở xuống sau ba lần đo ổn định. Đặt cảm biến sao cho có mặt phản xạ ở cả hai tư thế. Khi bản đo thực tế cho thấy nắp mở luôn mất hồi âm và nắp đóng có phản xạ ổn định, có thể bật `NO_ECHO_MEANS_OPEN`.

| Topic dưới `pillbox/<DEVICE_ID>/` | Payload |
| --- | --- |
| `buzzer/cmd` | `ON` khi đến lịch, kêu 0,5 giây rồi nghỉ 0,5 giây và lặp lại đến khi mở nắp hoặc bấm **Tắt còi** (`OFF`). `TEST` kêu một lần trong 0,5 giây khi còi đang rảnh. |
| `lid/open` | `p_opened_at` dạng ISO 8601 khi chuyển từ đóng sang mở. ESP32 tắt còi tại chỗ. |
| `temperature` | `p_measured_at`, `p_temperature_c` và `p_humidity_pct` nếu hợp lệ, khoảng một phút một mẫu. |
| `status` | Heartbeat giữ lại mỗi 10 giây với `online`, `measured_at`, `lid`, `led_on`. Last Will dùng `online: false`. |
| `config` | Node-RED cập nhật ngưỡng LED theo cấu hình hộp qua heartbeat, khoảng một phút một lần. Firmware dùng 35°C trước khi nhận được cấu hình. |

Supabase lưu mốc bắt đầu tính trễ và hạn phản hồi theo từng hộp. Hộp mới có mặc định lần lượt 10 và 15 phút, cùng tính từ lúc nhắc. Khi bấm **Lưu cấu hình**, mỗi cữ được tạo sau đó dùng giá trị vừa lưu. Cữ đã được tạo giữ hai mốc đã ghi trong lịch sử. Hết hạn phản hồi vẫn có thể ghi nhận bỏ cữ và đưa cảnh báo SMS vào hàng đợi. Còi theo lịch tiếp tục nhắc cho đến khi mở nắp hoặc nhận `OFF`. Nút **Tắt còi** chỉ dừng âm thanh.

## 4. Kiểm tra trên dashboard

1. Chọn hộp đã đăng ký. Kiểm tra trạng thái ESP32, nắp và LED đỏ. Bấm **Thử còi báo** khi không có cữ đang báo.
2. Đặt một cữ vào vài phút tới. Khi còi kêu, mở nắp và kiểm tra còi tắt, sau đó xem cữ ở bảng lịch sử. Trạng thái cữ dựa trên mở nắp. `alarm_at` là giờ phần mềm bắt đầu nhắc theo lịch Supabase.
3. Giữ nắp đóng qua hạn phản hồi. Node-RED kiểm tra mỗi giây, kể cả khi trình duyệt đóng. Supabase ghi bỏ cữ và xếp một SMS cho nhóm cữ trùng giờ nếu tài khoản có số nhận. Node-RED chuyển tin tới gateway đã cấu hình. Dashboard tải lại lịch sử lúc hết hạn. Trạng thái “Gateway đã nhận” xác nhận gateway đã tiếp nhận yêu cầu.
4. Kiểm tra `temperature_logs` và biểu đồ sau khi có mẫu DHT11. Dashboard làm mới định kỳ khoảng 15 giây, hiển thị tối đa 30 cữ gần nhất trong 7 ngày, nhiệt độ 24 giờ lấy điểm đại diện 5 phút, độ trễ trung bình theo ngày và tỷ lệ các cữ đã kết thúc từ thứ Hai.

## App Hộp thuốc SMS trên Android 13

Cài APK có sẵn hoặc build từ mã Kotlin trong [hướng dẫn Android](pillbox-sms/README.md). Khi app và Node-RED ở cùng Wi-Fi, bật **Kết nối Node-RED** trong app. Từ `src_merged`, chạy `node tools/pair-sms.cjs`, nhập thông tin ghép nối rồi lưu vào `.env`. Cữ hết hạn phản hồi được đưa vào hàng đợi SMS theo quy tắc của Supabase.

Trên dashboard, chọn hộp, nhập số người nhận và bấm **Lưu số → Gửi SMS thử**. Hộp thoại hiển thị số nhận và cước ước tính trước khi gửi 1 tin thật. Khi gateway báo đã nhận yêu cầu, kiểm tra tin đến trên điện thoại nhận.

Mỗi lượt thử hoặc cảnh báo dùng một SMS qua SIM gateway. Cước thực tế theo gói cước của SIM gửi. Để hiển thị cước ước tính của SIM bạn đang dùng, đặt `SMS_COST_PER_MESSAGE_VND` trong `.env` thành số nguyên tính bằng đồng rồi khởi động lại Node-RED. Khi để trống, dashboard hiển thị ví dụ gói MobiQ với 200 đ/SMS nội mạng và 250 đ/SMS liên mạng. [Bảng cước MobiQ](https://www.mobifone.vn/dich-vu-di-dong/loai-thue-bao/mobiq-4)

## Trợ lý AI

Điền `OPENROUTER_API_KEY` trong `.env` của `src_merged`. Khởi động lại Node-RED sau khi cập nhật flow, tải lại trang, đăng nhập và chọn hộp. Chọn câu hỏi mẫu hoặc nhập câu hỏi rồi bấm **Gửi câu hỏi**. Mỗi câu hỏi được xử lý độc lập. OpenRouter và nhà cung cấp mô hình nhận câu hỏi và kết quả tra cứu. Tránh nhập thông tin định danh trong câu hỏi và tên cữ.

| Tool | Kết quả |
| --- | --- |
| `get_current_time` | Ngày và giờ hiện tại ở Việt Nam (UTC+7). Các công cụ khác cũng trả giờ Việt Nam. |
| `get_pillboxes` | Tên hộp và số cữ của từng hộp thuộc tài khoản |
| `get_schedules` | Lịch theo tên cữ hoặc khoảng giờ |
| `get_next_dose` | Cữ gần nhất và số phút còn lại |
| `get_pillbox_status` | Kết nối, nắp, LED, cấu hình, cữ đang chờ và mẫu nhiệt ẩm gần nhất trong 24 giờ |
| `get_medication_logs` | Lịch sử nhắc, mở nắp và bỏ cữ |
| `get_medication_statistics` | Số cữ theo trạng thái, tỷ lệ đúng giờ trên cữ đã kết thúc, độ trễ trung bình của các cữ đã mở |
| `get_medication_trends` | Số cữ và độ trễ theo từng ngày có dữ liệu |
| `get_temperature_logs` | Mẫu nhiệt độ, độ ẩm và ngưỡng tại lúc đo |
| `get_temperature_statistics` | Nhiệt độ thấp nhất, cao nhất, trung bình và số mẫu vượt ngưỡng |
| `get_alert_logs` | Trạng thái SMS thử và cảnh báo bỏ cữ |

Sáu tool lịch sử và thống kê nhận `from_date`, `to_date` dạng YYYY-MM-DD, gồm cả hai ngày theo giờ Việt Nam, tối đa 31 ngày. Mặc định dùng 7 ngày gần nhất cho cữ và SMS, hôm nay cho nhiệt độ. Nhật ký trả tối đa 30 dòng mới nhất mỗi lần. Thống kê nhiệt độ tính trên tối đa 50.000 mẫu, vượt mức này hãy hỏi khoảng ngày ngắn hơn. Dữ liệu mở nắp chỉ phản ánh sự kiện cảm biến. SMS `accepted` xác nhận gateway tiếp nhận yêu cầu.







chạy full chương trình:
1. tải/clone repo về một folder, gọi tạm là src
2. mở terminal tại folder src trên, chạy npm.cmd install
3. mở powershell chạy ipconfig để lấy ipv4 của mạng hiện tại, mở file env. đưa ipv4 vào chỗ mqtt_host.
4. mở 1 window terminal mới, chạy khởi động mosquitto (có thể chỉnh lại tùy vào việc mosquitto được cài đặt ra sao): 
& "$env:ProgramFiles\mosquitto\mosquitto.exe" ` -c "$env:LOCALAPPDATA\pillbox-mqtt\mosquitto.conf" -v
5. quay lại window chạy npm install, chạy: npm.cmd start
-> chạy website, trỏ theo link https thêm đuôi /ui/ để ra được dashboard
6. đăng nhập website xài như bth. 
7. nếu muốn dừng -> window npm combo ctrl + C rồi nhập Y, window mosquitto thì chỉ cần ctrl + C.
NHỚ LÀ (ĐỔI MẠNG THÌ ĐỔI MQTT_HOST TRONG env. = IPV4) -> bật mosquitto -> bật node-red. có cảnh báo đỏ supabase ko kết nối được thì check mạng ổn định không. 
