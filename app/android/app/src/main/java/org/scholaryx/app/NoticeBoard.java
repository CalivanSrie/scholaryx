// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.List;

final class NoticeBoard {

    static final String OPEN = "org.scholaryx.app.NOTICE";
    private static final String CHANNEL = "notices";
    private static final String GROUP = "notices";
    private static final int ONE = 1;
    private static final int ALL = 2;
    private static final int MOST = 5;

    static final class Notice {

        final String id;
        final String text;
        final String at;

        Notice(String id, String text, String at) {
            this.id = id;
            this.text = text;
            this.at = at;
        }
    }

    private final Context context;
    private final NotificationManagerCompat manager;

    NoticeBoard(Context context) {
        this.context = context.getApplicationContext();
        manager = NotificationManagerCompat.from(this.context);
    }

    static long timeOf(String at, long now) {
        try {
            return Math.min(Instant.parse(at).toEpochMilli(), now);
        } catch (DateTimeParseException | ArithmeticException | NullPointerException e) {
            return now;
        }
    }

    boolean allowed() {
        if (!manager.areNotificationsEnabled()) {
            return false;
        }
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private void makeChannel() {
        NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.notices_channel), NotificationManager.IMPORTANCE_DEFAULT);
        channel.enableVibration(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    private NotificationCompat.Builder blank() {
        return new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notice)
            .setColor(context.getColor(R.color.brand_dark))
            .setAutoCancel(true);
    }

    private PendingIntent opens(String id) {
        Intent intent = new Intent(context, MainActivity.class).setAction(OPEN + "." + id).putExtra(OPEN, id).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    void takeBack(List<Notice> notices) {
        for (Notice notice : notices) {
            manager.cancel(notice.id, ONE);
        }
        manager.cancel(ALL);
    }

    void show(List<Notice> notices) {
        if (notices.isEmpty()) {
            return;
        }
        makeChannel();
        String count = context.getResources().getQuantityString(R.plurals.notices_new, notices.size(), notices.size());
        Notification hidden = blank().setContentText(count).build();
        boolean many = notices.size() > 1;
        long now = System.currentTimeMillis();
        try {
            for (Notice notice : notices.subList(Math.max(0, notices.size() - MOST), notices.size())) {
                NotificationCompat.Builder one = blank()
                    .setContentText(notice.text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(notice.text))
                    .setWhen(timeOf(notice.at, now))
                    .setShowWhen(true)
                    .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                    .setPublicVersion(hidden)
                    .setContentIntent(opens(notice.id));
                if (many) {
                    one.setGroup(GROUP).setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY);
                }
                manager.notify(notice.id, ONE, one.build());
            }
            if (many) {
                manager.notify(
                    ALL,
                    blank()
                        .setContentText(count)
                        .setGroup(GROUP)
                        .setGroupSummary(true)
                        .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
                        .setContentIntent(opens(""))
                        .build()
                );
            }
        } catch (SecurityException e) {
            manager.cancelAll();
        }
    }
}
