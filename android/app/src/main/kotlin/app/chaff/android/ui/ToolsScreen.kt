package app.chaff.android.ui

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.BuildConfig
import app.chaff.android.ChaffApp
import app.chaff.android.LiveValidation
import app.chaff.android.NoiseService
import app.chaff.android.ProbeRun
import app.chaff.android.ProbeWorker
import app.chaff.android.Profiles
import app.chaff.android.WebViewBrowser
import app.chaff.engine.LinkedRules
import app.chaff.engine.PriceCheck
import app.chaff.engine.Progress
import app.chaff.engine.Provider
import app.chaff.engine.Validation
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

/** The Tools tab: price check, validation and linked accounts. */
@Composable
fun ToolsScreen(modifier: Modifier, onSignIn: (Provider) -> Unit) {
    var page by remember { mutableStateOf("menu") }
    if (page != "menu") BackHandler { page = "menu" }
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        when (page) {
            "price" -> PriceCheckPage(onBack = { page = "menu" })
            "validation" -> ValidationPage(onBack = { page = "menu" })
            "linked" -> LinkedPage(onBack = { page = "menu" }, onSignIn = onSignIn)
            else -> {
                Text("Tools", fontSize = 24.sp, fontWeight = FontWeight.Bold)
                ToolRow("Price check", "Does a persona's profile see different prices than a fresh one?") { page = "price" }
                ToolRow("Validation", "Check that Chaff's noise reaches trackers, and whether ads follow it.") { page = "validation" }
                ToolRow("Linked accounts", "Optional: attach noise to your own ad accounts. Off by default.") { page = "linked" }
            }
        }
    }
}

@Composable
private fun ToolRow(title: String, sub: String, onClick: () -> Unit) {
    Section(null, Modifier.clickable(onClick = onClick)) {
        Text(title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Hint(sub)
    }
}

@Composable
private fun Header(title: String, onBack: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = onBack) { Text("‹ Tools") }
        Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold)
    }
}

private fun timeOfMs(ms: Long): String =
    DateTimeFormatter.ofPattern("d MMM HH:mm").format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))

// ---- price check --------------------------------------------------------------------------------

@Composable
private fun PriceCheckPage(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val unlocked = engine.catalog.personas.filter { Progress.isUnlocked(it, Progress.points(s)) }
    var personaId by remember { mutableStateOf(unlocked.firstOrNull()?.id ?: "") }
    var menu by remember { mutableStateOf(false) }
    var urls by remember { mutableStateOf("") }
    Header("Price check", onBack)
    Hint(
        "Opens each product page twice, seconds apart on the same network: in a persona's aged profile and in a brand-new empty " +
            "profile (deleted afterwards). Different prices, a dynamic-pricing tracker, or a page whose data and text disagree are flagged. " +
            "Your own browser and accounts are never used; no screenshots or cookies are saved.",
    )
    Section("Compare") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Profile: ", fontSize = 14.sp)
            TextButton(onClick = { menu = true }) { Text(engine.catalog[personaId]?.let { "${it.emoji} ${it.name}" } ?: "choose") }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                unlocked.forEach { p -> DropdownMenuItem(text = { Text("${p.emoji} ${p.name}") }, onClick = { personaId = p.id; menu = false }) }
            }
        }
        OutlinedTextField(urls, { urls = it }, Modifier.fillMaxWidth(), label = { Text("Product page URLs, one per line (up to ${PriceCheck.MAX_URLS})") }, minLines = 3)
        val clean = PriceCheck.cleanUrls(urls)
        Button(
            enabled = clean.isNotEmpty() && personaId.isNotEmpty() && !live.running,
            onClick = { NoiseService.send(ctx, NoiseService.ACTION_PRICE_CHECK, personaId, clean) },
        ) { Text(if (live.running) "Busy…" else "Check ${clean.size} page${if (clean.size == 1) "" else "s"}") }
        if (live.running && live.kind == app.chaff.engine.RunKind.PRICE_CHECK) Hint("${live.activity} (${live.step} of ${live.steps})")
    }
    val trends = PriceCheck.trends(s.priceChecks).filter { it.readings >= 2 }
    if (trends.isNotEmpty()) Section("Across checks") {
        trends.take(10).forEach { t ->
            Text("${t.url.take(60)}", fontSize = 13.sp)
            Hint("${t.readings} checks · latest gap ${t.latestGap?.let { "%+.2f".format(it) } ?: "n/a"}${if (t.persistent) " · persistent, persona ${if (t.noiseHigher) "pays more" else "pays less"}" else ""}")
        }
    }
    if (s.flaggedDomains.isNotEmpty()) Section("Flagged sites") {
        s.flaggedDomains.forEach { (d, why) -> Text("$d: $why", fontSize = 13.sp) }
    }
    Section("Recent checks") {
        if (s.priceChecks.isEmpty()) Hint("None yet.")
        s.priceChecks.takeLast(15).reversed().forEach { r ->
            Text("${timeOfMs(r.at)} · ${r.url.take(60)}", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            fun side(label: String, x: app.chaff.engine.PriceSide) = "$label: " + when {
                x.error != null -> "failed (${x.error})"
                x.blocked -> "bot check"
                x.prices.isEmpty() -> "no price found"
                else -> x.prices.joinToString(" / ") { "%.2f".format(it) } + " (${x.source})"
            } + " · ${x.trackers.size} trackers"
            Hint(side(engine.catalog[r.personaId]?.name ?: r.personaId, r.noise))
            Hint(side("Fresh", r.fresh))
            if (r.signals.isNotEmpty()) Text("Signals: ${r.signals.joinToString()}", color = Accent, fontSize = 13.sp)
        }
    }
}

