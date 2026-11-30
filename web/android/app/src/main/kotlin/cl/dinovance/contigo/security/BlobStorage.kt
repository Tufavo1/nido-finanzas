// Copyright (c) 2026 Dinovance
package cl.dinovance.contigo.security

import android.util.AtomicFile
import java.io.File
import java.io.IOException

/** Donde se guardan los bloques ya cifrados. */
interface BlobStorage {
    fun read(): ByteArray?

    fun write(bytes: ByteArray)

    fun hasQuarantine(): Boolean = false

    fun delete()

    /** Datos ilegibles para siempre (clave perdida, archivo dañado): se apartan en vez de borrarse. */
    fun quarantine() = delete()
}

/** Archivo con escritura atómica: un corte de luz a medio guardar no deja el archivo a medias. */
class AtomicFileStorage(private val file: File) : BlobStorage {
    private val atomic = AtomicFile(file)
    // Copia apartada de un bloque ilegible (A1): una sola por archivo; cerrar sesion o borrar la clave tambien la borra.
    private val bad = File(file.path + ".bad")

    override fun read(): ByteArray? = try {
        atomic.readFully()
    } catch (e: java.io.FileNotFoundException) {
        if (file.exists()) throw e
        null
    }

    override fun write(bytes: ByteArray) {
        val out = atomic.startWrite()
        try {
            out.write(bytes)
            out.fd.sync()
            atomic.finishWrite(out)
        } catch (e: IOException) {
            atomic.failWrite(out)
            throw e
        }
        // AtomicFile registra algunos errores de finalización sin lanzar una excepción.
        if (!file.readBytes().contentEquals(bytes)) throw IOException("No se confirmó la escritura atómica")
    }

    override fun hasQuarantine(): Boolean = bad.exists()

    override fun delete() {
        atomic.delete()
        bad.delete()
    }

    override fun quarantine() {
        bad.delete()
        // Si no se puede renombrar se borra como antes: un bloque ilegible no debe hacer fallar cada lectura para siempre.
        if (!atomic.baseFile.renameTo(bad)) bad.delete()
        atomic.delete()
    }
}
