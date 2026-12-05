package app.chaff.android.ui

import android.annotation.SuppressLint
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import app.chaff.android.ChaffApp
import app.chaff.android.Profiles
import app.chaff.android.WebViewBrowser
import app.chaff.engine.Provider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The user signs in to [provider] themselves, in a visible WebView on the linked profile. Chaff
 * does nothing on this screen: no automation, no autofill, no reading of the page or the form.
 * When the user taps Done, only the presence of the provider's login cookie is checked.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun LinkedSignInScreen(provider: Provider, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val webView = remember {
        WebView(ctx).apply {
            if (WebViewBrowser.profilesSupported) {
                ProfileStore.getInstance().getOrCreateProfile(Profiles.LINKED)
                WebViewCompat.setProfile(this, Profiles.LINKED)
            }
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.setSupportMultipleWindows(false)
            settings.allowFileAccess = false
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val scheme = request.url.scheme?.lowercase()
                    return scheme != "http" && scheme != "https"
                }
            }
            webChromeClient = WebChromeClient()
            loadUrl(provider.signInUrl)
        }
    }
    DisposableEffect(Unit) { onDispose { webView.stopLoading(); webView.destroy() } }
    fun finish() {
        scope.launch {
            val ok = Profiles.signedIn(setOf(provider))[provider] == true
            ChaffApp.engine.update { it.copy(linked = it.linked.with(provider) { st -> st.copy(enabled = ok, pausedReason = null) }) }
            ChaffApp.engine.log(if (ok) "Linked accounts: ${provider.label} linked" else "Linked accounts: ${provider.label} sign-in not completed")
            onDone()
        }
    }
    BackHandler { if (webView.canGoBack()) webView.goBack() else finish() }
    Column(Modifier.fillMaxSize().systemBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Sign in to ${provider.label} yourself. Chaff does not see what you type.", fontSize = 13.sp, modifier = Modifier.weight(1f))
            Button(onClick = { finish() }) { Text("Done") }
            TextButton(onClick = { finish() }) { Text("Cancel") }
        }
        AndroidView({ webView }, Modifier.fillMaxSize())
    }
}

/** Cookie removal in the linked profile (names only; values are never read). */
object LinkedCookies {
    suspend fun expire(url: String, name: String, domain: String) = withContext(Dispatchers.Main) {
        val cm = if (WebViewBrowser.profilesSupported) ProfileStore.getInstance().getOrCreateProfile(Profiles.LINKED).cookieManager else CookieManager.getInstance()
        val past = "Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0"
        // Host-only and domain cookies, plain and Secure: whichever form the cookie was set in.
        cm.setCookie(url, "$name=; $past; Path=/; Secure")
        cm.setCookie(url, "$name=; $past; Path=/; Domain=.$domain; Secure")
        cm.setCookie(url, "$name=; $past; Path=/")
        cm.setCookie(url, "$name=; $past; Path=/; Domain=.$domain")
        cm.flush()
    }
}
