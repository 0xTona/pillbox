// Topics per device. The MQTT broker must restrict writes to the device's own topic.
if (msg.req || msg.res || !msg.payload) return null;
const topic = /^pillbox\/([A-Za-z0-9_-]{1,100})\/(temperature|status)$/.exec(msg.topic);
if (!topic) return null;

const [, deviceId, kind] = topic;
const data = msg.payload;
const baseUrl = env.get("SUPABASE_URL") || "";
const apiKey = env.get("SUPABASE_SECRET_KEY");
const canQuery = apiKey && /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(baseUrl);
const now = Date.now();

if (kind === "temperature") {
    if (msg.retain || !canQuery || !validTime(data.p_measured_at) ||
        !Number.isFinite(data.p_temperature_c) || data.p_temperature_c < -273.15 || data.p_temperature_c > 125) return null;
    const humidity = data.p_humidity_pct;
    if (humidity != null && (!Number.isFinite(humidity) || humidity < 0 || humidity > 100)) return null;
    return rpc("temperature", "pillbox_temperature", {
        p_device_id: deviceId, p_temperature_c: data.p_temperature_c,
        p_measured_at: data.p_measured_at, p_humidity_pct: humidity ?? null
    });
}

// MQTT 3.1.1 clears retain on live delivery. Ignore the stored copy
// sent when subscribing so a stale heartbeat cannot mark the box online.
if (msg.retain || typeof data.online !== "boolean") return null;

const key = "device:" + deviceId;
const devices = flow.get("deviceStatus") || {};
for (const id of Object.keys(devices)) {
    if (!devices[id].receivedAt || now - devices[id].receivedAt > 120000) delete devices[id];
}
const previous = devices[key];
if (data.online === false) {
    devices[key] = { online: false, receivedAt: now, lastHeartbeatAt: previous?.lastHeartbeatAt || null };
    flow.set("deviceStatus", devices);
    return null;
}
const nextConfig = previous?.nextConfig || 0;
devices[key] = {
    receivedAt: now, lastHeartbeatAt: now, online: true,
    lid: ["open", "closed"].includes(data.lid) ? data.lid : "unknown",
    ledOn: data.led_on === true, nextConfig
};
if (canQuery && now >= nextConfig) devices[key].nextConfig = now + 60000;
flow.set("deviceStatus", devices);
if (canQuery && now >= nextConfig) {
    return rpc("device_config", "pillbox_device_config", { p_device_id: deviceId });
}
return null;

function validTime(value) {
    return typeof value === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
        Number.isFinite(Date.parse(value)) && Date.parse(value) <= now + 5000;
}

function rpc(op, endpoint, payload) {
    return {
        source: "mqtt", op, deviceId, method: "POST",
        url: baseUrl + "/rest/v1/rpc/" + endpoint,
        headers: { apikey: apiKey, "Content-Type": "application/json" },
        payload, followRedirects: false, requestTimeout: 9000
    };
}
