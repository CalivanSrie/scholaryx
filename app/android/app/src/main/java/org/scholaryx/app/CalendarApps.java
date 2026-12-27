// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Parcelable;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

final class CalendarApps {

    private CalendarApps() {}

    static Set<String> thatOpen(Collection<String> calendars, Collection<String> viewers) {
        Set<String> both = new LinkedHashSet<>(viewers);
        both.retainAll(calendars);
        return both;
    }

    static Intent intentFor(PackageManager packages, Uri file) {
        Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(file, "text/calendar").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        List<ResolveInfo> viewers = packages.queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY);
        List<ResolveInfo> calendars = packages.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_CALENDAR), 0);
        Set<String> able = thatOpen(namesOf(calendars), namesOf(viewers));
        if (able.isEmpty()) {
            return null;
        }
        if (able.size() == 1) {
            return view.setPackage(able.iterator().next());
        }
        List<ComponentName> others = new ArrayList<>();
        for (ResolveInfo viewer : viewers) {
            if (!able.contains(viewer.activityInfo.packageName)) {
                others.add(new ComponentName(viewer.activityInfo.packageName, viewer.activityInfo.name));
            }
        }
        return Intent.createChooser(view, null).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, others.toArray(new Parcelable[0]));
    }

    private static List<String> namesOf(List<ResolveInfo> apps) {
        List<String> names = new ArrayList<>();
        for (ResolveInfo app : apps) {
            names.add(app.activityInfo.packageName);
        }
        return names;
    }
}
