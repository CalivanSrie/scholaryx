// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import com.getcapacitor.Bridge;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;

final class OwnPage {

    private OwnPage() {}

    private static String originOf(String address) {
        String origin = address == null || !address.contains("://") ? null : ServerChoice.originOf(address, true);
        return origin == null ? null : origin.replaceFirst("^(https://[^:]+):443$", "$1").replaceFirst("^(http://[^:]+):80$", "$1");
    }

    static boolean isAt(String page, String place) {
        String origin = originOf(page);
        return origin != null && origin.equals(originOf(place));
    }

    static boolean isOwn(String page, String server, String local) {
        return isAt(page, server) || isAt(page, local);
    }

    static void only(Plugin plugin, PluginCall call, Runnable work) {
        Bridge bridge = plugin.getBridge();
        plugin.getActivity().runOnUiThread(() -> {
            if (isOwn(bridge.getWebView().getUrl(), bridge.getServerUrl(), bridge.getLocalUrl())) {
                bridge.execute(work);
            } else {
                call.reject("Only a page of the chosen server may ask for this", "not_allowed");
            }
        });
    }
}
