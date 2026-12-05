package app.chaff.android

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import app.chaff.engine.BrowserFactory
import app.chaff.engine.LinkedRules
import app.chaff.engine.runLinked
import app.chaff.engine.runPriceCheck
import java.time.LocalTime
import app.chaff.engine.LiveStatus
import app.chaff.engine.RunKind
import app.chaff.engine.Scheduler
import app.chaff.engine.SessionSummary
import java.text.DateFormat
import java.util.Date
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/**
 * Chaff's Android "tray": a foreground service with a persistent notification. It runs sessions
 * (manual ones and scheduled ones) so they keep going when the app is closed, and while Background
 * mode is on it schedules the next session with jitter.
 *
 * Scheduling honestly respects the OS: the wake-up alarm is inexact and Doze may hold it back;
 * sessions only start when the user's conditions (Wi-Fi, charging, active hours, idle) are met.
 */
class NoiseService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val engine get() = ChaffApp.engine
    private val app get() = ChaffApp.instance
    private var sessionJob: Job? = null
    private var timerJob: Job? = null
    private var screenReceiver: BroadcastReceiver? = null
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    private var lastStartId = 0

    override fun onCreate() {
        super.onCreate()
        running = true
        createChannel(this)
        startInForeground()
        scope.launch {
            combine(engine.live, engine.state, app.schedulerStatus) { live, st, status -> Triple(live, st.settings.backgroundEnabled, status) }
                .distinctUntilChanged()
                .collect { (live, bg, status) -> notify(live, bg, status) }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        startInForeground()
        when (intent?.action) {
            ACTION_RUN_PERSONA -> intent.getStringExtra(EXTRA_PERSONA)?.let { id -> startSession { engine.runManual(id, it) } }
            ACTION_RUN_NOW -> startSession { engine.runAnyNow(it) }
            ACTION_SCRAMBLE -> startSession { engine.runScramble(it) }
            ACTION_STOP_SESSION -> engine.cancel()
            ACTION_TOGGLE_BACKGROUND -> {
                val on = !engine.state.value.settings.backgroundEnabled
                engine.update { it.copy(settings = it.settings.copy(backgroundEnabled = on), nextSessionAt = 0) }
                engine.log(if (on) "Background mode on" else "Background mode off")
            }
            ACTION_PRICE_CHECK -> {
                val persona = intent.getStringExtra(EXTRA_PERSONA)
                val urls = intent.getStringArrayExtra(EXTRA_URLS)?.toList().orEmpty()
                if (persona != null && urls.isNotEmpty()) startJob {
                    engine.runPriceCheck(persona, urls, Profiles.noiseFactory(this), Profiles.freshFactory(this))
                }
            }
            ACTION_LINKED_RUN -> startSession { engine.runLinked(Profiles.linkedFactory(this), Profiles::signedIn, LocalTime.now().hour) }
            ACTION_PROBE_NOW -> startJob { ProbeRun.once(this, forceSeed = true) }
            ACTION_LIVE_VALIDATION -> if (BuildConfig.DEBUG) startJob { LiveValidation.run(this) }
            ACTION_TICK, ACTION_ENSURE, null -> Unit
        }
        reschedule()
        return START_STICKY
    }

    override fun onDestroy() {
        cancelAlarm()
        scope.cancel()
        releaseWakeLock()
        unregisterScreen()
        running = false
        super.onDestroy()
    }

    // ---- sessions ------------------------------------------------------------------------------

    private val factory: BrowserFactory = { p -> WebViewBrowser.create(this, p, app.pageJs) }

    private fun startSession(block: suspend (BrowserFactory) -> SessionSummary) = startJob {
        val r = block(factory)
        r.error?.let { engine.log("Not started: $it") }
    }

    /** Runs one engine job (session, price check, probe, validation) under a wake lock, then reschedules. */
    private fun startJob(block: suspend () -> Unit) {
        if (engine.isRunning || sessionJob?.isActive == true) return
        sessionJob = scope.launch {
            acquireWakeLock()
            try {
                block()
            } catch (e: Throwable) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                Log.e(TAG, "session crashed", e)
                engine.log("Session error: ${e.message}")
            } finally {
                releaseWakeLock()
                unregisterScreen()
                // This job is still "active" inside its own finally; clear it so reschedule() can
                // plan the next background session instead of thinking one is still running.
                sessionJob = null
                reschedule()
            }
        }
    }

    // ---- scheduling ----------------------------------------------------------------------------

    /** Decides what happens next: start a due background session, wait, or stop the service. */
    private fun reschedule() {
        val st = engine.state.value
        if (!st.settings.backgroundEnabled) {
            cancelAlarm()
            timerJob?.cancel()
            app.schedulerStatus.value = ""
            if (st.nextSessionAt != 0L) engine.update { it.copy(nextSessionAt = 0) }
            if (!engine.isRunning && sessionJob?.isActive != true) stopSelfCompletely()
            return
        }
        if (engine.isRunning || sessionJob?.isActive == true) return
        val now = System.currentTimeMillis()
        var next = st.nextSessionAt
        if (next == 0L) {
            next = now + Scheduler.nextDelayMs(st.settings, Random.Default)
            engine.update { it.copy(nextSessionAt = next) }
        }
        if (now >= next) {
            val blocked = Scheduler.blockedReason(engine.state.value, Device.conditions(this), engine.today())
            if (blocked == null) {
                engine.update { it.copy(nextSessionAt = 0) }
                app.schedulerStatus.value = "Starting a session"
                // Now and then, when linked accounts are active and their limits allow, a linked session instead.
                val s = engine.state.value
                val linkedOk = LinkedRules.blocker(s.linked, now, LocalTime.now().hour, engine.today(), s.lastAnonymousRunAt) == null
                if (linkedOk && Random.nextDouble() < 0.5) {
                    startSession { _ ->
                        watchScreenIfIdleOnly()
                        engine.runLinked(Profiles.linkedFactory(this), Profiles::signedIn, LocalTime.now().hour)
                    }
                } else {
                    startSession { f ->
                        watchScreenIfIdleOnly()
                        engine.runBackground(f)
                    }
                }
                return
            }
            app.schedulerStatus.value = blocked
            arm(now + Scheduler.RECHECK_MS)
        } else {
            val t = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(next))
            val st2 = engine.state.value
            app.schedulerStatus.value = "Next session around $t (${st2.backgroundToday.on(engine.today()).count} of ${st2.settings.intensity.runsPerDay} today)"
            arm(next)
        }
    }

    /** Wakes us at [at]: an in-process timer while we are awake, plus an inexact alarm for Doze. */
    private fun arm(at: Long) {
        timerJob?.cancel()
        timerJob = scope.launch {
            delay((at - System.currentTimeMillis()).coerceAtLeast(1_000))
            reschedule()
        }
        val am = getSystemService(AlarmManager::class.java)
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmIntent())
    }

    private fun cancelAlarm() = getSystemService(AlarmManager::class.java).cancel(alarmIntent())

    private fun alarmIntent(): PendingIntent = PendingIntent.getBroadcast(
        this, 1, Intent(this, AlarmReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** "Only when not in use": a scheduled session stops as soon as the screen comes on. */
    private fun watchScreenIfIdleOnly() {
        if (!engine.state.value.settings.onlyWhenIdle) return
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                if (engine.live.value.kind == RunKind.BACKGROUND || engine.live.value.kind == RunKind.LINKED) {
                    engine.log("Phone in use: stopping the scheduled session")
                    engine.cancel()
                }
            }
        }
        ContextCompat.registerReceiver(this, r, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED)
        screenReceiver = r
    }

    private fun unregisterScreen() {
        screenReceiver?.let { runCatching { unregisterReceiver(it) } }
        screenReceiver = null
    }

    private fun acquireWakeLock() {
        // Keeps the CPU awake for the WebView while the screen is off; capped at 30 minutes.
        val wl = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Chaff:session")
        wl.acquire(30 * 60_000L)
        wakeLock = wl
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    /**
     * Stops only if no newer start request has arrived: a plain stopSelf() would also drop a
     * request delivered after the one being handled (for example "background on" right after an
     * ENSURE that found it off), leaving background mode on with no service to run it.
     */
    private fun stopSelfCompletely() {
        if (stopSelfResult(lastStartId)) stopForeground(STOP_FOREGROUND_REMOVE)
    }

    // ---- notification --------------------------------------------------------------------------

    private fun startInForeground() {
        val n = build(engine.live.value, engine.state.value.settings.backgroundEnabled, app.schedulerStatus.value)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
    }

    private fun notify(live: LiveStatus, bg: Boolean, status: String) {
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, build(live, bg, status))
    }

    private fun build(live: LiveStatus, bg: Boolean, status: String): Notification {
        val personaName = live.personaId?.let { engine.catalog[it]?.name }
        val title = when {
            live.running && live.kind == RunKind.SCRAMBLE -> "Scrambling: ${personaName ?: "starting"}"
            live.running && live.kind == RunKind.PRICE_CHECK -> "Price check"
            live.running && live.kind == RunKind.PROBE -> "Validation run"
            live.running && live.kind == RunKind.LINKED -> "Linked accounts: ${personaName ?: "starting"}"
            live.running -> "Browsing as ${personaName ?: "a persona"}"
            bg -> "Background mode on"
            else -> "Chaff is idle"
        }
        val text = when {
            live.running -> "Step ${live.step} of ${live.steps} · ${live.pages} pages · ${live.trackers} tracker contacts"
            bg -> status.ifBlank { "Waiting for the next session" }
            else -> "Background mode is off"
        }
        val b = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chaff)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        if (live.running) {
            if (live.steps > 0) b.setProgress(live.steps, live.step, false)
            b.addAction(0, if (live.stopping) "Stopping…" else "Stop", serviceIntent(this, ACTION_STOP_SESSION, 10))
        } else {
            b.addAction(0, "Run now", serviceIntent(this, ACTION_RUN_NOW, 11))
            b.addAction(0, if (bg) "Pause" else "Resume background", serviceIntent(this, ACTION_TOGGLE_BACKGROUND, 12))
        }
        return b.build()
    }

    companion object {
        private const val TAG = "ChaffService"
        const val CHANNEL_ID = "sessions"
        const val NOTIFICATION_ID = 7

        /** True between onCreate and onDestroy: lets tests and the UI see whether the tray service is up. */
        @Volatile var running = false
            private set
        const val ACTION_ENSURE = "app.chaff.ENSURE"
        const val ACTION_TICK = "app.chaff.TICK"
        const val ACTION_RUN_NOW = "app.chaff.RUN_NOW"
        const val ACTION_RUN_PERSONA = "app.chaff.RUN_PERSONA"
        const val ACTION_SCRAMBLE = "app.chaff.SCRAMBLE"
        const val ACTION_STOP_SESSION = "app.chaff.STOP_SESSION"
        const val ACTION_TOGGLE_BACKGROUND = "app.chaff.TOGGLE_BACKGROUND"
        const val ACTION_PRICE_CHECK = "app.chaff.PRICE_CHECK"
        const val ACTION_LINKED_RUN = "app.chaff.LINKED_RUN"
        const val ACTION_PROBE_NOW = "app.chaff.PROBE_NOW"
        const val ACTION_LIVE_VALIDATION = "app.chaff.LIVE_VALIDATION"
        const val EXTRA_PERSONA = "persona"
        const val EXTRA_URLS = "urls"

        fun createChannel(ctx: Context) {
            val ch = NotificationChannel(CHANNEL_ID, ctx.getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW)
            ch.description = ctx.getString(R.string.channel_description)
            ch.setShowBadge(false)
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
        }

        fun send(ctx: Context, action: String, persona: String? = null, urls: List<String>? = null) {
            val i = Intent(ctx, NoiseService::class.java).setAction(action)
            persona?.let { i.putExtra(EXTRA_PERSONA, it) }
            urls?.let { i.putExtra(EXTRA_URLS, it.toTypedArray()) }
            ContextCompat.startForegroundService(ctx, i)
        }

        private fun serviceIntent(ctx: Context, action: String, code: Int): PendingIntent =
            PendingIntent.getForegroundService(ctx, code, Intent(ctx, NoiseService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)
    }
}

/** The inexact wake-up alarm for the next scheduled session. */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!ChaffApp.engine.state.value.settings.backgroundEnabled) return
        runCatching { NoiseService.send(context, NoiseService.ACTION_TICK) }
            .onFailure { Log.w("ChaffAlarm", "could not start the service from the alarm", it) }
    }
}

/** Resumes Background mode after a restart, when the user asked for that. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val s = ChaffApp.engine.state.value.settings
        if (s.backgroundEnabled && s.startOnBoot) {
            runCatching { NoiseService.send(context, NoiseService.ACTION_ENSURE) }
        }
    }
}
