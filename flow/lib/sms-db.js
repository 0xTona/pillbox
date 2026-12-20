function normalizePhone(value) {
    if (typeof value !== "string") return null;
    const phone = value.replace(/[ .-]/g, "").replace(/^0/, "+84");
    return /^\+84[35789]\d{8}$/.test(phone) ? phone : null;
}

async function supabase(path, method = "GET", data) {
    const response = await requestJson(env.get("SUPABASE_URL") + "/rest/v1/" + path, {
        method, data, timeout: 6000,
        headers: { apikey: env.get("SUPABASE_SECRET_KEY"), Prefer: "return=representation" }
    });
    if (response.ok) return response.json();
    const error = new Error("Supabase");
    if (response.status === 404) error.code = response.json().code;
    throw error;
}
