package app.chaff.android

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.chaff.engine.Planner
import app.chaff.engine.ProbeCycle
import app.chaff.engine.runProbeCycle
import app.chaff.engine.runProbeSeed
import java.util.concurrent.TimeUnit

/**
 * Validation level 3: the retargeting probe. Off by default (Settings > Validation). When on,
 * WorkManager runs it twice a day: once a day the seeded personas visit their retailer pages, and
 * every run both the noise profiles and the control profile load the probe pages and record the
 * ads' advertiser domains. Android decides the exact time (Doze, battery); it needs an unmetered
 * network.
 */
class ProbeWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        if (!ChaffApp.engine.state.value.settings.probeEnabled) return Result.success()
        if (ChaffApp.engine.isRunning) return Result.retry()
        runCatching { setForeground(foregroundInfo()) }
        return if (ProbeRun.once(applicationContext) != null) Result.success() else Result.retry()
    }

    private fun foregroundInfo(): ForegroundInfo {
        NoiseService.createChannel(applicationContext)
        val n = NotificationCompat.Builder(applicationContext, NoiseService.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chaff)
            .setContentTitle("Validation probe")
            .setContentText("Comparing ads in the noise and control profiles")
            .setOngoing(true).setSilent(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ForegroundInfo(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            ForegroundInfo(NOTIFICATION_ID, n)
        }
    }

    companion object {
        private const val WORK = "validation-probe"
        private const val NOTIFICATION_ID = 8

        /** Schedules or cancels the twice-daily probe to match the setting. */
        fun sync(ctx: Context) {
            val wm = WorkManager.getInstance(ctx)
            if (ChaffApp.engine.state.value.settings.probeEnabled) {
                val req = PeriodicWorkRequestBuilder<ProbeWorker>(12, TimeUnit.HOURS)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
                    .build()
                wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req)
            } else {
                wm.cancelUniqueWork(WORK)
            }
        }
    }
}

/** One probe run: seed (if not done today), then one probe cycle. Shared by the worker and the "run now" button. */
object ProbeRun {
    /** Up to two seeded personas that are switched on and unlocked. */
    fun personas(): List<String> {
        val engine = ChaffApp.engine
        val cfg = ChaffApp.instance.probeConfig
        val eligible = Planner.eligible(engine.catalog, engine.state.value).map { it.id }.toSet()
        return cfg.seeds.keys.filter { it in eligible }.take(2)
    }

    suspend fun once(ctx: Context, forceSeed: Boolean = false): ProbeCycle? {
        val engine = ChaffApp.engine
        val cfg = ChaffApp.instance.probeConfig
        val ids = personas()
        if (ids.isEmpty()) { engine.log("Validation probe: no seeded persona is switched on"); return null }
        if (forceSeed || engine.state.value.probe.lastSeedDay != engine.today()) {
            engine.runProbeSeed(cfg, ids, Profiles.noiseFactory(ctx))
        }
        return engine.runProbeCycle(cfg, ids, Profiles.probeFactory(ctx), Profiles.controlFactory(ctx))
    }
}
