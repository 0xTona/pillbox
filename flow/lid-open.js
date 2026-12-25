// MQTT pillbox/<device_id>/lid/open → { source: "mqtt", op: "lid_open" }.
// Supabase REST gọi pillbox_lid_open(). Node phản hồi chạy reportLidEvent().

if (msg.retain || !msg.payload || msg.req || msg.res) return null;

const topic = /^pillbox\/([A-Za-z0-9_-]{1,100})\/lid\/open$/.exec(msg.topic);
if (!topic) return null;
const deviceId = topic[1];

const openedAt = msg.payload.p_opened_at;
if (!hasTimestampWithZone(openedAt)) return null;

return recordLidOpen(deviceId, openedAt);

function recordLidOpen(device, time) {
    const apiKey = env.get("SUPABASE_SECRET_KEY");
    const baseUrl = env.get("SUPABASE_URL") || "";
    if (!apiKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(baseUrl)) return null;

    return {
        source: "mqtt",
        op: "lid_open",
        method: "POST",
        url: baseUrl + "/rest/v1/rpc/pillbox_lid_open",
        headers: { apikey: apiKey, "Content-Type": "application/json" },
        payload: { p_device_id: device, p_opened_at: time },
        followRedirects: false,
        requestTimeout: 9000
    };
}

function hasTimestampWithZone(value) {
    return typeof value === "string" &&
        /(Z|[+-][0-9]{2}:[0-9]{2})$/.test(value) &&
        Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 5000;
}
