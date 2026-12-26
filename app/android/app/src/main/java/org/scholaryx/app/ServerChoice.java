// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.CapConfig;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.IDN;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

final class ServerChoice {

    private static final String FILE = "capacitor.config.json";
    private static final String STORE = "scx-server";
    private static final String ADDRESS = "address";
    private static final String LAST = "last";
    private static final String HOST = "[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*";

    private final Context context;
    private JSONObject config;

    ServerChoice(Context context) {
        this.context = context.getApplicationContext();
        try (InputStream in = context.getAssets().open(FILE)) {
            config = new JSONObject(textOf(in, 1 << 20));
        } catch (IOException | JSONException e) {
            config = new JSONObject();
        }
    }

    static String textOf(InputStream in, int most) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[4096];
        for (int n = in.read(part); n >= 0; n = in.read(part)) {
            out.write(part, 0, n);
            if (out.size() > most) {
                throw new IOException("Too long");
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    static String originOf(String typed, boolean plainAllowed) {
        String text = typed == null ? "" : typed.trim();
        if (!text.contains("://")) {
            text = "https://" + text;
        }
        int start = text.indexOf("://") + 3;
        int end = start;
        while (end < text.length() && "/?#".indexOf(text.charAt(end)) < 0) {
            end++;
        }
        String scheme = text.substring(0, start - 3).toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !(plainAllowed && scheme.equals("http"))) {
            return null;
        }
        String place = text.substring(start, end);
        int colon = place.lastIndexOf(':');
        String port = colon < 0 ? "" : place.substring(colon);
        try {
            String host = IDN.toASCII(colon < 0 ? place : place.substring(0, colon)).toLowerCase(Locale.ROOT);
            if (!host.matches(HOST) || !port.matches("(:[0-9]{1,5})?") || (!plainAllowed && !host.contains("."))) {
                return null;
            }
            return new URI(scheme + "://" + host + port).toString();
        } catch (IllegalArgumentException | URISyntaxException e) {
            return null;
        }
    }

    boolean isOpen() {
        JSONObject plugins = config.optJSONObject("plugins");
        JSONObject own = plugins == null ? null : plugins.optJSONObject("ScxServer");
        return own != null && own.optBoolean("choose");
    }

    private JSONObject server() {
        JSONObject server = config.optJSONObject("server");
        return server == null ? new JSONObject() : server;
    }

    String demo() {
        return server().optString("url");
    }

    boolean plainAllowed() {
        return server().optBoolean("cleartext");
    }

    private SharedPreferences store() {
        return context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    String last() {
        return store().getString(LAST, "");
    }

    void keep(String address) {
        store().edit().putString(ADDRESS, address).putString(LAST, address).commit();
    }

    void forget() {
        store().edit().remove(ADDRESS).commit();
    }

    CapConfig load() {
        if (!isOpen()) {
            return null;
        }
        String address = store().getString(ADDRESS, "");
        File folder = new File(context.getFilesDir(), STORE);
        try {
            JSONObject own = new JSONObject(config.toString());
            JSONObject server = own.getJSONObject("server");
            if (address.isEmpty()) {
                server.remove("url");
                server.remove("appStartPath");
            } else {
                server.put("url", address);
            }
            if (!folder.isDirectory() && !folder.mkdirs()) {
                return null;
            }
            try (FileOutputStream out = new FileOutputStream(new File(folder, FILE))) {
                out.write(own.toString().getBytes(StandardCharsets.UTF_8));
            }
            return CapConfig.loadFromFile(context, folder.getPath());
        } catch (IOException | JSONException e) {
            return null;
        }
    }
}
