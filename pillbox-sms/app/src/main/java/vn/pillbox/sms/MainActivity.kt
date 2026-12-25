package vn.pillbox.sms

import android.Manifest.permission.POST_NOTIFICATIONS
import android.Manifest.permission.READ_PHONE_STATE
import android.Manifest.permission.SEND_SMS
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.telephony.SmsMessage
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.WindowManager
import android.widget.*

class MainActivity : Activity(), SharedPreferences.OnSharedPreferenceChangeListener {
    private lateinit var phone: EditText
    private lateinit var message: EditText
    private lateinit var sims: RadioGroup
    private lateinit var gateway: Switch
    private lateinit var send: Button
    private lateinit var details: Button
    private lateinit var pairing: TextView
    private val slot get() = if (sims.checkedRadioButtonId == R.id.sim2) 2 else 1
    private val gatewayIntent get() = Intent(this, GatewayService::class.java)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(R.layout.main)
        phone = findViewById(R.id.phone)
        message = findViewById(R.id.message)
        sims = findViewById(R.id.sims)
        gateway = findViewById(R.id.gateway)
        send = findViewById(R.id.send)
        details = findViewById(R.id.details)
        pairing = findViewById(R.id.pairing)
        phone.setText(prefs.getString("phone", ""))
        message.setText(R.string.demo)
        sims.check(if (prefs.getInt("slot", 1) == 2) R.id.sim2 else R.id.sim1)
        sims.setOnCheckedChangeListener { _, _ ->
            if (GatewayService.session == null) prefs.edit().putInt("slot", slot).apply()
            updateSim()
        }
        message.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable) = updateCount()
        })
        updateCount()
        send.setOnClickListener { prepare(false) }
        gateway.setOnClickListener {
            gateway.isChecked = GatewayService.session != null
            if (gateway.isChecked) stopService(gatewayIntent) else prepare(true)
        }
        details.setOnClickListener { reveal(pairing.visibility != View.VISIBLE) }
    }

    override fun onStart() {
        super.onStart()
        prefs.registerOnSharedPreferenceChangeListener(this)
        GatewayService.onChange = ::updateGateway
        updateResult()
    }

    override fun onResume() {
        super.onResume()
        updateGateway()
    }

    override fun onStop() {
        if (GatewayService.onChange != null) GatewayService.onChange = null
        prefs.unregisterOnSharedPreferenceChangeListener(this)
        reveal(false)
        super.onStop()
    }

    override fun onSharedPreferenceChanged(p: SharedPreferences, key: String?) {
        if (key == "result" || key == "error") updateResult()
    }

    private fun updateResult() {
        val result = findViewById<TextView>(R.id.result)
        result.text = prefs.getString("result", "")
        result.visibility = if (result.text.isBlank()) View.GONE else View.VISIBLE
        result.setTextColor(if (prefs.getBoolean("error", false)) 0xFFAC322B.toInt() else getColor(R.color.green))
    }

    private fun updateSim() {
        send.text = getString(R.string.send_sim, slot)
        val carrier = findViewById<TextView>(R.id.carrier)
        carrier.visibility = if (granted(READ_PHONE_STATE)) View.VISIBLE else View.GONE
        if (carrier.visibility == View.VISIBLE) {
            carrier.text = try { line(slot).carrier.ifBlank { "SIM $slot đang hoạt động" } }
                catch (e: Exception) { (e as? SmsError)?.message ?: "Không đọc được SIM." }
        }
    }

    private fun updateCount() {
        val info = SmsMessage.calculateLength(message.text, false)
        val count = findViewById<TextView>(R.id.count)
        count.text = if (info[0] > 1) "Quá dài · Chỉ gửi 1 SMS" else "Còn ${info[2]} ký tự  ·  1 SMS"
        count.setTextColor(if (info[0] > 1) 0xFFAC322B.toInt() else getColor(R.color.muted))
    }

    private fun reveal(show: Boolean) {
        if (show) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        pairing.text = if (show) GatewayService.session?.pairing else ""
        pairing.visibility = if (show) View.VISIBLE else View.GONE
        details.text = if (show) "Ẩn thông tin" else "Xem thông tin ghép nối"
    }

    private fun updateGateway() {
        val session = GatewayService.session
        val enabled = session != null
        gateway.isChecked = enabled
        for (i in 0 until sims.childCount) sims.getChildAt(i).isEnabled = !enabled
        if (session != null) {
            sims.check(if (session.line.slot == 2) R.id.sim2 else R.id.sim1)
        }
        updateSim()
        reveal(false)
        details.visibility = if (session?.pairing.isNullOrBlank()) View.GONE else View.VISIBLE
        findViewById<TextView>(R.id.description).text = when {
            session == null -> "Tự gửi đến số người thân đã lưu trên Dashboard của từng tài khoản."
            session.pairing.isEmpty() -> "Đang tạo kết nối bảo mật…"
            else -> "${session.address}\nSố nhận theo từng tài khoản. Tắt kết nối để đổi SIM."
        }
    }

    private fun prepare(remote: Boolean) {
        val number = if (remote) null else Rules.normalize(phone.text.toString())
        if (!remote && number == null) {
            phone.error = "Nhập số di động Việt Nam bắt đầu bằng 0 hoặc +84."
            phone.requestFocus()
            return
        }
        val text = if (remote) "" else message.text.toString().trim()
        if (!remote && (text.isBlank() || SmsMessage.calculateLength(text, false)[0] != 1)) {
            message.error = "Nhập nội dung vừa một SMS."
            message.requestFocus()
            return
        }
        val permissions = mutableListOf(READ_PHONE_STATE, SEND_SMS)
        if (remote) permissions.add(POST_NOTIFICATIONS)
        val missing = permissions.filterNot { granted(it) }
        if (missing.isNotEmpty()) {
            requestPermissions(missing.toTypedArray(), if (remote) 2 else 1)
            return
        }
        guarded {
            val selected = line(slot)
            val info = if (remote) "${selected.name}\n\nNode-RED chọn số nhận và nội dung tin nhắn. Mỗi yêu cầu gửi một SMS. App không giới hạn số lần gửi."
                else "${selected.name} → $number\n\n$text"
            AlertDialog.Builder(this)
                .setTitle(if (remote) "Bật gửi tự động?" else "Gửi 1 SMS?")
                .setMessage("$info\n\nNhà mạng có thể tính cước.")
                .setNegativeButton("Hủy", null)
                .setPositiveButton(if (remote) "Bật" else "Gửi") { _, _ ->
                    guarded {
                        if (remote) {
                            startService(gatewayIntent.putExtra("slot", selected.slot)
                                .putExtra("sub", selected.subscription))
                        } else {
                            val recipient = requireNotNull(number)
                            prefs.edit().putString("phone", recipient).apply()
                            Sms.submit(this, selected, recipient, text, false)
                        }
                    }
                }.show()
        }
    }

    private fun guarded(action: () -> Unit) {
        try {
            action()
        } catch (e: Exception) {
            val reason = (e as? SmsError)?.message ?: "Không thực hiện được. Kiểm tra quyền ứng dụng và SIM."
            report(reason, true)
            Toast.makeText(this, reason, Toast.LENGTH_LONG).show()
        }
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != 1 && code != 2) return
        if (!granted(READ_PHONE_STATE) || !granted(SEND_SMS) || (code == 2 && !granted(POST_NOTIFICATIONS))) {
            val needed = if (code == 2) "Điện thoại, SMS và Thông báo" else "Điện thoại và SMS"
            AlertDialog.Builder(this).setTitle("Thiếu quyền")
                .setMessage("Vào Cài đặt → Ứng dụng → Hộp thuốc SMS → Quyền. Cần cấp quyền $needed.")
                .setPositiveButton("Đóng", null).show()
        } else prepare(code == 2)
    }
}
