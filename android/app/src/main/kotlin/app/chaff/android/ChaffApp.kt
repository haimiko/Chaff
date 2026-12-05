package app.chaff.android

import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.PowerManager
import app.chaff.engine.Catalog
import app.chaff.engine.ChaffEngine
import app.chaff.engine.Conditions
import app.chaff.engine.Pacing
import app.chaff.engine.Platform
import app.chaff.engine.ProbeConfig
import app.chaff.engine.TrackerList
import java.io.File
import java.time.LocalDate
import java.time.LocalTime
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

class ChaffApp : Application() {
    lateinit var engine: ChaffEngine
        private set
    lateinit var pageJs: String
        private set
    /** Validation scripts (frame-injected only in validation browsers) and the level 3 probe config. */
    lateinit var counterJs: String
        private set
    lateinit var adScanJs: String
        private set
    lateinit var probeConfig: ProbeConfig
        private set

    /** Scheduler status for the UI and notification ("Next session around 14:30", "Waiting for Wi-Fi"). */
    val schedulerStatus = MutableStateFlow("")

    override fun onCreate() {
        super.onCreate()
        instance = this
        fun asset(name: String) = assets.open(name).bufferedReader().use { it.readText() }
        pageJs = asset("page.js")
        counterJs = asset("validation/counter.js")
        adScanJs = asset("validation/adscan.js")
        probeConfig = ProbeConfig.parse(asset("validation/probes.json"))
        engine = ChaffEngine(
            catalog = Catalog.parse(asset("personas.json")),
            trackers = TrackerList.parse(asset("trackers.json")),
            platform = AndroidPlatform(File(filesDir, "chaff-state.json")),
        )
        if (BuildConfig.DEBUG && getSharedPreferences("dev", MODE_PRIVATE).getBoolean("fastPacing", false)) {
            engine.pacing = FAST_PACING
        }
        // Throwaway price-check profiles that a killed run could not delete.
        MainScope().launch { runCatching { WebViewBrowser.deleteProfilesStartingWith(Profiles.FRESH_PREFIX) } }
        ProbeWorker.sync(this)
    }

    companion object {
        lateinit var instance: ChaffApp
            private set
        val engine: ChaffEngine get() = instance.engine

        /** Debug builds only: short dwells and gaps so a whole session can be checked in about a minute. */
        val FAST_PACING = Pacing(dwellMinMs = 1_500, dwellMaxMs = 3_000, gapMinMs = 1_000, gapMaxMs = 2_000, scrollEveryMinMs = 700, scrollEveryMaxMs = 1_200)
    }
}

/** Local clock and calendar, and the state file (written atomically via a temp file + rename). */
class AndroidPlatform(private val file: File) : Platform {
    override fun now(): Long = System.currentTimeMillis()
    override fun today(): String = LocalDate.now().toString()
    override fun readState(): String? = file.takeIf { it.exists() }?.readText()

    @Synchronized
    override fun writeState(text: String) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
    }
}

/** Reads the device conditions the scheduler gates on. */
object Device {
    fun conditions(ctx: Context): Conditions {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val caps = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        val online = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val wifi = caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) && !cm.isActiveNetworkMetered
        val battery = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val plugged = (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        val pm = ctx.getSystemService(PowerManager::class.java)
        return Conditions(
            localHour = LocalTime.now().hour,
            onWifi = wifi,
            charging = plugged,
            idle = !pm.isInteractive,
            online = online,
        )
    }
}
