// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.Manifest;
import android.os.Build;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "ScxNotices", permissions = @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = NoticesPlugin.NOTICES))
public class NoticesPlugin extends Plugin {

    static final String NOTICES = "notices";

    private NoticeStore store;
    private NoticeBoard board;

    @Override
    public void load() {
        store = new NoticeStore(getContext());
        board = new NoticeBoard(getContext());
    }

    @PluginMethod
    public void info(PluginCall call) {
        OwnPage.only(this, call, () -> call.resolve(new JSObject().put("on", !store.key().isEmpty()).put("allowed", board.allowed())));
    }

    @PluginMethod
    public void allow(PluginCall call) {
        OwnPage.only(this, call, () -> ask(call));
    }

    private void ask(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !board.allowed()) {
            requestPermissionForAlias(NOTICES, call, "answered");
            return;
        }
        answered(call);
    }

    @PermissionCallback
    private void answered(PluginCall call) {
        call.resolve(new JSObject().put("allowed", board.allowed()));
    }

    @PluginMethod
    public void start(PluginCall call) {
        OwnPage.only(this, call, () -> begin(call));
    }

    private void begin(PluginCall call) {
        String key = call.getString("key");
        String address = ServerChoice.originOf(getBridge().getServerUrl(), new ServerChoice(getContext()).plainAllowed());
        if (!NoticeStore.isKey(key) || address == null) {
            call.reject("A key and a server are needed", "not_allowed");
            return;
        }
        List<String> known = new ArrayList<>();
        JSArray given = call.getArray("known", new JSArray());
        for (int i = 0; i < given.length(); i++) {
            String id = given.optString(i);
            if (id.matches("[A-Za-z0-9_-]{1,64}")) {
                known.add(id);
            }
        }
        getActivity().runOnUiThread(() -> {
            CookieManager.getInstance().flush();
            store.start(key, address, WebSettings.getDefaultUserAgent(getContext()) + " ScholaryxApp/1", known);
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        OwnPage.only(this, call, () -> {
            store.stop();
            call.resolve();
        });
    }
}
