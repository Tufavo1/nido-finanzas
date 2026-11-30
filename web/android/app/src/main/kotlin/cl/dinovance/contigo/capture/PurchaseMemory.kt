// Copyright (c) 2026 Dinovance
package cl.dinovance.contigo.capture

import cl.nido.parser.ParsedCandidate
import org.json.JSONArray
import org.json.JSONObject

/** Memoria cifrada de espejos Falabella–Wallet. La evidencia persistida son hashes y señales de tiempo. */
class PurchaseMemory(store: TextStore, private val max: Int = MAX, onFailure: (String) -> Unit = {}) {
    // R7: leer-modificar-escribir seguro; un fallo pasajero del Keystore no borra las compras recordadas (anti-duplicados)
    private val entries = CheckedJsonList(store, ::parse, ::encode, max, onFailure)

    /** [mirror]: aviso que ya se tomo como duplicado de otra fuente; solo sirve para reconocer su propio reenvio, nunca para emparejar. */
    data class Entry(val source: String, val money: String, val postedAt: Long, val draftId: String, val at: Long, val claimedBy: Set<String> = emptySet(), val mirror: Boolean = false, val evidence: Evidence? = null, val identity: String? = null)

    data class Evidence(
        val owner: String, val bank: String, val merchant: List<String>, val card: String?,
        val plan: String?, val installment: String?, val reference: String?, val installmentValue: String? = null,
    ) {
        companion object {
            private val referencePattern = Regex("""(?i)\b(?:folio|referencia)\s*[:#]?\s*([A-Z0-9-]{4,32})\b""")
            fun of(owner: String?, bank: String, candidate: ParsedCandidate, text: String): Evidence {
                val parts = MerchantKey.of(candidate.merchant.orEmpty()).split(' ').filter(String::isNotEmpty)
                val card = Regex("""(?:·|•|\*)\s*(\d{4})$""").find(candidate.account.orEmpty())?.groupValues?.get(1)
                val reference = referencePattern.find(text)?.groupValues?.get(1)?.takeIf { it.any(Char::isDigit) }?.lowercase()
                return Evidence(
                    NoticeLedger.sha("owner", owner.orEmpty()), bank,
                    parts.map { NoticeLedger.sha("merchant-word", it) },
                    card?.let { NoticeLedger.sha("card", it) },
                    candidate.installmentPlan?.let { NoticeLedger.sha("plan", it.role.name, it.count) },
                    candidate.installment?.let { NoticeLedger.sha("installment", it.n, it.total) },
                    reference?.let { NoticeLedger.sha("reference", it) },
                    candidate.installmentPlan?.valueClp?.let { NoticeLedger.sha("installment-value", it) },
                )
            }
        }

        fun conflicts(other: Evidence): Boolean =
            disagrees(card, other.card) || disagrees(plan, other.plan) ||
                disagrees(installment, other.installment) || disagrees(reference, other.reference) ||
                disagrees(installmentValue, other.installmentValue)

        fun corroborates(other: Evidence): Boolean {
            if (reference != null && reference == other.reference) return true
            val common = minOf(merchant.size, other.merchant.size)
            return common > 0 && merchant.take(common) == other.merchant.take(common)
        }

        private fun disagrees(a: String?, b: String?) = a != null && b != null && a != b
    }

    sealed interface Match {
        data object None : Match
        data object Review : Match
        data class Mirror(val entry: Entry) : Match
    }

