// Gửi đúng một yêu cầu, không đi theo chuyển hướng. Hết thời gian thì đóng kết nối.
function requestJson(url, config) {
    const {
        method = "GET", headers = {}, data, timeout = 40000,
        tls = {}, transport = https, maxLength = 2000000
    } = config ?? {};
    const body = data === undefined ? undefined : JSON.stringify(data);
    const options = { method, ...tls, headers: { "Content-Type": "application/json", ...headers } };
    if (body !== undefined) options.headers["Content-Length"] = Buffer.byteLength(body);

    return new Promise((resolve, reject) => {
        const request = transport.request(url, options, response => {
            let text = "";
            response.setEncoding("utf8");
            response.on("error", reject);
            response.on("data", chunk => {
                text += chunk;
                if (text.length > maxLength) response.destroy(new Error("Phản hồi quá dài."));
            });
            response.on("end", () => {
                const status = response.statusCode;
                resolve({ status, ok: status >= 200 && status < 300, json: () => JSON.parse(text) });
            });
        });
        const timer = setTimeout(() => request.destroy(new Error("Hết thời gian chờ.")), timeout);
        request.on("close", () => clearTimeout(timer));
        request.on("error", reject);
        request.end(body);
    });
}
