// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.Map;
import org.junit.Test;

public class ShellWebViewClientTest {

    @Test
    public void onlyAServerErrorHidesThePageOfTheServer() {
        for (int status : new int[] { 400, 401, 403, 404, 405, 429 }) {
            assertFalse(String.valueOf(status), ShellWebViewClient.isServerDown(status));
        }
        for (int status : new int[] { 500, 502, 503, 504, 522, 530 }) {
            assertTrue(String.valueOf(status), ShellWebViewClient.isServerDown(status));
        }
    }

    @Test
    public void aPageFetchedAheadOfTimeIsNotAFailure() {
        Map<String, String> none = Collections.emptyMap();
        assertTrue(ShellWebViewClient.isAheadOfTime(Collections.singletonMap("sec-purpose", "prefetch;prerender"), none));
        assertTrue(ShellWebViewClient.isAheadOfTime(Collections.singletonMap("Purpose", "prefetch"), null));
        assertTrue(ShellWebViewClient.isAheadOfTime(none, Collections.singletonMap("cf-speculation-refused", "prefetch refused: not eligible")));
        assertFalse(ShellWebViewClient.isAheadOfTime(Collections.singletonMap("Accept", "text/html"), Collections.singletonMap("Server", "cloudflare")));
        assertFalse(ShellWebViewClient.isAheadOfTime(null, null));
    }

    @Test
    public void theReasonIsAPlainCode() {
        assertEquals("ERR_NAME_NOT_RESOLVED", ShellWebViewClient.networkReason(-2, "net::ERR_NAME_NOT_RESOLVED"));
        assertEquals("ERROR -1", ShellWebViewClient.networkReason(-1, null));
        assertEquals("ERROR -1", ShellWebViewClient.networkReason(-1, "');alert(1)//"));
    }
}
