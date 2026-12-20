// USB only. Never uninstall an existing copy or grant runtime permissions.
const {spawnSync} = require('node:child_process');
const {existsSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline/promises');

const localAdb = join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe');
const adb = existsSync(localAdb) ? localAdb : 'adb';
const apk = join(__dirname, 'PillboxSMS.apk');
const pkg = 'vn.pillbox.sms';

function run(args, timeout = 12000) {
    const result = spawnSync(adb, ['-d', ...args], {encoding:'utf8', timeout, windowsHide:true});
    const output = (result.stdout || '').trim();
    if (result.error?.code === 'ETIMEDOUT')
        throw Error('Hết thời gian chờ. Xem thông báo trên OPPO và kiểm tra danh sách ứng dụng trước khi thử lại.');
    if (result.error?.code === 'ENOENT') throw Error('Máy tính chưa có Android SDK Platform-Tools (adb).');
    if (result.status !== 0 || output.includes('Failure [')) {
        const reason = [output, result.stderr].filter(Boolean).join('\n').trim();
        if (/unauthorized/i.test(reason)) throw Error('Mở khóa OPPO và xác nhận gỡ lỗi USB cho máy tính của bạn.');
        if (/more than one/i.test(reason)) throw Error('Chỉ kết nối một điện thoại qua USB.');
        if (/no (devices|device)|not found|offline/i.test(reason))
            throw Error('Chưa nhận điện thoại. Kiểm tra cáp dữ liệu, chế độ Truyền tệp và Gỡ lỗi USB.');
        throw Error(reason || 'ADB không phản hồi.');
    }
    return output;
}

async function main() {
    if (!existsSync(apk)) throw Error('Đặt PillboxSMS.apk cùng thư mục với công cụ này.');
    const property = key => run(['shell', 'getprop', key]);
    const model = property('ro.product.model');
    const api = Number(property('ro.build.version.sdk'));
    console.log('Điện thoại USB:', model, '· Android API', api);
    if (!(api >= 33)) throw Error('Bản này yêu cầu Android 13 trở lên.');
    const installed = () => run(['shell','pm','list','packages',pkg]).split(/\r?\n/).includes('package:'+pkg);
    const current = installed();
    if (current) {
        const version = run(['shell','dumpsys','package',pkg]).match(/versionName=([^\s]+)/)?.[1];
        console.log('Hộp thuốc SMS đang cài:', version || 'chưa rõ phiên bản');
        if (version !== '1.0') return;
    }
    if (process.argv.includes('--check')) return console.log(current ? 'Đã có bản cập nhật 1.1.' : 'Đã kết nối. Ứng dụng chưa được cài.');
    const rl = createInterface({input:process.stdin, output:process.stdout});
    try {
        const answer = await rl.question(current ? 'Cập nhật lên 1.1 và giữ dữ liệu? (y/N) ' : 'Cài Hộp thuốc SMS lên điện thoại này? (y/N) ');
        if (answer.trim().toLowerCase() !== 'y') return console.log('Đã hủy.');
    } finally { rl.close(); }
    if (property('ro.product.model') !== model) throw Error('Thiết bị đã thay đổi. Hãy kiểm tra lại.');
    console.log('Giữ điện thoại mở khóa và xem yêu cầu xác nhận trên máy.');
    const result = run(current ? ['install','-r',apk] : ['install',apk], 90000);
    if (!installed()) throw Error(result || 'Không xác nhận được kết quả cài đặt.');
    console.log('Cài thành công. Mở Hộp thuốc SMS trên điện thoại.');
}

main().catch(error => {
    process.exitCode = 1;
    console.error(error.message);
}).finally(() => console.log('Sau khi dùng xong, hãy tắt Gỡ lỗi USB trên điện thoại.'));