// ---- validation ---------------------------------------------------------------------------------

@Composable
private fun ValidationPage(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val cfg = ChaffApp.instance.probeConfig
    var l2File by remember { mutableStateOf(LiveValidation.latest(ctx)) }
    LaunchedEffect(live.running) { l2File = LiveValidation.latest(ctx) }
    Header("Validation", onBack)
    Hint("Four levels, the same on every Chaff platform. Results stay on this phone unless you share a report.")

    NetworkReachSection(s.reach, always = true)

    Section("1 · Counting (automated test)") {
        Hint("An instrumented test serves a made-up site with known tracker requests from inside the test and checks that both of Chaff's counters see exactly those, that only safe links are followed, and that broken and bot-check pages are struck and skipped. Run it with connectedDebugAndroidTest.")
    }

    Section("2 · Live run with an independent capture") {
        Hint("Three persona sessions with both counters, then the profile's tracker ID cookies (values hashed), a next visit, and the cookies again. For the independent capture, run mitmproxy as described in validation/LEVEL2-ANDROID.md while this runs.")
        if (BuildConfig.DEBUG) {
            Button(enabled = !live.running, onClick = { NoiseService.send(ctx, NoiseService.ACTION_LIVE_VALIDATION) }) { Text("Run live validation") }
        } else {
            Hint("Available in debug builds.")
        }
        if (live.running && live.kind == app.chaff.engine.RunKind.PROBE) Hint(live.activity)
        l2File?.let { f ->
            val pass = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(f.readText()).let { (it as kotlinx.serialization.json.JsonObject)["pass"].toString() } }.getOrNull()
            Text("Last report: ${f.name} · ${if (pass == "true") "pass" else "not all checks passed"}", fontSize = 13.sp)
            OutlinedButton(onClick = {
                val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
                val send = Intent(Intent.ACTION_SEND).setType("application/json").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                ctx.startActivity(Intent.createChooser(send, "Share report").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }) { Text("Export / share") }
        }
    }

    Section("3 · Do ads follow the noise? (retargeting probe)") {
        Hint("Once a day, seeded personas visit retailer pages; twice a day, their profiles and a control profile that never runs noise load the same news and recipe pages, and the advertisers behind the ads are counted. Ad links are read, never opened. After 3 to 7 days, seeded interests should show up in the noise profiles significantly more often than in control.")
        Toggle("Run the probe twice a day", "Off by default. Uses data and battery; Android picks the exact times.", s.settings.probeEnabled) { on ->
            engine.update { it.copy(settings = it.settings.copy(probeEnabled = on)) }
            ProbeWorker.sync(ctx)
        }
        val ids = ProbeRun.personas()
        Hint("Seeded personas: ${if (ids.isEmpty()) "none switched on" else ids.joinToString { engine.catalog[it]?.name ?: it }}")
        OutlinedButton(enabled = !live.running && ids.isNotEmpty(), onClick = { NoiseService.send(ctx, NoiseService.ACTION_PROBE_NOW) }) { Text("Seed and probe once now") }
        val interests = ids.mapNotNull { cfg.personaInterest[it] }.toSet()
        val v = Validation.verdict(s.probe, interests)
        StatRow("${s.probe.cycles.size}" to "probe runs", "${v.days}" to "days", "${s.probe.seedVisits}" to "seed pages")
        Text("Noise profiles: ${v.noiseMatched} of ${v.noiseAds} ads matched a seeded interest", fontSize = 13.sp)
        Text("Control: ${v.controlMatched} of ${v.controlAds}", fontSize = 13.sp)
        v.perInterest.forEach { (i, c) -> Hint("$i: ${c.first} noise / ${c.second} control") }
        Text(
            when (v.pass) {
                null -> "Result: needs at least ${Validation.MIN_DAYS} days (z = ${v.z})"
                true -> "Result: PASS (z = ${v.z} ≥ ${Validation.Z_PASS})"
                false -> "Result: no significant effect yet (z = ${v.z})"
            },
            fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
        )
    }

    Section("4 · Does noise reach your real profile? (manual)") {
        Hint(
            "Chaff never reads your own browser. To check by hand: for one week with Chaff off, then one week with it on, open these pages in your usual browser on the same Wi-Fi once a day and tally the ads you see by interest (the personas' themes vs anything else). Noise reaches your own profile only where trackers link devices by network or household, so expect a small effect, if any.",
        )
        cfg.probes.forEach { Text(it, fontSize = 13.sp) }
        Hint("Tally sheet: one row per day; columns: date, Chaff on/off, ads seen, ads matching a persona theme.")
    }
}

