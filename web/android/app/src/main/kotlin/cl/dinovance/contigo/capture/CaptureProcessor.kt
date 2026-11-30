// Copyright (c) 2026 Dinovance
package cl.dinovance.contigo.capture

import cl.nido.parser.Confidence
import cl.nido.parser.Kind
import cl.nido.parser.NoticeStyle
import cl.nido.parser.NotificationParser
import cl.nido.parser.ParseRejection
import cl.nido.parser.ParsedCandidate
import java.util.TimeZone

enum class Outcome { IGNORED_PACKAGE, NO_SESSION, NOT_A_MOVEMENT, DUPLICATE, STORED, QUEUE_FULL, FAILED }

interface DraftNotifier {
    fun show(draft: Draft)

    fun cancel(draftId: String)

    /** La bandeja está llena y no se pudo guardar un gasto: hay que avisar a la persona, no perderlo en silencio. */
    fun queueFull() {}

    /** Un gasto se guardo solo (registro automatico): aviso discreto y recordatorio por si el envio no sale. */
    fun autoSaved(draft: Draft) = show(draft)
}

/** Lo que el servicio informa de su salud: sin datos personales ni montos. */
interface HealthRecorder {
    fun recordEvent(nowMillis: Long)

    fun recordFailure(errorClass: String, nowMillis: Long)
}

/**
 * Núcleo de la captura, sin Android para poder probarlo. Orden: lista blanca (antes de leer ningún texto),
 * parser, deduplicación, cola cifrada, notificación. Nada lanza hacia el servicio: ante un aviso malformado
 * se cuenta el fallo por nombre de clase y se sigue (NFR-01, estándares).
 */