    @Synchronized
    fun match(sourcePackage: String, amountClp: Long, postedAt: Long, now: Long, evidence: Evidence, identity: String): Match {
        val src = sourceOf(sourcePackage)
        val money = moneyOf(amountClp)
        val items = load(now)
        items.firstOrNull { it.mirror && it.source == src && it.identity == identity && it.evidence?.owner == evidence.owner }
            ?.let { return Match.Mirror(it) }
        val candidates = items.filter { entry ->
            val old = entry.evidence
            !entry.mirror && entry.source != src && entry.money == money && src !in entry.claimedBy &&
                kotlin.math.abs(entry.postedAt - postedAt) < WINDOW_MILLIS && old != null &&
                old.owner == evidence.owner && old.bank != evidence.bank && !old.conflicts(evidence)
        }
        val compatible = candidates.filter { it.evidence?.corroborates(evidence) == true }
        val entry = compatible.singleOrNull() ?: return if (candidates.isEmpty()) Match.None else Match.Review
        val mirror = Entry(src, money, postedAt, entry.draftId, now, mirror = true, evidence = evidence, identity = identity)
        val saved = entries.commit { list ->
            val marked = list.map { if (it == entry) it.copy(claimedBy = it.claimedBy + src) else it }
            prune(marked + mirror, now)
        }
        return if (saved) Match.Mirror(entry) else Match.Review
    }

    /** Recuerda un gasto que se convirtio en borrador. */
    @Synchronized
    fun add(sourcePackage: String, amountClp: Long, postedAt: Long, draftId: String, now: Long, evidence: Evidence? = null) {
        val entry = Entry(sourceOf(sourcePackage), moneyOf(amountClp), postedAt, draftId, now, evidence = evidence)
        entries.update { list -> prune(if (entry in list) list else list + entry, now) }
    }

    private fun load(now: Long): List<Entry> = entries.view().filter { now - it.at < MAX_AGE_MILLIS }

    private fun prune(items: List<Entry>, now: Long): List<Entry> = items.filter { now - it.at < MAX_AGE_MILLIS }.takeLast(max)

    /** Lanza si el JSON esta dañado. */
    private fun parse(raw: String): List<Entry> {
        val a = JSONArray(raw)
        return (0 until a.length()).map { i ->
            val o = a.getJSONObject(i)
            val claimed = o.optJSONArray("c")?.let { c -> (0 until c.length()).map { c.getString(it) }.toSet() }.orEmpty()
            val evidence = o.optJSONObject("e")?.let { e ->
                val merchant = e.getJSONArray("merchant")
                Evidence(e.getString("owner"), e.getString("bank"), (0 until merchant.length()).map(merchant::getString),
                    e.optString("card").ifBlank { null }, e.optString("plan").ifBlank { null },
                    e.optString("installment").ifBlank { null }, e.optString("reference").ifBlank { null },
                    e.optString("installmentValue").ifBlank { null })
            }
            Entry(o.getString("s"), o.getString("m"), o.getLong("p"), o.getString("d"), o.getLong("a"), claimed, o.optBoolean("x"), evidence, o.optString("i").ifBlank { null })
        }
    }

    private fun encode(items: List<Entry>): String {
        val a = JSONArray()
        items.forEach { e ->
            val row = JSONObject().put("s", e.source).put("m", e.money).put("p", e.postedAt).put("d", e.draftId).put("a", e.at)
                .put("c", JSONArray(e.claimedBy.toList())).put("x", e.mirror).put("i", e.identity)
            e.evidence?.let { evidence ->
                row.put("e", JSONObject().put("owner", evidence.owner).put("bank", evidence.bank)
                    .put("merchant", JSONArray(evidence.merchant)).put("card", evidence.card).put("plan", evidence.plan)
                    .put("installment", evidence.installment).put("reference", evidence.reference)
                    .put("installmentValue", evidence.installmentValue))
            }
            a.put(row)
        }
        return a.toString()
    }

    companion object {
        const val MAX = 200
        /** Ventana de la regla cross-fuente (ver docs/mobile/backend-android.md, «Billetera Google»). */
        const val WINDOW_MILLIS = 10L * 60 * 1000
        const val MAX_AGE_MILLIS = 26L * 60 * 60 * 1000

        private fun sourceOf(pkg: String) = NoticeLedger.sha("purchase-source", pkg)

        private fun moneyOf(amount: Long) = NoticeLedger.sha("purchase-money", amount)
    }
}
