package vn.pillbox.sms

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.UUID

val Context.prefs get() = getSharedPreferences("pillbox", Context.MODE_PRIVATE)
fun Context.granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

fun Context.line(slot: Int): Line {
    if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED)
        throw SmsError("Cần quyền Điện thoại để chọn SIM.")
    return Rules.select(slot) { index ->
        val info = getSystemService(SubscriptionManager::class.java)
            ?.getActiveSubscriptionInfoForSimSlotIndex(index)
        if (info == null || !SubscriptionManager.isValidSubscriptionId(info.subscriptionId)) null
        else Line(info.simSlotIndex + 1, info.subscriptionId, info.carrierName?.toString().orEmpty())
    }
}

fun Context.report(text: String, error: Boolean = false) {
    val time = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
    prefs.edit().putString("result", "$time  ·  $text").putBoolean("error", error).apply()
}

object Sms {
    @Synchronized
    fun submit(context: Context, line: Line, number: String, text: String, remote: Boolean): String {
        if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED)
            throw SmsError("Chưa được cấp quyền gửi SMS.")
        if (context.line(line.slot).subscription != line.subscription)
            throw SmsError("SIM đã thay đổi. Vui lòng chọn lại.")
        if (Rules.normalize(number) != number || text.isBlank()) throw SmsError("Kiểm tra số nhận và tin nhắn.")
        val sms = context.getSystemService(SmsManager::class.java)?.createForSubscriptionId(line.subscription)
            ?: throw SmsError("Thiết bị không hỗ trợ SMS.")
        if (sms.divideMessage(text).size != 1) throw SmsError("Hãy rút gọn nội dung còn một SMS.")
        val id = UUID.randomUUID().toString()
        val source = if (remote) "Node-RED" else "Thủ công"
        val label = "$source · SIM ${line.slot} → …${number.takeLast(4)}"
        val callback = Intent(context, SentReceiver::class.java)
            .setData(Uri.parse("pillbox://sent/$id")).putExtra("label", label)
        val sent = PendingIntent.getBroadcast(context, 0, callback,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
        context.report("$label\nĐã yêu cầu gửi, đang đợi Android xác nhận.")
        sms.sendTextMessage(number, null, text, sent, null)
        return id
    }
}

class SentReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val label = intent.getStringExtra("label") ?: return
        val status = when (resultCode) {
            Activity.RESULT_OK -> "Đã gửi SMS."
            SmsManager.RESULT_ERROR_RADIO_OFF -> "Không gửi được. Hãy tắt chế độ máy bay."
            SmsManager.RESULT_ERROR_NO_SERVICE -> "Không có sóng di động."
            SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "Đã vượt giới hạn gửi SMS của Android."
            else -> "Gửi thất bại (mã $resultCode). Kiểm tra SIM, sóng và tài khoản."
        }
        context.report("$label\n$status", resultCode != Activity.RESULT_OK)
    }
}