// ---- linked accounts -------------------------------------------------------------------------------

@Composable
private fun LinkedPage(onBack: () -> Unit, onSignIn: (Provider) -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val scope = rememberCoroutineScope()
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    var consentFor by remember { mutableStateOf<Provider?>(null) }
    var signedIn by remember { mutableStateOf<Map<Provider, Boolean>>(emptyMap()) }
    LaunchedEffect(s.linked, live.running) { signedIn = Profiles.signedIn(Provider.entries.toSet()) }
    Header("Linked accounts", onBack)
    Hint(
        "Optional and off by default. You sign in to your own ad-platform accounts, by hand, in Chaff's separate linked browser; " +
            "persona noise browsed there then reaches those accounts through their tracking pixels on other sites. Chaff never types, " +
            "reads or stores your password, never opens the platforms' own sites, never clicks, posts, follows or buys, and pauses a " +
            "provider at once if it signs out, shows a challenge or rate-limits. Sensitive personas never run here.",
    )
    consentFor?.let { p ->
        ConsentCard(p, onCancel = { consentFor = null }) {
            engine.update { it.copy(linked = it.linked.with(p) { st -> st.copy(consented = true) }) }
            consentFor = null
            onSignIn(p)
        }
        return
    }
    Provider.entries.forEach { p ->
        val st = s.linked.provider(p)
        val inNow = signedIn[p] == true
        Section(p.label) {
            Hint(p.value)
            when {
                !p.worksOnPhones -> Text("Not available on phones: ${p.risk}", fontSize = 13.sp, color = Muted)
                else -> {
                    Text(
                        when {
                            st.pausedReason != null -> "Paused: ${st.pausedReason}"
                            st.enabled && inNow -> "Linked and active"
                            inNow -> "Signed in, not active"
                            else -> "Not linked"
                        },
                        fontSize = 13.sp, color = if (st.pausedReason != null) Accent else Muted,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (!inNow) {
                            val verified = p.name in VERIFIED_IN_WEBVIEW
                            OutlinedButton(enabled = verified || BuildConfig.DEBUG, onClick = { consentFor = p }) {
                                Text(if (verified) "Link…" else "Link (unverified)…")
                            }
                        } else {
                            OutlinedButton(onClick = {
                                engine.update { it.copy(linked = it.linked.with(p) { x -> x.copy(enabled = !x.enabled || x.pausedReason != null, pausedReason = null) }) }
                            }) { Text(if (st.enabled && st.pausedReason == null) "Pause" else "Activate") }
                            OutlinedButton(onClick = {
                                scope.launch {
                                    LinkedWipe.provider(p)
                                    engine.update { it.copy(linked = it.linked.with(p) { x -> x.copy(enabled = false, pausedReason = null) }) }
                                    engine.log("Linked accounts: signed out of ${p.label} and wiped its cookies")
                                }
                            }) { Text("Sign out & wipe") }
                        }
                    }
                    if (p.name !in VERIFIED_IN_WEBVIEW) Hint("Sign-in inside an app web view has not been confirmed for ${p.label} yet, so it is only offered in debug builds for that check.")
                }
            }
        }
    }
    Section("Sessions") {
        val active = s.linked.activeProviders()
        Hint("Up to ${s.linked.sessionsPerDay} a day, ${LinkedRules.START_HOUR}:00–${LinkedRules.END_HOUR}:00, at least 45 minutes apart. With Background mode on, some scheduled sessions become linked ones.")
        val blocker = LinkedRules.blocker(s.linked, System.currentTimeMillis(), java.time.LocalTime.now().hour, engine.today(), s.lastAnonymousRunAt)
        Button(enabled = !live.running && active.isNotEmpty() && blocker == null, onClick = { NoiseService.send(ctx, NoiseService.ACTION_LINKED_RUN) }) { Text("Run a linked session now") }
        blocker?.let { Hint(it) }
        OutlinedButton(onClick = {
            scope.launch {
                WebViewBrowser.deleteProfile(Profiles.LINKED)
                engine.update { it.copy(linked = it.linked.copy(providers = emptyMap())) }
                engine.log("Linked accounts: all signed out and the linked profile deleted")
            }
        }) { Text("Wipe all linked accounts") }
    }
    Section("Activity under your accounts") {
        if (s.linked.log.isEmpty()) Hint("Nothing yet.")
        s.linked.log.takeLast(20).reversed().forEach { e ->
            Text("${timeOfMs(e.at)} · ${engine.catalog[e.personaId]?.name ?: e.personaId} · ${e.pages} pages", fontSize = 13.sp)
            Hint("${e.providers.joinToString()} · ${e.domains.take(6).joinToString()}${if (e.note.isNotEmpty()) " · ${e.note}" else ""}")
        }
    }
}

