// Chạy thủ công từ máy Node-RED, không gửi SMS.
const {connect} = require('node:tls');
const {X509Certificate} = require('node:crypto');
const {readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline/promises');
const {Writable} = require('node:stream');
const {phoneAddress, postToPhone} = require('./phone.cjs');

function certificateAt(host, port = 8443) {
    // Only read the public certificate. No password or application data on this socket.
    return new Promise((resolve, reject) => {
        const socket = connect({host, port, servername:'pillbox.local', rejectUnauthorized:false});
        socket.on('error', reject);
        socket.setTimeout(5000, () => socket.destroy(new Error('Điện thoại không phản hồi.')));
        socket.once('secureConnect', () => {
            const raw = socket.getPeerCertificate().raw;
            socket.end();
            if (raw) resolve(new X509Certificate(raw));
            else reject(new Error('Không có chứng chỉ.'));
        });
    });
}

function verifyCode(cert, code) {
    const pin = cert.fingerprint256.replaceAll(':', '').slice(0, 16);
    if (code.replaceAll(' ', '').toUpperCase() !== pin)
        throw new Error('Mã máy không khớp. Hãy kiểm tra lại địa chỉ và mã trên điện thoại.');
    return cert.raw.toString('base64');
}

function updateConfig(text, config) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const keep = lines.filter(line => {
        const key = /^\s*(?:export\s+)?(\w+)\s*=/.exec(line)?.[1];
        return key !== 'SMS_ALLOWED_NUMBERS' && !Object.hasOwn(config,key);
    });
    return [...keep, ...Object.entries(config).map(([key,value]) => key+'='+value)].join(eol) + eol;
}

async function pair(ask, getCertificate = certificateAt, send = postToPhone) {
    const input = (await ask('Địa chỉ HTTPS trên app (có thể nhập riêng IP) > ')).trim();
    const url = input.startsWith('https://') ? input.replace(/\/$/, '') : 'https://'+input+':8443';
    if (!phoneAddress(url)) throw new Error('Cần IP Wi-Fi riêng và cổng 8443.');
    const cert = await getCertificate(new URL(url).hostname);
    const encoded = verifyCode(cert, await ask('Mã máy trên app > '));
    const password = (await ask('Mật khẩu ghép nối > ', true)).trim();
    if (!/^[a-z2-9]{16}$/.test(password)) throw new Error('Mật khẩu cần đủ 16 ký tự.');
    // The pairing check has a distinct path that never invokes the SMS sender.
    const check = await send(url+'/pair', {
        signal:AbortSignal.timeout(6000),
        headers:{Authorization:'Basic '+Buffer.from('pillbox:'+password).toString('base64'),
            'Content-Type':'application/json'},
        body:'{}'
    }, encoded);
    if (check.status === 403) throw new Error('Cập nhật Hộp thuốc SMS lên bản 1.1 trở lên.');
    if (check.status !== 204) throw new Error('Kiểm tra mật khẩu ghép nối và kết nối trên app.');
    return {SMS_GATEWAY_URL:url, SMS_GATEWAY_USERNAME:'pillbox', SMS_GATEWAY_PASSWORD:password,
        SMS_SIM_NUMBER:'app', SMS_GATEWAY_CERT:encoded};
}

async function main() {
    let muted = false;
    const output = new Writable({write(chunk, encoding, done) {
        if (!muted) process.stdout.write(chunk);
        done();
    }});
    const rl = createInterface({input:process.stdin, output, terminal:!!process.stdin.isTTY, historySize:0});
    try {
        const ask = async (prompt, hidden) => {
            if (!hidden) return rl.question(prompt);
            process.stdout.write(prompt);
            muted = true;
            try { return await rl.question(''); }
            finally { muted = false; process.stdout.write('\n'); }
        };
        const config = await pair(ask);
        const yes = await ask('Lưu Gateway dùng chung cho các tài khoản vào .env? (y/N) > ');
        if (yes.trim().toLowerCase() !== 'y') return console.log('Đã hủy. Không thay đổi .env.');
        const path = join(__dirname, '..', '.env');
        writeFileSync(path, updateConfig(readFileSync(path,'utf8'), config), 'utf8');
        console.log('Đã ghép nối. Mỗi tài khoản lưu số người thân riêng trên Dashboard.');
    } finally {
        rl.close();
    }
}

module.exports = {certificateAt, verifyCode, updateConfig, pair};
if (require.main === module) main().catch(e => {
    console.error('Chưa ghép nối.', e.code || e.message);
    process.exitCode = 1;
});
