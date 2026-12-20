package vn.pillbox.sms

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream

class RulesTest {
    @Test fun mapsPhysicalSlotToSubscription() {
        val lines = listOf(Line(1, 18, "Network A"), Line(2, 7, "Network B"))
        assertEquals(18, Rules.select(1) { lines[it] }.subscription)
        assertEquals(7, Rules.select(2) { lines[it] }.subscription)
        assertEquals(7, Rules.select(2) { if (it == 1) lines[it] else null }.subscription)
    }

    @Test fun missingOrChangedSlotCannotUseTheDefaultSim() {
        assertThrows(SmsError::class.java) { Rules.select(2) { null } }
        assertThrows(SmsError::class.java) { Rules.select(2) { Line(1, 8, "Default") } }
        assertThrows(IllegalArgumentException::class.java) { Rules.select(3) { null } }
    }

    @Test fun onlyVietnameseMobileNumbers() {
        assertEquals("+84981234567", Rules.normalize("098 123-4567"))
        assertEquals("+84981234567", Rules.normalize("+84 981234567"))
        listOf("112", "1900", "0241234567", "1234", "09812345678", "0981234567;0901234567").forEach {
            assertNull(Rules.normalize(it))
        }
    }

    @Test fun gatewayUsesRecipientFromEachRequest() {
        val test = "Tin nhắn thử"
        val auto = "Bạn gọi về hỏi thăm nhé!"
        assertEquals("+84981234567", Rules.gatewayRecipient("0981234567", test))
        assertEquals("+84381234566", Rules.gatewayRecipient("+84381234566", auto))
        assertNull(Rules.gatewayRecipient("0981234567", ""))
        assertNull(Rules.gatewayRecipient("0981234567", "  \n"))
        assertNull(Rules.gatewayRecipient("123", test))
    }

    @Test fun acceptsConsecutiveRecipientsWithoutQuota() {
        repeat(40) { index ->
            val phone = "+849812345" + (10 + index)
            assertEquals(phone, Rules.gatewayRecipient(phone, "Hop thuoc 4: tin nhan thu tu Dashboard."))
        }
    }

    @Test fun pairingIsSeparateFromSending() {
        val auth = "Authorization: Basic cGlsbGJveDp0ZXN0"
        fun request(path: String, login: String, headers: String = "Content-Length: 2"): Int {
            val content = "POST /$path HTTP/1.1\r\n$login\r\nContent-Type: application/json\r\n$headers\r\n\r\n{}"
            val response = ByteArrayOutputStream()
            GatewayHttp.serve(content.byteInputStream(), response, "test") { pairing, _ ->
                if (pairing) GatewayHttp.Reply(204) else GatewayHttp.Reply(202, "id")
            }
            return response.toString().split(' ')[1].toInt()
        }
        assertEquals(204, request("pair", auth))
        assertEquals(202, request("message", auth))
        assertEquals(401, request("message", "Authorization: Basic invalid"))
        assertEquals(404, request("other", auth))
        assertEquals(413, request("message", auth, "Content-Length: 1025"))
        assertEquals(400, request("message", auth, "Content-Length: 2\r\nContent-Length: 2"))
    }
}
