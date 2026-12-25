package vn.pillbox.sms

import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.Base64

// One small JSON request per TLS connection. No keep-alive, chunking or redirects.
object GatewayHttp {
    private fun InputStream.headerLine(): String {
        val line = StringBuilder()
        while (line.length < 1024) {
            val ch = read()
            if (ch == 13 && read() == 10) return line.toString()
            require(ch in 32..126)
            line.append(ch.toChar())
        }
        throw IllegalArgumentException()
    }

    fun serve(input: InputStream, output: OutputStream, password: String, handle: (Boolean, String) -> Reply) {
        val response = try {
            readRequest(input, password, handle)
        } catch (_: IllegalArgumentException) {
            Reply(400)
        }
        if (response.code == 204) {
            output.write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".toByteArray())
            output.flush()
            return
        }
        val json = (response.id?.let { """{"id":"$it","state":"Pending"}""" }
            ?: """{"state":"Failed"}""").toByteArray()
        val reason = if (response.code == 202) "Accepted" else "Rejected"
        output.write(("HTTP/1.1 ${response.code} $reason\r\nContent-Type: application/json\r\n" +
            "Content-Length: ${json.size}\r\nConnection: close\r\n\r\n").toByteArray())
        output.write(json)
        output.flush()
    }

    data class Reply(val code: Int, val id: String? = null)

    private fun readRequest(input: InputStream, password: String, handle: (Boolean, String) -> Reply): Reply {
        val pairing = when (input.headerLine()) {
            "POST /pair HTTP/1.1" -> true
            "POST /message HTTP/1.1" -> false
            else -> return Reply(404)
        }
        val headers = mutableMapOf<String, String>()
        while (true) {
            val line = input.headerLine()
            if (line.isEmpty()) break
            val name = line.substringBefore(':').lowercase()
            require(headers.size < 24 && ':' in line && name.matches(Regex("[a-z0-9-]+")) && name !in headers)
            headers[name] = line.substringAfter(':').trim()
        }
        val expected = "Basic " + Base64.getEncoder().encodeToString("pillbox:$password".toByteArray())
        if (!MessageDigest.isEqual(expected.toByteArray(), headers["authorization"].orEmpty().toByteArray()))
            return Reply(401)
        require("transfer-encoding" !in headers)
        require(headers["content-type"]?.substringBefore(';')?.trim() == "application/json")
        val length = headers["content-length"]?.toIntOrNull() ?: return Reply(411)
        if (length !in 1..1024) return Reply(413)
        val body = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val bytes = input.read(body, offset, length - offset)
            require(bytes > 0)
            offset += bytes
        }
        return handle(pairing, String(body, Charsets.UTF_8))
    }
}
