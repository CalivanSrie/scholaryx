// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class NoticeWorker extends Worker {

    private static final String PATH = "/api/device-notices";
    private static final int WAIT_MS = 20000;
    private static final int MOST = 1 << 18;

    public NoticeWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        NoticeStore store = new NoticeStore(getApplicationContext());
        NoticeBoard board = new NoticeBoard(getApplicationContext());
        String key = store.key();
        if (key.isEmpty() || !board.allowed()) {
            return Result.success();
        }
        HttpURLConnection line = null;
        try {
            line = (HttpURLConnection) new URL(store.address() + PATH).openConnection();
            line.setConnectTimeout(WAIT_MS);
            line.setReadTimeout(WAIT_MS);
            line.setInstanceFollowRedirects(false);
            line.setUseCaches(false);
            line.setRequestProperty("User-Agent", store.agent());
            line.setRequestProperty("Accept", "application/json");
            line.setRequestProperty("Authorization", "Bearer " + key);
            int status = line.getResponseCode();
            if (status == HttpURLConnection.HTTP_UNAUTHORIZED && key.equals(store.key())) {
                store.stop();
            }
            if (status != HttpURLConnection.HTTP_OK) {
                return Result.success();
            }
            try (InputStream in = line.getInputStream()) {
                tell(store, board, key, new JSONObject(ServerChoice.textOf(in, MOST)).getJSONArray("items"));
            }
        } catch (IOException | JSONException e) {
            return Result.success();
        } finally {
            if (line != null) {
                line.disconnect();
            }
        }
        return Result.success();
    }

    private static void tell(NoticeStore store, NoticeBoard board, String key, JSONArray items) throws JSONException {
        List<String> known = store.known();
        List<String> now = new ArrayList<>();
        List<NoticeBoard.Notice> fresh = new ArrayList<>();
        Map<String, String> pages = new LinkedHashMap<>();
        for (int i = items.length() - 1; i >= 0; i--) {
            JSONObject item = items.getJSONObject(i);
            String id = item.getString("id");
            if (!id.matches("[A-Za-z0-9_-]{1,64}")) {
                continue;
            }
            now.add(id);
            if (!known.contains(id)) {
                fresh.add(new NoticeBoard.Notice(id, item.getString("text"), item.optString("at")));
                pages.put(id, item.optString("href"));
            }
        }
        if (!store.keepFor(key, NoticeStore.remember(known, now), pages)) {
            return;
        }
        board.show(fresh);
        if (!key.equals(store.key())) {
            board.takeBack(fresh);
        }
    }
}
