// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.webkit.WebView;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ScxPasskey")
public class PasskeyPlugin extends Plugin {

    static boolean isPossible() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION);
    }

    static void turnOn(WebView view) {
        WebSettingsCompat.setWebAuthenticationSupport(view.getSettings(), WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
    }
}
