package ai.handsmb;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.IBinder;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

@CapacitorPlugin(name = "NativeAuth")
public class NativeAuthPlugin extends Plugin {
    private static final String PREFS_NAME = "handsmobile_native_auth";
    private static final String KEY_PENDING_STATE = "pending_state";
    private static final Object LOCK = new Object();

    private static volatile WeakReference<NativeAuthPlugin> activeInstance = new WeakReference<>(null);
    private static volatile String pendingStateStatic = "";
    private static volatile JSObject bufferedResult = null;
    private static volatile String bufferedError = null;

    private volatile PluginCall pendingCall = null;

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        synchronized (LOCK) {
            if (pendingStateStatic.isEmpty()) {
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                pendingStateStatic = prefs.getString(KEY_PENDING_STATE, "");
            }
        }
    }

    @PluginMethod
    public void startGoogleAuth(PluginCall call) {
        String url = call.getString("url", "");
        String state = call.getString("state", "");
        if (url == null || !url.toLowerCase(Locale.US).startsWith("https://")) {
            call.reject("Auth URL must start with https://");
            return;
        }
        if (state == null || !state.matches("^[a-zA-Z0-9_-]{8,128}$")) {
            call.reject("Invalid auth state token.");
            return;
        }

        synchronized (LOCK) {
            if (pendingCall != null) {
                pendingCall.reject("Replaced by a newer sign-in attempt.");
                pendingCall = null;
            }
            pendingCall = call;
            pendingStateStatic = state;
            bufferedResult = null;
            bufferedError = null;
            getContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_PENDING_STATE, state)
                .apply();
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            Bundle customTabsExtras = new Bundle();
            customTabsExtras.putBinder("android.support.customtabs.extra.SESSION", (IBinder) null);
            intent.putExtras(customTabsExtras);
            intent.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", 0xFF1D4ED8);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            getActivity().runOnUiThread(() -> getActivity().startActivity(intent));
        } catch (Exception e) {
            synchronized (LOCK) {
                pendingCall = null;
                pendingStateStatic = "";
            }
            call.reject("Could not open browser for Google Sign-In.", e);
        }
    }

    @PluginMethod
    public void consumePendingResult(PluginCall call) {
        synchronized (LOCK) {
            if (bufferedError != null) {
                String err = bufferedError;
                bufferedError = null;
                bufferedResult = null;
                call.reject(err);
                return;
            }
            if (bufferedResult != null) {
                JSObject res = bufferedResult;
                bufferedResult = null;
                call.resolve(res);
                return;
            }
            JSObject empty = new JSObject();
            empty.put("pending", false);
            call.resolve(empty);
        }
    }

    @PluginMethod
    public void cancelGoogleAuth(PluginCall call) {
        synchronized (LOCK) {
            if (pendingCall != null) {
                pendingCall.reject("Sign-in cancelled.");
                pendingCall = null;
            }
            pendingStateStatic = "";
            bufferedResult = null;
            bufferedError = null;
            getContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_PENDING_STATE)
                .apply();
        }
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    public static void handleCallbackIntent(Intent intent, Context context) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"handsmobile".equalsIgnoreCase(data.getScheme())
            || !"auth-callback".equalsIgnoreCase(data.getHost())) {
            return;
        }

        Map<String, String> params = new HashMap<>();
        for (String key : data.getQueryParameterNames()) {
            String val = data.getQueryParameter(key);
            if (val != null) params.put(key, val);
        }
        String rawFragment = data.getEncodedFragment();
        if (rawFragment != null && !rawFragment.isEmpty()) {
            for (String pair : rawFragment.split("&")) {
                int eq = pair.indexOf('=');
                if (eq > 0) {
                    String k = urlDecode(pair.substring(0, eq));
                    String v = urlDecode(pair.substring(eq + 1));
                    params.put(k, v);
                }
            }
        }

        synchronized (LOCK) {
            String expectedState = pendingStateStatic;
            if ((expectedState == null || expectedState.isEmpty()) && context != null) {
                expectedState = context
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .getString(KEY_PENDING_STATE, "");
            }

            String gotState = params.get("state");
            if (expectedState == null || expectedState.isEmpty() || !expectedState.equals(gotState)) {
                deliverOrBufferError("Auth state mismatch. Please retry sign-in.", context);
                return;
            }

            String err = params.get("error");
            if (err != null && !err.trim().isEmpty()) {
                deliverOrBufferError(err.trim(), context);
                return;
            }

            String idToken = params.get("id_token");
            String accessToken = params.get("access_token");
            if ((idToken == null || idToken.isEmpty()) && (accessToken == null || accessToken.isEmpty())) {
                deliverOrBufferError("Google Sign-In did not return a credential.", context);
                return;
            }

            JSObject res = new JSObject();
            res.put("pending", true);
            res.put("idToken", idToken != null ? idToken : "");
            res.put("accessToken", accessToken != null ? accessToken : "");
            deliverOrBufferResult(res, context);
        }
    }

    private static void deliverOrBufferResult(JSObject res, Context context) {
        clearPersistedState(context);
        NativeAuthPlugin inst = activeInstance.get();
        if (inst != null && inst.pendingCall != null) {
            PluginCall call = inst.pendingCall;
            inst.pendingCall = null;
            call.resolve(res);
            return;
        }
        bufferedResult = res;
        bufferedError = null;
    }

    private static void deliverOrBufferError(String message, Context context) {
        clearPersistedState(context);
        NativeAuthPlugin inst = activeInstance.get();
        if (inst != null && inst.pendingCall != null) {
            PluginCall call = inst.pendingCall;
            inst.pendingCall = null;
            call.reject(message);
            return;
        }
        bufferedError = message;
        bufferedResult = null;
    }

    private static void clearPersistedState(Context context) {
        pendingStateStatic = "";
        if (context != null) {
            context
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_PENDING_STATE)
                .apply();
        }
    }

    private static String urlDecode(String s) {
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return s;
        }
    }
}
