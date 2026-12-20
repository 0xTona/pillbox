# Hộp thuốc SMS

Ứng dụng Kotlin cho Android 13, gói `vn.pillbox.sms`. Tin nhắn được gửi bằng SIM trên điện thoại và có thể bị tính cước.

## Gửi trực tiếp

1. Chép [PillboxSMS.apk](./PillboxSMS.apk) vào OPPO qua USB và mở bằng trình quản lý tệp. Chỉ cho phép cài từ nguồn này nếu bạn tin cậy tệp. Có thể tắt lại quyền cài sau đó. Giữ Play Protect bật.
2. Mở **Hộp thuốc SMS**, chọn **SIM 1** hoặc **SIM 2** và nhập một số di động Việt Nam dạng `0…` hoặc `+84…`. Sửa nội dung có sẵn nếu cần. Bộ đếm sẽ báo khi vượt một SMS.
3. Nhấn **Gửi bằng SIM**, cấp quyền **Điện thoại** để chọn SIM và **SMS** để gửi. Kiểm tra lại tên mạng, SIM, số nhận, nội dung rồi bấm **Gửi**. Nếu khe đã chọn trống, app sẽ dừng.
4. Xem kết quả trong phần SIM gửi. **Đã gửi SMS** là xác nhận gửi của Android. Kiểm tra thêm trên máy nhận khi thử lần đầu. Nếu đang đợi kết quả, tránh bấm lại ngay.

Không cần Wi-Fi hoặc Node-RED để gửi thủ công. App nhớ SIM, số nhận và trạng thái lần gần nhất. App không lưu lịch sử nội dung riêng. Điện thoại có thể lưu tin đã gửi trong ứng dụng nhắn tin của hệ thống.

## Tự động với Node-RED

1. Cài [bản 1.3](./PillboxSMS.apk) trên điện thoại gửi. Cho OPPO và máy tính vào cùng Wi-Fi riêng. Chọn SIM, bật **Kết nối Node-RED**, cấp quyền **Thông báo** để hiện trạng thái và nút dừng, rồi xác nhận. Mở **Xem thông tin ghép nối**. Bỏ trống phần gửi thủ công nếu chỉ dùng điện thoại làm Gateway.
2. Trên máy tính, từ thư mục chứa `pillbox-flow.json`, chạy lệnh sau.

   ```powershell
   node tools/pair-sms.cjs
   ```

