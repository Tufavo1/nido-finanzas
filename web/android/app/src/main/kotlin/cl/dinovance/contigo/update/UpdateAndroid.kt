// Copyright (c) 2026 Dinovance
package cl.dinovance.contigo.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** GET anonimo por HttpURLConnection: sin cookies, sin cabeceras de la persona, sin seguir redirecciones solo. */
class HttpUrlGet(private val timeoutMs: Int = 20_000) : HttpGet {
    override fun get(url: String, headers: Map<String, String>): HttpResponse {
        require(url.startsWith("https://")) { "solo https" }
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = "GET"
        c.connectTimeout = timeoutMs
        c.readTimeout = timeoutMs
        c.instanceFollowRedirects = false
        headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
        val status = c.responseCode
        val body = if (status >= 400) (c.errorStream ?: java.io.ByteArrayInputStream(ByteArray(0))) else c.inputStream
        // Al cerrar el cuerpo se cierra la conexion
        return HttpResponse(status, c.getHeaderField("Location"), object : java.io.FilterInputStream(body) {
            override fun close() { try { super.close() } finally { c.disconnect() } }
        })
    }
}

class PackageApkInspector(private val context: Context) : ApkInspector {
    private val pm get() = context.packageManager

    @Suppress("DEPRECATION")
    private fun archive(file: File, flags: Int) = pm.getPackageArchiveInfo(file.absolutePath, flags)

    override fun packageName(file: File): String? = archive(file, 0)?.packageName

    @Suppress("DEPRECATION")
    override fun versionCode(file: File): Long? = archive(file, 0)?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else it.versionCode.toLong() }

    @Suppress("DEPRECATION")
    override fun sameSignature(file: File): Boolean {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        fun signers(info: android.content.pm.PackageInfo?) =
            (if (Build.VERSION.SDK_INT >= 28) info?.signingInfo?.apkContentsSigners else info?.signatures)
                ?.map { it.toByteArray().toList() }?.toSet()
        val mine = signers(pm.getPackageInfo(context.packageName, flags))
        val theirs = signers(archive(file, flags))
        return mine != null && theirs != null && mine.isNotEmpty() && mine == theirs
    }
}

/** Eventos de la instalacion hacia el plugin (la app puede estar cerrada: entonces no hay a quien avisar). */
object UpdateEvents {
    @Volatile var onInstall: ((status: String, error: String?) -> Unit)? = null
}

/** Resultado del instalador del sistema. No exportado: solo recibe el PendingIntent propio. */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // El sistema pide confirmar la actualizacion: se abre su pantalla
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                try {
                    if (confirm == null) throw IllegalStateException("Falta confirmación del instalador")
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    UpdateEvents.onInstall?.invoke("confirm", null)
                } catch (_: RuntimeException) {
                    cleanup(context)
                    UpdateEvents.onInstall?.invoke("failed", UpdateError.INSTALL_FAILED.name)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> { cleanup(context); UpdateEvents.onInstall?.invoke("installed", null) }
            PackageInstaller.STATUS_FAILURE_ABORTED -> { cleanup(context); UpdateEvents.onInstall?.invoke("cancelled", null) }
            else -> { cleanup(context); UpdateEvents.onInstall?.invoke("failed", UpdateError.INSTALL_FAILED.name) }
        }
    }

    private fun cleanup(context: Context) { File(context.cacheDir, UpdateInstaller.DIR).listFiles()?.forEach { it.delete() } }
}

object UpdateInstaller {
    const val DIR = "updates"
    private const val ACTION = "cl.dinovance.contigo.action.INSTALL_RESULT"

    fun canInstall(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

    /**
     * Sesion de PackageInstaller con el archivo ya verificado. El sistema exige la misma firma y un versionCode mayor.
     * Ronda 5 (TOCTOU): el SHA-256 se vuelve a calcular sobre los MISMOS bytes que se escriben en la sesion; si no es el
     * verificado al descargar, la sesion se abandona y no se instala nada.
     */
    fun install(context: Context, apk: File, expectedSha256: String) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            val md = java.security.MessageDigest.getInstance("SHA-256")
            apk.inputStream().use { input ->
                session.openWrite("nido-update.apk", 0, apk.length()).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) { val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n); out.write(buf, 0, n) }
                    session.fsync(out)
                }
            }
            val written = md.digest().joinToString("") { "%02x".format(it) }
            if (written != expectedSha256) { session.abandon(); throw UpdateException(UpdateError.HASH_MISMATCH) }
            val intent = Intent(context, InstallResultReceiver::class.java).setAction(ACTION)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            session.commit(PendingIntent.getBroadcast(context, id, intent, flags).intentSender)
        }
    }
}