class CaptureProcessor(
    private val whitelist: () -> Set<String>,
    private val repository: DraftRepository,
    private val notifier: DraftNotifier,
    private val health: HealthRecorder,
    private val clock: () -> Long,
    private val newId: () -> String,
    /** Paquete de la propia app: nunca se acepta, aunque esté en la lista (evita el bucle aviso -> captura -> aviso) (H-08). */
    private val ownPackage: String? = "cl.dinovance.contigo",
    /** Usuario/hogar activo; los borradores nacen con este dueño (H-06). */
    private val ownerProvider: () -> String? = { null },
    /** En producción sin sesión no se captura nada (no habría dueño al que mostrarlo). */
    private val requireOwner: Boolean = false,
    /** Registro automatico por banco (opt-in). Sin configuracion todo pide confirmacion. */
    private val auto: AutoConfig? = null,
    private val profile: () -> AutoProfile? = { null },
    /** Se llama tras guardar un gasto confirmado automaticamente: agenda el envio en segundo plano. */
    private val onAutoSaved: () -> Unit = {},
    private val autoLog: AutoSavedLog? = null,
    /** Diagnostico local (solo motivo y texto enmascarado) de avisos que no se aceptaron. */
    private val diag: DiagnosticsLog? = null,
    /** Permiso de notificaciones de Android: sin el, el gasto queda en la bandeja pero no se muestra el aviso propio. */
    private val notificationsAllowed: () -> Boolean = { true },
    /** Registro persistente (solo hashes) de avisos ya convertidos en borrador: deduplica reenvios aunque el proceso muera (ronda 5). */
    private val ledger: NoticeLedger? = null,
    /**
     * Regla CROSS-FUENTE (banco + Billetera Google): misma compra avisada por dos apps. Sin almacen persistente se usa una memoria del
     * proceso (pruebas y caminos antiguos); en produccion CaptureGraph pasa una cifrada.
     */
    private val purchases: PurchaseMemory = PurchaseMemory(MemoryTextStore()),
    /** Zona de la persona en un instante (America/Santiago): solo para notar un aviso viejo por la fecha de su texto. */
    private val utcOffset: (Long) -> Long = { SANTIAGO.getOffset(it).toLong() },
    /** Fuentes con captura verificada (BankPresets.VERIFIED); se inyecta solo en pruebas. */
    private val verifiedSources: Set<String> = BankPresets.VERIFIED,
) {
    private class Stored(val owner: String?, val candidate: ParsedCandidate, val key: String, val at: Long)

    // Solo recuerda lo GUARDADO; un descarte no renueva la ventana (H-04).
    private val recent = ArrayList<Stored>()

    /**
     * RF-01: el servicio pregunta ANTES de leer el contenido del aviso. Una app asociada a una fuente NO verificada nunca se acepta,
     * aunque este en la lista o la persona la tuviera encendida: no se lee su texto, no crea borrador ni se guarda sola (2026-11-24).
     */
    fun accepts(packageName: String): Boolean = packageName != ownPackage && packageName in whitelist() && !unverifiedSource(packageName)

    /**
     * Motivo para el diagnostico cuando [accepts] dice que no (sin leer el texto): SOURCE_UNAVAILABLE si es una fuente oculta que la
     * persona tenia encendida; PACKAGE_NOT_ALLOWED si es una fuente verificada fuera de la lista (como antes); null en otro caso
     * (app cualquiera, o fuente oculta que nunca se encendio: no se llena el diagnostico con avisos de un banco que no se uso).
     */
    fun rejection(packageName: String): DiagReason? {
        val cfg = auto ?: return null
        val bank = cfg.bankOfPackage(packageName) ?: return null
        return when {
            bank !in verifiedSources -> if (cfg.autoEnabled(bank)) DiagReason.SOURCE_UNAVAILABLE else null
            packageName == ownPackage -> null
            else -> DiagReason.PACKAGE_NOT_ALLOWED
        }
    }

    private fun unverifiedSource(packageName: String): Boolean = auto?.bankOfPackage(packageName)?.let { it !in verifiedSources } == true

    fun process(packageName: String, title: String?, text: String?, postedAtMillis: Long): Outcome =
        process(IncomingNotice(packageName, title, text, postedAtMillis))

    @Synchronized
    fun process(notice: IncomingNotice): Outcome {
        val now = clock()
        return try {
            handle(notice, now)
        } catch (e: Throwable) {
            health.recordFailure(e.javaClass.simpleName, now)
            Outcome.FAILED
        }
    }

    private fun handle(n: IncomingNotice, now: Long): Outcome {
        val packageName = n.packageName
        val title = n.title
        val text = n.text
        val postedAtMillis = n.postedAtMillis
        val shape = n.shape ?: NoticeShape.of(title, text)
        if (!accepts(packageName)) return Outcome.IGNORED_PACKAGE
        val owner = ownerProvider()
        // Sin sesión no hay dueño: el aviso se guarda sin dueño (no se muestra a nadie) y se recupera al volver a iniciar
        // la misma sesión (R2-03). Siempre queda constancia en la salud del servicio.
        val orphan = requireOwner && owner == null
        val parser = NotificationParser(whitelist())
        val bankId = auto?.bankOfPackage(packageName)
        // Billetera Google se lee con su propio estilo (piezas sueltas, «CLP 20,000»); lo decide la FUENTE, nunca el texto.
        val wallet = bankId == BankPresets.WALLET_ID
        strictDiag = wallet
        val parsed = parser.parseDetailed(packageName, title, text, postedAtMillis, if (wallet) NoticeStyle.WALLET else NoticeStyle.BANK, utcOffset(postedAtMillis))
        val candidate = parsed.candidate
        val raw = listOfNotNull(title?.takeIf { it.isNotBlank() }, text).joinToString(" | ")
        if (candidate == null) {
            val reason = when (parsed.rejection) {
                ParseRejection.DISCARDED -> DiagReason.NOT_AN_EXPENSE
                // Compra en dolares u otra moneda: nunca se guarda como pesos; el diagnostico lo dice para anotarla a mano
                ParseRejection.FOREIGN_CURRENCY -> DiagReason.FOREIGN_CURRENCY
                else -> DiagReason.NO_AMOUNT
            }
            diag(reason, bankId, raw, shape)
            return Outcome.NOT_A_MOVEMENT
        }
        // Pagos a tu tarjeta («Pagaste ... a tu CMR») y transferencias («Transferiste ... a NOMBRE») llegan a la bandeja pero NUNCA
        // se guardan solos: la persona decide a que deuda va o si fue gasto. Un ingreso («Recibiste») se guarda solo como ingreso
        // extra con las mismas barreras que un gasto.
        val isExpense = candidate.kind == Kind.EXPENSE
        // Solo la plata que te mandan («Recibiste»): un abono, devolucion o reversa es INCOME pero lo revisa la persona.
        val isIncome = candidate.kind == Kind.INCOME && parsed.extraIncome
        health.recordEvent(now)
        val ids = NoticeIds.of(n, candidate)
        val crossSource = isExpense && candidate.confidence != Confidence.LOW && !parsed.ambiguousAmount &&
            bankId in BankPresets.VERIFIED && (!requireOwner || owner != null)
        val replay = ledger?.has(ids.identity) == true ||
            repository.list().any { it.noticeIdentity == ids.identity }
        if (replay || sameNoticeUpdated(ids, n, candidate, owner, orphan, now)) {
            diag(DiagReason.DUPLICATE, bankId, raw, shape)
            return Outcome.DUPLICATE
        }
        val crossReview = if (crossSource) {
            when (val result = purchases.match(packageName, candidate.amountClp, postedAtMillis, now,
                PurchaseMemory.Evidence.of(owner, bankId!!, candidate, raw), ids.identity)) {
                is PurchaseMemory.Match.Mirror -> {
                    mergeMirror(ids, candidate, result.entry, owner, orphan, bankId, raw, shape)
                    return Outcome.DUPLICATE
                }
                PurchaseMemory.Match.Review -> true
                PurchaseMemory.Match.None -> false
            }
        } else false
        recent.removeAll { now - it.at >= DEDUPE_WINDOW_MILLIS }
        val key = dedupeKey(candidate.kind, candidate.amountClp, candidate.merchant)
        // Comercio e importe coincidentes solo marcan revisión, incluso dentro de 45 segundos.
        val maybe = crossReview || recent.any {
            it.owner == owner && (it.key == key || (isExpense && it.candidate.kind == Kind.EXPENSE &&
                it.candidate.amountClp == candidate.amountClp && (it.candidate.merchant.isNullOrBlank() || candidate.merchant.isNullOrBlank())))
        }
        // Registro automatico: banco asociado y activado, dentro del tope, confianza ALTA, gasto, categoria aprendida, dueno con
        // perfil vigente y sin duda de duplicado. Cualquier otra cosa pide confirmacion como siempre.
        // Un aviso viejo reentregado (la fecha de su texto es de otro dia) nunca se guarda solo: queda para que la persona decida.
        val stale = parsed.staleDate
        // Un aviso con dos montos distintos (compra y comision) tampoco: se pudo tomar el equivocado (M1).
        val unsure = orphan || maybe || stale || parsed.ambiguousAmount
        val autoCategory = if (unsure || !isExpense) null else autoCategory(packageName, candidate, owner)
        val autoIncome = !unsure && isIncome && autoIncome(packageName, candidate, owner)
        val saveAlone = autoCategory != null || autoIncome
        val draft = Draft(
            newId(), candidate, postedAtMillis, now, if (saveAlone) DraftStatus.CONFIRMED else DraftStatus.PENDING,
            packageName, owner, maybe, autoCategory, saveAlone, ambiguousAmount = parsed.ambiguousAmount, staleDate = stale, noticeIdentity = ids.identity,
        )
        if (!addOrMakeRoom(draft, owner)) {
            health.recordFailure("QueueFull", now)
            diag(DiagReason.QUEUE_FULL, bankId, raw, shape)
            notifier.queueFull()
            return Outcome.QUEUE_FULL
        }
        remember(ids, draft.id)
        if (crossSource) purchases.add(packageName, candidate.amountClp, postedAtMillis, draft.id, now, PurchaseMemory.Evidence.of(owner, bankId!!, candidate, raw))
        recent.add(Stored(owner, candidate, key, now))
        while (recent.size > MAX_RECENT) recent.removeAt(0)
        if (orphan) {
            health.recordFailure("NoSession", now)
            diag(DiagReason.NO_SESSION, bankId, raw, shape)
            return Outcome.NO_SESSION
        }
        // Compra en cuotas: su motivo propio (no un «monto ambiguo» falso) y ya explica por que no se guardo sola
        val installmentReason = installmentReason(candidate)
        if (installmentReason != null) diag(installmentReason, bankId, raw, shape)
        else if (parsed.ambiguousAmount) diag(DiagReason.AMBIGUOUS_AMOUNT, bankId, raw, shape)
        if (installmentReason == null && draft.status == DraftStatus.PENDING && (isExpense || isIncome)) whyNotAuto(packageName, candidate, owner, maybe, bankId, raw, stale)
        if (!notificationsAllowed()) diag(DiagReason.NOTIFICATIONS_OFF, bankId, raw, shape)
        if (draft.autoSaved) {
            val merchant = candidate.merchant?.trim().orEmpty()
            val note = if (isIncome) INCOME_SOURCE else merchant.ifEmpty { "Gasto" }
            autoLog?.add(AutoSavedEntry(draft.id.lowercase(), candidate.amountClp, note, now, false, owner, kind = candidate.kind))
            notifier.autoSaved(draft)
            onAutoSaved()
        } else {
            notifier.show(draft)
        }
        return Outcome.STORED
    }

    // Avisos de Billetera Google: el comercio va al inicio sin «en», asi que el diagnostico usa la mascara estricta (S-20).
    private var strictDiag = false

    private fun diag(reason: DiagReason, bankId: String?, raw: String, shape: NoticeShape? = null) {
        try { diag?.add(reason, bankId, raw, shape, strictDiag) } catch (e: Exception) { health.recordFailure("DiagFailed", clock()) }
    }

    private fun mergeMirror(
        ids: NoticeIds, c: ParsedCandidate, match: PurchaseMemory.Entry,
        owner: String?, orphan: Boolean, bankId: String, raw: String, shape: NoticeShape,
    ) {
        var changed: Draft? = null
        repository.update(match.draftId) { draft ->
            if (draft.ownerKey != owner || draft.status != DraftStatus.PENDING || draft.candidate.kind != Kind.EXPENSE) draft
            else {
                val merged = completeFromMirror(draft.candidate, c)
                if (merged == draft.candidate) draft else draft.copy(candidate = merged).also { changed = it }
            }
        }
        if (!orphan) changed?.let(notifier::show)
        diag(DiagReason.DUPLICATE, bankId, raw, shape)
        remember(ids, match.draftId)
    }

    /**
     * Lo que el aviso espejo agrega a un borrador pendiente: el comercio (con su confianza y cuenta) si no tenia, una sola vez; y las
     * cuotas si el espejo las trae (el banco dice «en 3 cuotas», Billetera no). Mismo monto: el total sigue siendo el mismo.
     */
    private fun completeFromMirror(old: cl.nido.parser.ParsedCandidate, c: cl.nido.parser.ParsedCandidate): cl.nido.parser.ParsedCandidate {
        val fillMerchant = old.merchant.isNullOrBlank() && !c.merchant.isNullOrBlank()
        val adoptPlan = old.installmentPlan == null && c.installmentPlan != null
        return old.copy(
            merchant = if (fillMerchant) c.merchant else old.merchant,
            confidence = if (fillMerchant) c.confidence else old.confidence,
            account = if (fillMerchant) old.account ?: c.account else old.account,
            installment = if (adoptPlan) c.installment else old.installment,
            installmentPlan = if (adoptPlan) c.installmentPlan else old.installmentPlan,
        )
    }

    private class NoticeIds(val identity: String, val slot: String?, val money: String, val stamp: Long) {
        companion object {
            fun of(n: IncomingNotice, candidate: ParsedCandidate): NoticeIds {
                val slot = n.key?.let { NoticeLedger.sha(n.packageName, it) }
                val stamp = if (n.whenMillis > 0 && slot != null) n.whenMillis else n.postedAtMillis
                val content = NoticeLedger.sha(n.packageName, NoticeLedger.contentOf(n.title, n.text))
                return NoticeIds(NoticeLedger.sha(slot ?: n.packageName, stamp, content),
                    slot, NoticeLedger.sha(candidate.kind.name, candidate.amountClp), stamp)
            }
        }
    }

    private fun remember(ids: NoticeIds, draftId: String) {
        try {
            ledger?.add(NoticeLedger.Entry(ids.identity, ids.slot.orEmpty(), ids.money, ids.stamp, draftId, clock()))
        } catch (e: Exception) {
            health.recordFailure("LedgerFailed", clock())
        }
    }

    /** Solo se enriquece una actualización identificable del mismo aviso, con el mismo titular y datos compatibles. */
    private fun sameNoticeUpdated(ids: NoticeIds, n: IncomingNotice, c: ParsedCandidate, owner: String?, orphan: Boolean, now: Long): Boolean {
        val slot = ids.slot ?: return false
        if (n.whenMillis <= 0) return false
        val prev = ledger?.lastInSlot(slot, ids.money, now - SLOT_UPDATE_WINDOW_MILLIS) ?: return false
        if (prev.whenMillis != ids.stamp) return false
        var same = false
        var changed: Draft? = null
        val persisted = repository.update(prev.draftId) { draft ->
            val old = draft.candidate
            val merchant = old.merchant
            val fillsMerchant = merchant.isNullOrBlank() && !c.merchant.isNullOrBlank()
            if (draft.ownerKey != owner || old.kind != c.kind || old.amountClp != c.amountClp ||
                !fillsMerchant || (old.account != null && c.account != null && old.account != c.account) ||
                (old.installmentPlan != null && c.installmentPlan != null && old.installmentPlan != c.installmentPlan) ||
                (old.installment != null && c.installment != null && old.installment != c.installment)) return@update draft
            same = true
            if (draft.status != DraftStatus.PENDING) draft
            else draft.copy(candidate = completeFromMirror(old, c)).also { changed = it }
        }
        if (!same || !persisted) return false
        if (!orphan) changed?.let(notifier::show)
        remember(ids, prev.draftId)
        return true
    }

    /** Motivo de una compra en cuotas o del cobro de una cuota (siempre pendiente); null si no es en cuotas. */
    private fun installmentReason(c: cl.nido.parser.ParsedCandidate): DiagReason? {
        val plan = c.installmentPlan ?: return null
        return when {
            plan.role == cl.nido.parser.InstallmentRole.PRIOR_CHARGE -> DiagReason.INSTALLMENT_CHARGE
            c.installmentTotalUnknown -> DiagReason.INSTALLMENT_TOTAL_UNKNOWN
            else -> DiagReason.INSTALLMENT_PURCHASE
        }
    }

    /** Solo para bancos asociados: por que este gasto no se guardo solo (el primero que aplique). */
    private fun whyNotAuto(packageName: String, c: cl.nido.parser.ParsedCandidate, owner: String?, maybe: Boolean, bankId: String?, raw: String, stale: Boolean = false) {
        val cfg = auto ?: return
        if (bankId == null) return
        val p = profile()
        val reason = when {
            !cfg.autoEnabled(bankId) -> DiagReason.BANK_OFF
            maybe -> DiagReason.DUPLICATE
            stale -> DiagReason.STALE_DATE
            p == null || owner == null || p.ownerKey != owner -> DiagReason.NO_PROFILE
            c.confidence != cl.nido.parser.Confidence.HIGH || (c.kind == Kind.EXPENSE && c.merchant.isNullOrBlank()) -> DiagReason.LOW_CONFIDENCE
            c.amountClp > cfg.maxClp() -> DiagReason.CAP_EXCEEDED
            c.kind == Kind.EXPENSE && (p.categoryFor(c.merchant) ?: p.defaultCategoryId) == null -> DiagReason.CATEGORY_UNKNOWN
            else -> return
        }
        diag(reason, bankId, raw)
    }

    /** Categoria con que el gasto se guarda solo: la aprendida del comercio o, si es nuevo, la general del perfil. null = preguntar. */
    private fun autoCategory(packageName: String, candidate: cl.nido.parser.ParsedCandidate, owner: String?): String? {
        val cfg = auto ?: return null
        val p = autoProfile(cfg, packageName, owner) ?: return null
        val category = p.categoryFor(candidate.merchant) ?: p.defaultCategoryId
        return if (decide(cfg, candidate, category != null)) category else null
    }

    /** Ingreso extra: mismas barreras (banco activado, perfil del dueno, confianza ALTA, tope), sin comercio ni categoria. */
    private fun autoIncome(packageName: String, candidate: cl.nido.parser.ParsedCandidate, owner: String?): Boolean {
        val cfg = auto ?: return false
        autoProfile(cfg, packageName, owner) ?: return false
        return decide(cfg, candidate, false)
    }

    private fun autoProfile(cfg: AutoConfig, packageName: String, owner: String?): AutoProfile? {
        val bank = cfg.bankOfPackage(packageName) ?: return null
        if (!cfg.autoEnabled(bank)) return null
        val p = profile() ?: return null
        return if (owner == null || p.ownerKey != owner) null else p
    }

    private fun decide(cfg: AutoConfig, candidate: cl.nido.parser.ParsedCandidate, hasCategory: Boolean): Boolean =
        cl.nido.parser.AutoCaptureRules.decide(candidate, cl.nido.parser.CaptureSettings(cl.nido.parser.CaptureMode.AUTO, cfg.maxClp()), hasCategory) ==
            cl.nido.parser.CaptureDecision.AUTO_SAVE

    // Si la bandeja esta llena se limpian SOLO borradores de otro dueno de hace mas de 30 dias (nadie los vera). Lo de la
    // persona activa, confirmado o no, jamas se borra (R2-04).
    private fun addOrMakeRoom(draft: Draft, owner: String?): Boolean {
        if (repository.add(draft)) return true
        val cutoff = clock() - FOREIGN_MAX_AGE_MILLIS
        if (repository.purge { it.ownerKey != owner && it.ownerKey != null && it.createdAtMillis < cutoff } == 0) return false
        return repository.add(draft)
    }

    private fun dedupeKey(kind: Kind, amountClp: Long, merchant: String?) = "${kind.name}|$amountClp|${MerchantKey.of(merchant.orEmpty())}"

    companion object {
        const val DEDUPE_WINDOW_MILLIS = 2L * 60 * 1000
        private const val FOREIGN_MAX_AGE_MILLIS = 30L * 24 * 60 * 60 * 1000
        private const val SLOT_UPDATE_WINDOW_MILLIS = 10L * 60 * 1000
        private const val MAX_RECENT = 200
        /** Rotulo del ingreso guardado solo; igual que INCOME_SOURCE de web/src/lib/movements.ts. */
        const val INCOME_SOURCE = "Ingreso extra"
        private val SANTIAGO: TimeZone = TimeZone.getTimeZone("America/Santiago")
    }
}

/** Texto en memoria (sin persistir): memoria cross-fuente por defecto cuando no hay almacen cifrado. */
class MemoryTextStore : TextStore {
    private var value: String? = null

    override fun read(): String? = value

    override fun write(value: String?) { this.value = value }
}