/**
 * Providers whose sign-in has been confirmed by hand to work in an Android WebView. None yet:
 * until someone checks, providers are offered only in debug builds, marked unverified.
 */
private val VERIFIED_IN_WEBVIEW = emptySet<String>()

@Composable
private fun ConsentCard(p: Provider, onCancel: () -> Unit, onAgree: () -> Unit) {
    var ticked by remember { mutableStateOf(false) }
    Section("Link ${p.label}?") {
        Text("Why: ${p.value}", fontSize = 14.sp)
        Text("Risk: ${p.risk}", fontSize = 14.sp, color = if (p.extraWarning) Accent else androidx.compose.ui.graphics.Color.Unspecified)
        if (p.extraWarning) Text("Strongly recommended: use a secondary account, not your main one.", color = Accent, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        Hint("Terms of service: automated activity on a signed-in account may break the provider's terms; the provider can challenge, restrict or close the account. You accept that risk.")
        Hint("What Chaff will do: browse persona sites in the linked profile, so ${p.label}'s pixels on those sites see your signed-in account. What it will not do: open ${p.label}'s own pages, type, submit forms, click buttons or ads, post, follow, like, message, buy, or touch account settings.")
        Hint("To check the effect, look at ${p.adPreferencesUrl} in your own browser before linking and again after a week or two.")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(ticked, { ticked = it })
            Text("I understand and want to link my ${p.label} account", fontSize = 14.sp)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(enabled = ticked, onClick = onAgree) { Text("Link") }
            TextButton(onClick = onCancel) { Text("Cancel") }
        }
    }
}

/** "Sign out & wipe": expires every cookie of the provider's domains in the linked profile. */
object LinkedWipe {
    suspend fun provider(p: Provider) {
        for (d in p.domains) for (host in listOf(d, "www.$d", "m.$d", "login.$d", "accounts.$d")) {
            val url = "https://$host/"
            for (name in WebViewBrowser.cookieNames(Profiles.LINKED, url)) LinkedCookies.expire(url, name, d)
        }
    }
}
