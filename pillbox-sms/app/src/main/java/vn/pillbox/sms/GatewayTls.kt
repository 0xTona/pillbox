package vn.pillbox.sms

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.net.InetAddress
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.util.Locale
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.security.auth.x500.X500Principal

object GatewayTls {
    private const val ALIAS = "pillbox-lan"
    const val PORT = 8443

    // The key stays in this app's Android KeyStore. Node pins its public certificate at pairing.
    fun listen(address: InetAddress): Pair<SSLServerSocket, String> {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!store.containsAlias(ALIAS)) {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setCertificateSubject(X500Principal("CN=pillbox.local"))
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                // Android's TLS provider passes the already hashed handshake to KeyStore.
                .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_NONE)
                .build()
            KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply {
                initialize(spec)
                generateKeyPair()
            }
        }
        val cert = store.getCertificate(ALIAS)
        val fingerprint = MessageDigest.getInstance("SHA-256").digest(cert.encoded).take(8)
            .joinToString("") { "%02X".format(Locale.ROOT, it) }.chunked(4).joinToString(" ")
        val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        keys.init(store, null)
        val context = SSLContext.getInstance("TLS").apply { init(keys.keyManagers, null, null) }
        val socket = context.serverSocketFactory.createServerSocket(PORT, 4, address) as SSLServerSocket
        socket.enabledProtocols = arrayOf("TLSv1.3", "TLSv1.2")
        return socket to fingerprint
    }

    fun password(): String {
        val alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
        val random = SecureRandom()
        return (1..16).map { alphabet[random.nextInt(alphabet.length)] }.joinToString("")
    }
}