3. Nhập địa chỉ HTTPS hoặc IP trên app, mã máy và mật khẩu. Mật khẩu không hiện khi gõ. Lệnh kiểm tra chứng chỉ và thông tin đăng nhập qua HTTPS, không gửi SMS. Xác nhận `y` để thay các biến SMS trong `.env`. Giữ file này và mật khẩu riêng tư.
4. Kiểm tra [cấu hình Node-RED của dự án](../README.md#app-hộp-thuốc-sms-trên-android-13). Node gửi tự đọc lại `.env` sau khi ghép nối. Trên Dashboard chọn hộp, nhập số người thân của tài khoản và bấm **Lưu số**, sau đó bấm **Gửi SMS thử** khi sẵn sàng gửi tin thật.
5. Có thể về màn hình chính. Giữ thông báo dịch vụ đang chạy, tránh vuốt đóng app khi demo. Tắt kết nối trong app hoặc từ thông báo khi xong. Mất Wi-Fi hoặc đóng tác vụ sẽ dừng dịch vụ. Sau khi kết nối lại, bật lại công tắc.

**Đổi SIM** bằng cách tắt kết nối, chọn SIM khác rồi bật lại. Giữ `SMS_SIM_NUMBER=app` để điện thoại quyết định SIM gửi. Nếu đổi IP hoặc cài mới ứng dụng, ghép nối lại. Đổi số người thân trên Dashboard hoặc thêm tài khoản không cần cấu hình lại điện thoại.

**Nội dung SMS** — Từ bản 1.3, mỗi yêu cầu đã xác thực có thể gửi nội dung bất kỳ đến một số di động Việt Nam hợp lệ. App từ chối tin trống hoặc dài hơn một SMS. Để đổi lời nhắn, sửa `composeMessage()` trong node **Gửi SMS và lưu kết quả** rồi bấm **Deploy**.

**Chi phí** — tất cả tài khoản dùng chung SIM gửi. App không đặt hạn mức theo phút hoặc giờ. Ô số nhận và nội dung thủ công không ảnh hưởng đến lệnh Node-RED. Máy chủ chỉ lắng nghe trên IP Wi-Fi riêng ở cổng 8443 khi bạn bật. Không mở cổng ra Internet. Dữ liệu gửi tới app qua HTTPS. Khóa riêng nằm trong Android Keystore.

## Nếu không gửi được

- **Thiếu quyền** — xem phần Quyền trong thông tin ứng dụng của OPPO. Android có thể mô tả cả nhóm quyền SMS trên hộp thoại. [Manifest](app/src/main/AndroidManifest.xml) chỉ yêu cầu `SEND_SMS` trong nhóm này. App không yêu cầu đọc, nhận SMS hay danh bạ. [Android giới hạn cấp quyền SEND_SMS theo trình cài đặt](https://developer.android.com/reference/android/Manifest.permission#SEND_SMS). Nếu máy chặn quyền, kiểm tra chính sách cài đặt của máy và giữ các bảo vệ hệ thống bật.
- **SIM chưa hoạt động** — kiểm tra SIM trong cài đặt mạng di động. Thử gửi bằng ứng dụng nhắn tin của OPPO để xác nhận SIM còn sóng và cước.
- **Không ghép nối được** — kiểm tra IP trên app, Wi-Fi không cách ly thiết bị và công tắc kết nối vẫn bật. App không nhận lệnh qua mạng di động hoặc VPN. Dashboard chỉ báo app đã tiếp nhận, trạng thái Android nằm trên điện thoại.

## Nếu OPPO treo ở màn hình Đang cài đặt

Sau khi khởi động lại, kiểm tra **Cài đặt → Ứng dụng → Quản lý ứng dụng**. Nếu đã có Hộp thuốc SMS, mở app trực tiếp. Nếu chưa có và cài từ bộ nhớ trong vẫn treo, có thể cài qua USB trên máy tính chạy dự án.

1. Trên OPPO vào **Cài đặt → Giới thiệu thiết bị → Phiên bản**, chạm **Số phiên bản** 7 lần để bật [tùy chọn nhà phát triển](https://support.oppo.com/en/answer/?aid=neu7554).
2. Tìm **Tùy chọn nhà phát triển** trong Cài đặt và bật **Gỡ lỗi USB**. Dùng cáp dữ liệu nối với máy tính của bạn. Mở khóa điện thoại và chỉ xác nhận [gỡ lỗi USB](https://developer.android.com/tools/adb#Enabling) cho máy tính tin cậy.
3. Trên Windows mở [Cai-qua-USB.cmd](./Cai-qua-USB.cmd) trong thư mục này. Công cụ dùng Node.js và Android SDK Platform-Tools. Kiểm tra tên máy rồi nhập `y` để cài. Nếu có hộp thoại xác nhận trên điện thoại, đọc và xác nhận. Công cụ không tự gỡ bản cũ hay tự cấp quyền.
4. Nếu báo lỗi, ghi lại dòng `Failure [INSTALL_…]`. Khi xong, tắt **Gỡ lỗi USB**. Giữ Play Protect bật.

## Tự build trên Windows

Cần Android SDK Platform 36.1, Build-Tools 36.0.0 và JDK 17 hoặc 21. Mở thư mục này trong Android Studio hoặc dùng PowerShell với hai lệnh sau.

```powershell
cd pillbox-sms
.\build-apk.ps1
```

Script chạy kiểm thử, tạo APK release, ký rồi kiểm tra chữ ký. Lần đầu, script tạo khóa ký riêng và mật khẩu được Windows bảo vệ bằng DPAPI tại `%LOCALAPPDATA%\PillboxSms\Signing`. Giữ lại trên tài khoản Windows này để ký bản cập nhật. Không gửi thư mục khóa cho người khác. Bản debug của Android Studio dùng chữ ký khác.

Từ thư mục cha, chạy `node --test local/*.test.cjs` để kiểm thử backend với dữ liệu giả. Không cần chạy lại SQL để cài app.
