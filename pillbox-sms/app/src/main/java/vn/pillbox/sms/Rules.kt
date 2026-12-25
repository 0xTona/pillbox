package vn.pillbox.sms

data class Line(val slot: Int, val subscription: Int, val carrier: String) {
    val name get() = "SIM $slot" + if (carrier.isBlank()) "" else " · $carrier"
}

class SmsError(message: String) : Exception(message)

object Rules {
    fun select(slot: Int, lookup: (Int) -> Line?): Line {
        require(slot in 1..2)
        val selected = lookup(slot - 1)
        if (selected == null || selected.slot != slot)
            throw SmsError("SIM $slot chưa hoạt động. Hãy kiểm tra khe SIM hoặc chọn SIM khác.")
        return selected
    }

    private val phone = Regex("""\+84[35789]\d{8}""")

    fun normalize(input: String): String? {
        val stripped = input.replace(Regex("[ .-]"), "")
        val number = if (stripped.startsWith("0")) "+84" + stripped.drop(1) else stripped
        return number.takeIf(phone::matches)
    }

    fun gatewayRecipient(recipient: String, text: String): String? =
        normalize(recipient)?.takeIf { text.isNotBlank() }
}
