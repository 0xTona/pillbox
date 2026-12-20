// Chỉ gửi nội dung phản hồi về Dashboard. Không chuyển tiếp dữ liệu nội bộ.
function httpReply(statusCode, payload) {
    return {
        source: "dashboard", op: msg.op, req: msg.req, res: msg.res,
        statusCode, payload, headers: { "Cache-Control": "no-store" }
    };
}
