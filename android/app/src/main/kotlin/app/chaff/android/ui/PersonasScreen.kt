package app.chaff.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.ChaffApp
import app.chaff.android.NoiseService
import app.chaff.engine.Ledger
import app.chaff.engine.Persona
import app.chaff.engine.PersonaWeight
import app.chaff.engine.Urls

/** Run-count colouring: none, one, two, three or more runs. */
private fun runColor(runs: Int): Color = when (runs) {
    0 -> Surface1
    1 -> Color(0xFF1E5E5A)
    2 -> Color(0xFF6B5420)
    else -> Color(0xFF7A3E22)
}

private const val SENSITIVE_NOTE =
    "This persona's theme (health, pregnancy or money) is one ad networks treat as sensitive. What it browses ends up in " +
        "ad profiles tied to your network, and ads on that theme may follow you on this phone. You can turn it off again at any time."

private fun saveWeight(p: Persona, w: PersonaWeight) = ChaffApp.engine.update { st ->
    st.copy(settings = st.settings.copy(personaWeights = st.settings.personaWeights + (p.id to w)))
}

/**
 * Returns a setter for a persona's weight (Off, Low, Normal, High). Turning a sensitive persona
 * on from Off shows a short note first and only applies after the user confirms.
 */
@Composable
private fun rememberWeightSetter(): (Persona, PersonaWeight) -> Unit {
    var pending by remember { mutableStateOf<Pair<Persona, PersonaWeight>?>(null) }
    pending?.let { (p, w) ->
        AlertDialog(
            onDismissRequest = { pending = null },
            title = { Text("Turn on ${p.name}?") },
            text = { Text(SENSITIVE_NOTE) },
            confirmButton = { TextButton(onClick = { saveWeight(p, w); pending = null }) { Text("Turn on") } },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("Cancel") } },
        )
    }
    return { p, w ->
        val wasOff = !ChaffApp.engine.state.value.settings.isOn(p)
        if (p.sensitive && wasOff && w != PersonaWeight.OFF) pending = p to w else saveWeight(p, w)
    }
}

@Composable
fun PersonasScreen(modifier: Modifier) {
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val setWeight = rememberWeightSetter()
    val onCount = engine.catalog.personas.count { s.settings.isOn(it) }
    var open by rememberSaveable { mutableStateOf<String?>(null) }

    LazyVerticalGrid(
        columns = GridCells.Adaptive(150.dp),
        modifier = modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column {
                Text("Personas", fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Hint("Each persona browses in its own profile with its own cookies. Switch on the ones you want to run; tap one to run it now, change how often it comes up, or look after its sites.")
                if (onCount == 0) Text("All personas are off, so no sessions will start. Turn on at least one.", color = Accent, fontSize = 13.sp)
                else Hint("$onCount of ${engine.catalog.personas.size} on.")
            }
        }
        items(engine.catalog.personas, key = { it.id }) { p ->
            val d = s.persona(p.id)
            val on = s.settings.isOn(p)
            val running = live.running && live.personaId == p.id
            Column(
                Modifier
                    .background(runColor(d.runs), RoundedCornerShape(14.dp))
                    .clickable { open = p.id }
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(p.emoji, fontSize = 28.sp)
                    Spacer(Modifier.weight(1f))
                    Switch(checked = on, onCheckedChange = { setWeight(p, if (it) PersonaWeight.NORMAL else PersonaWeight.OFF) })
                }
                Text(p.name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    when {
                        running -> "Running now"
                        !on -> "Off · ${plural(d.runs, "run")}"
                        else -> plural(d.runs, "run")
                    },
                    fontSize = 12.sp, color = if (running) Good else Muted,
                )
                if (p.sensitive) Text("Sensitive", fontSize = 11.sp, color = Accent)
            }
        }
    }
    open?.let { id -> engine.catalog[id]?.let { PersonaSheet(it, onDismiss = { open = null }) } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PersonaSheet(p: Persona, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val s by engine.state.collectAsStateWithLifecycle()
    val live by engine.live.collectAsStateWithLifecycle()
    val d = s.persona(p.id)
    val sites = Ledger.liveSites(p, d)
    val setWeight = rememberWeightSetter()
    var url by remember { mutableStateOf("") }
    var addMsg by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Surface1) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("${p.emoji}  ${p.name}", fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Hint(p.blurb)
            if (p.sensitive) Hint("Sensitive persona: its theme (health, pregnancy, money) ends up in ad profiles tied to your network, and those categories can follow you around. It is never on unless you switch it on.")
            val on = s.settings.isOn(p)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (on) "On" else "Off", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Switch(checked = on, onCheckedChange = { setWeight(p, if (it) PersonaWeight.NORMAL else PersonaWeight.OFF) })
            }
            Text("${plural(d.runs, "run")} · ${plural(d.pages, "page")} · ${d.trackers} tracker contacts", fontSize = 13.sp)

            val running = live.running && live.personaId == p.id
            val blocker = engine.manualBlocker(p.id)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (running) {
                    OutlinedButton(onClick = { NoiseService.send(ctx, NoiseService.ACTION_STOP_SESSION) }) { Text("Stop") }
                } else {
                    Button(enabled = blocker == null, onClick = { NoiseService.send(ctx, NoiseService.ACTION_RUN_PERSONA, p.id); onDismiss() }) {
                        Text("Run ${p.name}")
                    }
                }
            }
            if (!running && blocker != null) Hint(blocker)

            Text("How often in background sessions", fontWeight = FontWeight.SemiBold)
            val current = s.settings.weightOf(p)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                PersonaWeight.entries.forEachIndexed { i, w ->
                    SegmentedButton(
                        selected = current == w,
                        onClick = { setWeight(p, w) },
                        shape = SegmentedButtonDefaults.itemShape(i, PersonaWeight.entries.size),
                    ) { Text(w.name.lowercase().replaceFirstChar { it.uppercase() }, fontSize = 12.sp) }
                }
            }

            Text("Sites (${sites.size})", fontWeight = FontWeight.SemiBold)
            sites.forEach { site ->
                val strikes = d.failures[site] ?: 0
                Row {
                    Text(Urls.bareHost(site) ?: site, fontSize = 13.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (strikes > 0) Text("$strikes/${Ledger.STRIKES_TO_REMOVE} failures", fontSize = 12.sp, color = Bad)
                    else if (site in d.added) Text("added", fontSize = 12.sp, color = Good)
                }
            }
            if (d.removed.isNotEmpty()) {
                Hint("Out of rotation after repeated failures or bot checks: " + d.removed.joinToString { Urls.bareHost(it) ?: it })
            }
            if (d.removedSinceAdd >= Ledger.REMOVED_BEFORE_ADD_PROMPT) {
                Text("${p.name} lost ${d.removedSinceAdd} sites to dead links or bot checks. Add one to keep it varied.", color = Accent, fontSize = 13.sp)
            }
            OutlinedTextField(
                value = url, onValueChange = { url = it; addMsg = null }, singleLine = true,
                label = { Text("Add a site (https://…)") }, modifier = Modifier.fillMaxWidth(),
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(enabled = url.isNotBlank(), onClick = {
                    val err = engine.addSite(p.id, url)
                    addMsg = err ?: "Added!"
                    if (err == null) url = ""
                }) { Text("Add site") }
                addMsg?.let { Text(it, fontSize = 13.sp, color = if (it == "Added!") Good else Bad) }
            }
        }
    }
}
