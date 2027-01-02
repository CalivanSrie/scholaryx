// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

final class NoticeStore {

    static final int MOST_KNOWN = 200;
    private static final String STORE = "scx-notices";
    private static final String WORK = "scx-notices";
    private static final String KEY = "key";
    private static final String ADDRESS = "address";
    private static final String AGENT = "agent";
    private static final String KNOWN = "known";
    private static final String PAGE = "page:";
    private static final Object LOCK = new Object();

    private final Context context;

    NoticeStore(Context context) {
        this.context = context.getApplicationContext();
    }

    static boolean isKey(String key) {
        return key != null && key.matches("[A-Za-z0-9_-]{43}");
    }

    static String pageOf(String href) {
        return href != null && href.matches("/(?![/\\\\])[^\\\\\\s]*") ? href : "/hub";
    }

    static List<String> remember(Collection<String> known, Collection<String> now) {
        LinkedHashSet<String> all = new LinkedHashSet<>(known);
        all.removeAll(now);
        all.addAll(now);
        List<String> out = new ArrayList<>(all);
        return new ArrayList<>(out.subList(Math.max(0, out.size() - MOST_KNOWN), out.size()));
    }

    private SharedPreferences store() {
        return context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    String key() {
        return store().getString(KEY, "");
    }

    String address() {
        return store().getString(ADDRESS, "");
    }

    String agent() {
        return store().getString(AGENT, "");
    }

    List<String> known() {
        String saved = store().getString(KNOWN, "");
        return saved.isEmpty() ? new ArrayList<>() : new ArrayList<>(Arrays.asList(saved.split(" ")));
    }

    String page(String id) {
        String page = store().getString(PAGE + id, null);
        return page == null ? null : address() + pageOf(page);
    }

    boolean keepFor(String key, List<String> known, Map<String, String> pages) {
        synchronized (LOCK) {
            if (key.isEmpty() || !key.equals(key())) {
                return false;
            }
            SharedPreferences.Editor edit = store().edit().putString(KNOWN, String.join(" ", known));
            for (String name : store().getAll().keySet()) {
                if (name.startsWith(PAGE) && !known.contains(name.substring(PAGE.length()))) {
                    edit.remove(name);
                }
            }
            for (Map.Entry<String, String> page : pages.entrySet()) {
                edit.putString(PAGE + page.getKey(), pageOf(page.getValue()));
            }
            edit.commit();
            return true;
        }
    }

    void start(String key, String address, String agent, List<String> known) {
        synchronized (LOCK) {
            store().edit().clear().putString(KEY, key).putString(ADDRESS, address).putString(AGENT, agent)
                .putString(KNOWN, String.join(" ", remember(new ArrayList<>(), known))).commit();
        }
        PeriodicWorkRequest work = new PeriodicWorkRequest.Builder(NoticeWorker.class, PeriodicWorkRequest.MIN_PERIODIC_INTERVAL_MILLIS, TimeUnit.MILLISECONDS)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build();
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE, work);
    }

    void stop() {
        synchronized (LOCK) {
            store().edit().clear().commit();
        }
        WorkManager.getInstance(context).cancelUniqueWork(WORK);
        NotificationManagerCompat.from(context).cancelAll();
    }
}
