// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public class NoticeStoreTest {

    @Test
    public void aNoticeOpensOnlyAPageOfTheSameServer() {
        assertEquals("/status?open=r1", NoticeStore.pageOf("/status?open=r1"));
        for (String bad : new String[] { null, "", "status", "//evil.example", "/\\evil.example", "https://evil.example/", "javascript:alert(1)", "/a b" }) {
            assertEquals(String.valueOf(bad), "/hub", NoticeStore.pageOf(bad));
        }
    }

    @Test
    public void onlyARealKeyIsKept() {
        assertTrue(NoticeStore.isKey("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO-_"));
        for (String bad : new String[] { null, "", "short", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO-\n" }) {
            assertFalse(String.valueOf(bad), NoticeStore.isKey(bad));
        }
    }

    @Test
    public void whatWasToldIsRememberedAndTheOldestIsForgottenFirst() {
        assertEquals(Arrays.asList("a", "c", "b", "d"), NoticeStore.remember(Arrays.asList("a", "b", "c"), Arrays.asList("b", "d")));
        List<String> many = new ArrayList<>();
        for (int i = 0; i < NoticeStore.MOST_KNOWN; i++) {
            many.add("n" + i);
        }
        List<String> kept = NoticeStore.remember(many, Arrays.asList("new", "n0"));
        assertEquals(NoticeStore.MOST_KNOWN, kept.size());
        assertFalse(kept.contains("n1"));
        assertTrue(kept.contains("n0") && kept.contains("new") && kept.contains("n2"));
    }

    @Test
    public void aBadOrFutureTimeIsNow() {
        assertEquals(1000L, NoticeBoard.timeOf("1970-01-01T00:00:01.000Z", 5000L));
        assertEquals(5000L, NoticeBoard.timeOf("2999-01-01T00:00:00.000Z", 5000L));
        assertEquals(5000L, NoticeBoard.timeOf("", 5000L));
        assertEquals(5000L, NoticeBoard.timeOf(null, 5000L));
    }
}
