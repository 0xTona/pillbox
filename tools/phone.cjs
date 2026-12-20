// Dùng riêng cho app Hộp thuốc SMS. Không thay đổi cấu hình TLS của Node-RED.
const https = require('node:https');
const {isIPv4} = require('node:net');
const {X509Certificate} = require('node:crypto');

function phoneAddress(url) {
    const host = /^https:\/\/([0-9.]+):8443$/.exec(url)?.[1];
    return isIPv4(host) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

function postToPhone(url, {body, headers, signal}, certificate) {
    const ca = new X509Certificate(Buffer.from(certificate, 'base64'));
    return new Promise((resolve, reject) => {
        const req = https.request(url, {
            method:'POST', signal, agent:false,
            ca:ca.toString(), servername:'pillbox.local', rejectUnauthorized:true,
            headers:{...headers, 'Content-Length':Buffer.byteLength(body)}
        }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('error', reject);
            res.on('data', chunk => {
                text += chunk;
                if (text.length > 2048) res.destroy(new Error('Phản hồi quá dài.'));
            });
            res.on('end', () => resolve({
                ok:res.statusCode === 202, status:res.statusCode, json:() => JSON.parse(text)
            }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

module.exports = {phoneAddress, postToPhone};
