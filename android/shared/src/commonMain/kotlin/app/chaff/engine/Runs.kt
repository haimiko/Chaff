package app.chaff.engine

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/*
 * Runs beyond noise sessions: price checks, linked-account sessions and the validation probe.
 * They share the engine's one-run-at-a-time lock, live status and cancel flag.
 */

/**
 * Price check: each URL in [persona]'s aged noise profile, then (3 s later) in a fresh empty
 * profile from [freshFactory]. Nothing is clicked; no screenshots, HARs or cookies are saved.
 */
suspend fun ChaffEngine.runPriceCheck(
    personaId: String,
    urls: List<String>,
    factory: BrowserFactory,
    freshFactory: suspend () -> NoiseBrowser,
): List<PriceCheckRecord> {
    val p = catalog[personaId] ?: return emptyList()
    val targets = urls.take(PriceCheck.MAX_URLS)
    if (targets.isEmpty() || !runLock.tryLock()) return emptyList()
    val out = ArrayList<PriceCheckRecord>()
    try {
        begin(RunKind.PRICE_CHECK, p.id, targets.size)
        log("Price check: ${targets.size} pages, ${p.name}'s profile vs a fresh one")
        val noise = factory(p)
        val fresh = try { freshFactory() } catch (e: Throwable) { runCatching { noise.close() }; throw e }
        try {
            for ((i, url) in targets.withIndex()) {
                if (cancelRequested) break
                setLive { it.copy(step = i + 1) }
                val host = Urls.bareHost(url) ?: url
                activity(url, "Reading $host as ${p.name}")
                val a = readPrices(noise, url)
                pause(pacing.priceSideGapMs, pacing.priceSideGapMs, "Waiting before the fresh profile")
                activity(url, "Reading $host in a fresh profile")
                val b = readPrices(fresh, url)
                val rec = PriceCheckRecord(platformNow(), url, p.id, a, b, PriceCheck.signals(a, b))
                update { PriceCheck.record(it, rec) }
                out.add(rec)
                log("Price check $host: ${if (rec.signals.isEmpty()) "no signals" else rec.signals.joinToString()}")
            }
        } finally {
            runCatching { noise.close() }
            runCatching { fresh.close() }
        }
    } finally {
        end()
        runLock.unlock()
    }
    return out
}

private suspend fun ChaffEngine.readPrices(b: NoiseBrowser, url: String): PriceSide {
    b.takeRequests()
    val r = b.load(url)
    if (!r.ok) return PriceCheck.side(null, b.takeReach().reached, trackers, r.error)
    var raw = PriceCheck.parseRaw(b.call("prices"))
    var waited = 0L
    while (waited < pacing.pricePollForMs && !cancelRequested) {
        if (raw != null && (PriceCheck.pickPrices(raw).second.isNotEmpty() || Challenge.isChallenge(raw.title, raw.text))) break
        delay(pacing.pricePollEveryMs)
        waited += pacing.pricePollEveryMs.coerceAtLeast(1)
        raw = PriceCheck.parseRaw(b.call("prices"))
    }
    return PriceCheck.side(raw, b.takeReach().reached, trackers)
}

/**
 * A linked-account session: an ordinary persona session (never a sensitive persona) in the
 * linked profile, whose browser applies [LinkedRules.check] to every request. [signedIn] reads
 * login-cookie presence per provider (names only). Providers that sign out, show a challenge or
 * answer 429 are paused and must be re-enabled by hand.
 */
suspend fun ChaffEngine.runLinked(
    factory: BrowserFactory,
    signedIn: suspend (Set<Provider>) -> Map<Provider, Boolean>,
    localHour: Int,
): SessionSummary {
    val s = state.value
    LinkedRules.blocker(s.linked, platformNow(), localHour, today(), s.lastAnonymousRunAt)?.let {
        return SessionSummary(RunKind.LINKED, emptyList(), 0, 0, false, error = it)
    }
    val active = s.linked.activeProviders()
    val before = signedIn(active)
    val notIn = active.filter { before[it] != true }
    if (notIn.isNotEmpty()) {
        update { st -> st.copy(linked = notIn.fold(st.linked) { l, p -> l.with(p) { it.copy(pausedReason = "not signed in", pausedAt = platformNow()) } }) }
        log("Linked accounts: ${notIn.joinToString { it.label }} not signed in; paused")
    }
    val running = active - notIn.toSet()
    if (running.isEmpty()) return SessionSummary(RunKind.LINKED, emptyList(), 0, 0, false, error = "No linked account is signed in")
    val candidates = Planner.eligible(catalog, s).filter { LinkedRules.personaAllowed(it) }
    val p = Weighted.pick(candidates, { s.settings.weightOf(it).value }, kotlin.random.Random.Default)
        ?: return SessionSummary(RunKind.LINKED, emptyList(), 0, 0, false, error = "No non-sensitive persona is switched on")
    var tally: ChaffEngine.RunTally? = null
    val summary = runSolo(p, RunKind.LINKED, factory) { tally = it }
    val t = tally
    val after = signedIn(running)
    val pauses = LinkedRules.pauseTriggers(running, after, t?.challengedHosts.orEmpty(), t?.rateLimitedHosts.orEmpty())
    val now = platformNow()
    update { st ->
        var l = LinkedRules.recordSession(
            st.linked, now, today(),
            LinkedLogEntry(now, p.id, running.map { it.name }, t?.pageHosts?.map { Urls.siteOf(it) }?.distinct().orEmpty(), summary.pages,
                if (pauses.isEmpty()) "" else "paused: " + pauses.entries.joinToString { "${it.key.label} ${it.value.text}" }),
        )
        for ((prov, why) in pauses) l = l.with(prov) { it.copy(pausedReason = why.text, pausedAt = now) }
        st.copy(linked = l)
    }
    for ((prov, why) in pauses) log("Linked accounts: ${prov.label} paused, ${why.text}")
    return summary
}


