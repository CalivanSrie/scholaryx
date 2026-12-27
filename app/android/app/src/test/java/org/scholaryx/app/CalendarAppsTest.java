// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

public class CalendarAppsTest {

    private static final List<String> VIEWERS = Arrays.asList("com.termux", "com.google.android.calendar", "com.openai.chatgpt", "org.example.calendar", "com.google.android.calendar");

    @Test
    public void onlyCalendarAppsThatOpenTheFileAreOffered() {
        assertEquals(Collections.singletonList("com.google.android.calendar"), new ArrayList<>(CalendarApps.thatOpen(Arrays.asList("com.google.android.calendar", "org.example.reader"), VIEWERS)));
        assertEquals(
            Arrays.asList("com.google.android.calendar", "org.example.calendar"),
            new ArrayList<>(CalendarApps.thatOpen(Arrays.asList("org.example.calendar", "com.google.android.calendar"), VIEWERS))
        );
    }

    @Test
    public void otherAppsThatReadTheFileAreNoCalendar() {
        assertTrue(CalendarApps.thatOpen(Collections.emptyList(), VIEWERS).isEmpty());
        assertTrue(CalendarApps.thatOpen(Collections.singletonList("org.example.old"), VIEWERS).isEmpty());
    }
}
