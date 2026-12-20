package vn.pillbox.sms

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.Inet4Address
import java.net.Socket
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread
import vn.pillbox.sms.GatewayHttp.Reply

class GatewayService : Service() {
    data class Session(val line: Line, val address: String, val pairing: String = "")
    companion object {
        @Volatile var session: Session? = null
            private set
        var onChange: (() -> Unit)? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private val connection by lazy { getSystemService(ConnectivityManager::class.java)!! }
    private var network: Network? = null
    private val changes = object : ConnectivityManager.NetworkCallback() {
        override fun onLost(lost: Network) {
            if (lost == network) stopWithError("Đã ngắt Node-RED vì mất Wi-Fi.")
        }
    }
    @Volatile private var running = false
    @Volatile private var server: SSLServerSocket? = null
    @Volatile private var client: Socket? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null || intent.action == "stop") {
            stopSelf()
            return START_NOT_STICKY
        }
        if (running) return START_NOT_STICKY
        try {
            val slot = intent.getIntExtra("slot", 0)
            val line = line(slot)
            if (line.subscription != intent.getIntExtra("sub", -1)) throw SmsError("Hãy chọn lại SIM.")
            val wifi = connection.activeNetwork
            val ip = wifi?.let { connection.getLinkProperties(it) }?.linkAddresses
                ?.map { it.address }?.filterIsInstance<Inet4Address>()?.firstOrNull { it.isSiteLocalAddress }
            if (wifi == null || ip == null ||
                connection.getNetworkCapabilities(wifi)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) != true)
                throw SmsError("Hãy kết nối Wi-Fi riêng cùng mạng với máy chạy Node-RED.")
            startForeground(1, notification(line))
            connection.registerDefaultNetworkCallback(changes, main)
            network = wifi
            val current = Session(line, "https://${ip.hostAddress}:${GatewayTls.PORT}")
            running = true
            session = current
            onChange?.invoke()
            thread(name = "pillbox-gateway") {
                try {
                    val (listener, fingerprint) = GatewayTls.listen(ip)
                    listener.use {
                        server = listener
                        val password = prefs.getString("password", null) ?: GatewayTls.password().also {
                            check(prefs.edit().putString("password", it).commit())
                        }
                        main.post {
                            if (running) {
                                session = current.copy(pairing = "Mã máy  $fingerprint\nMật khẩu  $password")
                                onChange?.invoke()
                            }
                        }
                        while (running) {
                            listener.accept().use { socket ->
                                client = socket
                                if (!running) return@thread
                                val timeout = Runnable { runCatching { socket.close() } }
                                main.postDelayed(timeout, 8000L)
                                try {
                                    socket.soTimeout = 4000
                                    GatewayHttp.serve(socket.getInputStream().buffered(), socket.getOutputStream(),
                                        password) { pairing, body -> receive(current, pairing, body) }
                                } catch (_: IOException) {
                                    // A client may disconnect before completing a request.
                                } finally {
                                    main.removeCallbacks(timeout)
                                    client = null
                                }
                            }
                        }
                    }
                } catch (_: Exception) {
                    main.post { if (running) stopWithError("Không thể mở kết nối HTTPS. Kiểm tra Wi-Fi rồi thử lại.") }
                }
            }
        } catch (e: Exception) {
            stopWithError((e as? SmsError)?.message ?: "Không bật được kết nối Node-RED.")
        }
        return START_NOT_STICKY
    }

    private fun receive(config: Session, pairing: Boolean, body: String): Reply {
        try {
            val json = JSONObject(body)
            if (!running || network != connection.activeNetwork) return Reply(409)
            if (pairing) return Reply(204)
            val numbers = json.getJSONArray("phoneNumbers")
            val text = json.getJSONObject("textMessage").get("text") as? String ?: return Reply(400)
            if (numbers.length() != 1) return Reply(400)
            val number = Rules.gatewayRecipient(numbers.get(0) as? String ?: return Reply(400), text)
                ?: return Reply(422)
            if (json.has("simNumber") && json.get("simNumber") != config.line.slot) return Reply(409)
            return Reply(202, Sms.submit(this, config.line, number, text, true))
        } catch (_: JSONException) {
            return Reply(400)
        } catch (e: SmsError) {
            report(e.message.orEmpty(), true)
            return Reply(422)
        } catch (_: RuntimeException) {
            report("Không gửi được tin Node-RED. Kiểm tra quyền và SIM.", true)
            return Reply(422)
        }
    }

    private fun notification(line: Line): Notification {
        val channel = "gateway"
        getSystemService(NotificationManager::class.java)!!.createNotificationChannel(
            NotificationChannel(channel, "Kết nối Node-RED", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 0, Intent(this, GatewayService::class.java)
            .setAction("stop"), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, channel).setContentTitle("Đang bật SMS cho Node-RED")
            .setContentText("SIM ${line.slot} · Số nhận theo từng tài khoản")
            .setSmallIcon(R.drawable.mark).setOngoing(true).setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Tắt kết nối", stop).build()).build()
    }

    private fun stopWithError(reason: String) {
        report(reason, true)
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        if (network != null) connection.unregisterNetworkCallback(changes)
        runCatching { server?.close() }
        runCatching { client?.close() }
        session = null
        onChange?.invoke()
        super.onDestroy()
    }
}
