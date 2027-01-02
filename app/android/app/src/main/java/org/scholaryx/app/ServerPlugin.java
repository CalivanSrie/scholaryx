// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "ScxServer")
public class ServerPlugin extends Plugin {

    private static final String SIGN = "/.well-known/scholaryx.json";
    private static final int WAIT_MS = 10000;
    private static final int MOST = 8192;
    private static final Pattern LANGUAGE = Pattern.compile("(?:^|;\\s*)scx_lang=([a-z]{2,3})(?:;|$)");

    private ServerChoice choice;

    @Override
    public void load() {
        choice = new ServerChoice(getContext());
    }

    static String languageIn(String cookies) {
        Matcher found = LANGUAGE.matcher(cookies == null ? "" : cookies);
        return found.find() ? found.group(1) : "";
    }

    static String languageCookie(String lang, boolean https) {
        if (lang == null || !lang.matches("[a-z]{2,3}")) {
            return null;
        }
        return "scx_lang=" + lang + "; Path=/; Max-Age=31536000; SameSite=Lax" + (https ? "; Secure" : "");
    }

    @PluginMethod
    public void info(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String page = getBridge().getWebView().getUrl();
            if (OwnPage.isAt(page, getBridge().getLocalUrl())) {
                tell(call);
            } else if (OwnPage.isAt(page, getBridge().getServerUrl())) {
                call.resolve(new JSObject().put("choose", choice.isOpen()));
            } else {
                call.reject("Only a page of the chosen server may ask for this", "not_allowed");
            }
        });
    }

    private void tell(PluginCall call) {
        String last = choice.last();
        String lang = last.isEmpty() ? "" : languageIn(CookieManager.getInstance().getCookie(last));
        call.resolve(new JSObject().put("choose", choice.isOpen()).put("demo", choice.demo()).put("last", last).put("lang", lang));
    }

    @PluginMethod
    public void use(PluginCall call) {
        String address = ServerChoice.originOf(call.getString("address"), choice.plainAllowed());
        getActivity().runOnUiThread(() -> {
            Uri page = Uri.parse(String.valueOf(getBridge().getWebView().getUrl()));
            if (!choice.isOpen() || !getBridge().getHost().equals(page.getHost()) || page.getPort() != -1) {
                call.reject("Only the first page of the app may choose a server", "not_allowed");
                return;
            }
            if (address == null) {
                call.reject("Not an https address", "bad_address");
                return;
            }
            String agent = WebSettings.getDefaultUserAgent(getContext()) + " ScholaryxApp/1";
            getBridge().execute(() -> check(call, address, agent));
        });
    }

    private void check(PluginCall call, String address, String agent) {
        String answer;
        HttpURLConnection line = null;
        try {
            line = (HttpURLConnection) new URL(address + SIGN).openConnection();
            line.setConnectTimeout(WAIT_MS);
            line.setReadTimeout(WAIT_MS);
            line.setInstanceFollowRedirects(false);
            line.setRequestProperty("User-Agent", agent);
            line.setRequestProperty("Accept", "application/json");
            int status = line.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                call.reject("HTTP " + status, status >= 500 ? "unreachable" : "not_scholaryx");
                return;
            }
            try (InputStream in = line.getInputStream()) {
                answer = ServerChoice.textOf(in, MOST);
            }
        } catch (IOException e) {
            call.reject(String.valueOf(e.getMessage()), "unreachable");
            return;
        } finally {
            if (line != null) {
                line.disconnect();
            }
        }
        try {
            if (!"Scholaryx".equals(new JSONObject(answer).optString("product"))) {
                throw new JSONException("Another product");
            }
        } catch (JSONException e) {
            call.reject("Not a Scholaryx server", "not_scholaryx");
            return;
        }
        String cookie = languageCookie(call.getString("lang"), address.startsWith("https:"));
        if (cookie != null) {
            CookieManager.getInstance().setCookie(address, cookie);
            CookieManager.getInstance().flush();
        }
        choice.keep(address);
        call.resolve();
        startAgain();
    }

    @PluginMethod
    public void change(PluginCall call) {
        OwnPage.only(this, call, () -> leave(call));
    }

    private void leave(PluginCall call) {
        if (!choice.isOpen()) {
            call.reject("This app opens one server only", "not_allowed");
            return;
        }
        new NoticeStore(getContext()).stop();
        AppCache.dropFiles(getContext());
        choice.forget();
        call.resolve();
        startAgain();
    }

    private void startAgain() {
        getActivity().runOnUiThread(() -> getActivity().recreate());
    }
}