/**
 * Validation level 3, seeding: each seeded persona visits its configured retailer product pages
 * (once a day). Pages count like any persona page. Never adds to cart or clicks anything.
 */
suspend fun ChaffEngine.runProbeSeed(cfg: ProbeConfig, personaIds: List<String>, factory: BrowserFactory): Int {
    if (!runLock.tryLock()) return 0
    val run = ChaffEngine.RunTally()
    try {
        val jobs = personaIds.mapNotNull { id -> catalog[id]?.let { p -> p to cfg.seeds[id].orEmpty() } }.filter { it.second.isNotEmpty() }
        begin(RunKind.PROBE, null, jobs.sumOf { it.second.size })
        var step = 0
        for ((p, urls) in jobs) {
            if (cancelRequested) break
            val b = factory(p)
            try {
                for (u in urls) {
                    if (cancelRequested) break
                    setLive { it.copy(step = ++step, personaId = p.id) }
                    visit(p, b, u, null, tracked = false, run = run)
                    pause(pacing.gapMinMs, pacing.gapMaxMs, "Taking a break")
                }
            } finally {
                runCatching { b.close() }
            }
        }
        update { st -> st.copy(probe = st.probe.copy(startedAt = st.probe.startedAt.takeIf { it > 0 } ?: platformNow(),
            seededPersonas = personaIds, seedVisits = st.probe.seedVisits + run.pages, lastSeedDay = today())) }
        log("Validation probe: seeded ${run.pages} pages")
        return run.pages
    } catch (e: CancellationException) {
        throw e
    } finally {
        end()
        runLock.unlock()
    }
}

/**
 * Validation level 3, probing: the noise profiles of [personaIds] and the control profile load
 * the same probe pages; the ad links found in every frame are reduced to advertiser domains
 * (read from the link, never requested) and labelled with an interest.
 */
suspend fun ChaffEngine.runProbeCycle(
    cfg: ProbeConfig,
    personaIds: List<String>,
    factory: BrowserFactory,
    controlFactory: suspend () -> NoiseBrowser,
): ProbeCycle? {
    if (!runLock.tryLock()) return null
    try {
        val personas = personaIds.mapNotNull { catalog[it] }
        begin(RunKind.PROBE, null, cfg.probes.size * (personas.size + 1))
        val noise = ArrayList<AdSeen>()
        val control = ArrayList<AdSeen>()
        var pages = 0
        var step = 0
        suspend fun probeIn(b: NoiseBrowser, into: MutableList<AdSeen>, who: String) {
            for (u in cfg.probes) {
                if (cancelRequested) return
                setLive { it.copy(step = ++step) }
                activity(u, "Probe ($who): ${Urls.bareHost(u)}")
                b.takeFrameReports()
                val r = b.load(u)
                if (!r.ok || isChallenged(b)) { b.takeRequests(); continue }
                dwell(b)
                pages++
                b.takeRequests() // probe pages are not counted as noise
                val links = b.takeFrameReports().filter { it.kind == "ads" }.flatMap { it.urls }.distinct()
                links.mapNotNull { Validation.advertiserOf(it, u, trackers) }.distinct().forEach { d ->
                    into.add(AdSeen(d, Validation.interestOf(d, cfg)))
                }
            }
        }
        for (p in personas) {
            if (cancelRequested) break
            val b = factory(p)
            try { probeIn(b, noise, p.name) } finally { runCatching { b.close() } }
        }
        if (!cancelRequested) {
            val c = controlFactory()
            try { probeIn(c, control, "control") } finally { runCatching { c.close() } }
        }
        val cycle = ProbeCycle(platformNow(), noise, control, pages)
        update { st -> st.copy(probe = Validation.addCycle(st.probe, cycle)) }
        log("Validation probe: ${noise.size} ads in noise profiles, ${control.size} in control")
        return cycle
    } finally {
        end()
        runLock.unlock()
    }
}

/** A persona session for validation (level 2): a normal session, not charged to any daily budget. */
suspend fun ChaffEngine.runForValidation(personaId: String, factory: BrowserFactory): SessionSummary {
    val p = catalog[personaId] ?: return SessionSummary(RunKind.PROBE, listOf(personaId), 0, 0, false, error = "Unknown persona")
    return runSolo(p, RunKind.PROBE, factory)
}

/** One page in [personaId]'s profile (level 2's "next run" for cookie persistence). Pages count as usual. */
suspend fun ChaffEngine.visitOnce(personaId: String, url: String, factory: BrowserFactory): Boolean {
    val p = catalog[personaId] ?: return false
    if (!runLock.tryLock()) return false
    try {
        begin(RunKind.PROBE, p.id, 1)
        val b = factory(p)
        try {
            return visit(p, b, url, null, tracked = false, run = ChaffEngine.RunTally())
        } finally {
            runCatching { b.close() }
        }
    } finally {
        end()
        runLock.unlock()
    }
}
