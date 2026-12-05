package app.chaff.android.ui

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.chaff.android.ChaffApp
import app.chaff.android.NoiseService
import app.chaff.android.SessionHost

/**
 * Shows the running session's browser. The WebView is borrowed from the session while this screen
 * is open and handed back (laid out off screen) when it closes; touches are not passed through,
 * so watching never changes what the persona does.
 */
@Composable
fun WatchScreen(onClose: () -> Unit) {
    val ctx = LocalContext.current
    val engine = ChaffApp.engine
    val live by engine.live.collectAsStateWithLifecycle()
    val wv by SessionHost.webView.collectAsStateWithLifecycle()
    val container = remember {
        // Swallows every touch: watching must never steer the persona's browsing.
        object : FrameLayout(ctx) {
            override fun onInterceptTouchEvent(ev: android.view.MotionEvent?) = true
            @android.annotation.SuppressLint("ClickableViewAccessibility")
            override fun onTouchEvent(event: android.view.MotionEvent?) = true
        }
    }

    DisposableEffect(wv) {
        val view = wv
        if (view != null) {
            (view.parent as? ViewGroup)?.removeView(view)
            container.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        onDispose {
            if (view != null && view.parent === container) {
                container.removeView(view)
                SessionHost.park(view)
            }
        }
    }

    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                val p = live.personaId?.let { engine.catalog[it] }
                Text(if (live.running) "${p?.emoji ?: ""} ${p?.name ?: "Starting"}" else "No session running", fontWeight = FontWeight.SemiBold)
                Text(
                    if (live.running) "Step ${live.step}/${live.steps} · ${live.pages} pages · ${live.trackers} tracker contacts · ${live.activity}" else "",
                    fontSize = 12.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            if (live.running) OutlinedButton(enabled = !live.stopping, onClick = { NoiseService.send(ctx, NoiseService.ACTION_STOP_SESSION) }) { Text("Stop") }
            TextButton(onClick = onClose) { Text("Close") }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            AndroidView(
                factory = { container },
                modifier = Modifier.fillMaxSize(),
            )
            if (wv == null) {
                Column(Modifier.align(Alignment.Center).padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(if (live.running) "Switching browser…" else "Nothing to watch right now.")
                    Hint("This is Chaff's own browser. It never sees your own browser's tabs, cookies or history.")
                }
            }
        }
    }
}
