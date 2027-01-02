// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "ScxSignIn")
public class SignInPlugin extends Plugin {

    private static final String PROOF = "scx-sign-in-proof";
    private static final String NEXT = "scx-sign-in-next";
    private static final String TAB_OF_THE_BROWSER = "android.support.customtabs.extra.SESSION";
    private static final Pattern LINK = Pattern.compile("scholaryx://signed-in\\?code=([A-Za-z0-9_-]{43})");

    private static String proof = "";
    private static String next = "";

    private static String textOf(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String challengeOf(String proof) {
        try {
            return textOf(MessageDigest.getInstance("SHA-256").digest(proof.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static String startOf(String server, String proof) {
        String origin = server == null ? null : ServerChoice.originOf(server, true);
        return origin == null ? null : origin + "/api/auth/sso?app=" + challengeOf(proof);
    }

    static String pageFor(String link, String server) {
        String origin = server == null ? null : ServerChoice.originOf(server, true);
        Matcher found = LINK.matcher(link == null ? "" : link);
        return origin != null && found.matches() ? origin + "/login?signed-in=" + found.group(1) : null;
    }

    static boolean isWaiting() {
        return !proof.isEmpty();
    }

    static void keep(Bundle state) {
        if (isWaiting()) {
            state.putString(PROOF, proof);
            state.putString(NEXT, next);
        }
    }

    static void restore(Bundle state) {
        if (state != null && !isWaiting()) {
            proof = state.getString(PROOF, "");
            next = state.getString(NEXT, "");
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        OwnPage.only(this, call, () -> begin(call));
    }

    private void begin(PluginCall call) {
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        String made = textOf(random);
        String page = startOf(getBridge().getServerUrl(), made);
        if (page == null) {
            call.reject("No server is chosen", "no_server");
            return;
        }
        Bundle tab = new Bundle();
        tab.putBinder(TAB_OF_THE_BROWSER, null);
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(page)).addCategory(Intent.CATEGORY_BROWSABLE).putExtras(tab));
        } catch (ActivityNotFoundException e) {
            call.reject("No browser on this phone", "no_browser");
            return;
        }
        proof = made;
        next = call.getString("next", "");
        call.resolve();
    }

    @PluginMethod
    public void finish(PluginCall call) {
        OwnPage.only(this, call, () -> {
            call.resolve(new JSObject().put("proof", proof).put("next", next));
            proof = "";
            next = "";
        });
    }
}
