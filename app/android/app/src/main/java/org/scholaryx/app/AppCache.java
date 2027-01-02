// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Environment;
import android.webkit.WebView;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import java.io.File;

final class AppCache {

    static final long MOST = 100L * 1024 * 1024;
    private static final long PHOTO_KEPT = 60L * 60 * 1000;
    private static final String STORE = "scx-cache";
    private static final String VERSION = "version";
    private static final String CLEARED = "cleared";

    private AppCache() {}

    static boolean isDue(long before, long now, long bytes) {
        return (before != 0 && before != now) || bytes > MOST;
    }

    static long sizeOf(File place) {
        File[] inside = place == null ? null : place.listFiles();
        if (inside == null) {
            return place == null ? 0 : place.length();
        }
        long total = 0;
        for (File one : inside) {
            total += sizeOf(one);
        }
        return total;
    }

    static void dropPhotos(File place, long olderThan) {
        File[] photos = place == null ? null : place.listFiles((dir, name) -> name.startsWith("JPEG_"));
        if (photos == null) {
            return;
        }
        for (File photo : photos) {
            if (photo.lastModified() < olderThan) {
                photo.delete();
            }
        }
    }

    static File calendarFolder(Context context) {
        return new File(context.getCacheDir(), "calendar");
    }

    static void dropInside(File place) {
        File[] inside = place == null ? null : place.listFiles(File::isFile);
        if (inside == null) {
            return;
        }
        for (File one : inside) {
            one.delete();
        }
    }

    static void dropFiles(Context context) {
        dropInside(calendarFolder(context));
        dropPhotos(context.getExternalFilesDir(Environment.DIRECTORY_PICTURES), Long.MAX_VALUE);
    }

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    private static long versionOf(Context context) {
        try {
            PackageInfo me = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return PackageInfoCompat.getLongVersionCode(me);
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    static JSObject info(Context context) {
        return answer(context, sizeOf(context.getCacheDir()));
    }

    private static JSObject answer(Context context, long bytes) {
        return new JSObject().put("bytes", bytes).put("cleared", String.valueOf(store(context).getLong(CLEARED, 0)));
    }

    static JSObject clear(WebView view) {
        view.clearCache(true);
        Context context = view.getContext().getApplicationContext();
        store(context).edit().putLong(CLEARED, System.currentTimeMillis()).apply();
        return answer(context, 0);
    }

    static void tidy(WebView view) {
        Context context = view.getContext().getApplicationContext();
        new Thread(() -> {
            dropPhotos(context.getExternalFilesDir(Environment.DIRECTORY_PICTURES), System.currentTimeMillis() - PHOTO_KEPT);
            long now = versionOf(context);
            long before = store(context).getLong(VERSION, 0);
            boolean due = isDue(before, now, sizeOf(context.getCacheDir()));
            store(context).edit().putLong(VERSION, now).apply();
            if (due) {
                view.post(() -> clear(view));
            }
        }).start();
    }
}
