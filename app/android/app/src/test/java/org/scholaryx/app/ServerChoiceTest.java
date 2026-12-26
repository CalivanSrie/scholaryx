// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class ServerChoiceTest {

    @Test
    public void aTypedAddressBecomesTheAddressOfTheSite() {
        assertEquals("https://docs.uni.example", ServerChoice.originOf(" Docs.Uni.example ", false));
        assertEquals("https://docs.uni.example", ServerChoice.originOf("https://docs.uni.example/login?x=1#a", false));
        assertEquals("https://docs.uni.example:8443", ServerChoice.originOf("docs.uni.example:8443/", false));
        assertEquals("https://xn--o3cw4h.example", ServerChoice.originOf("ไทย.example", false));
        assertEquals("http://localhost:3900", ServerChoice.originOf("http://localhost:3900", true));
    }

    @Test
    public void anythingElseIsRefused() {
        for (String typed : new String[] { null, "", "http://docs.uni.example", "javascript:alert(1)", "file:///etc/hosts", "https://user@docs.uni.example", "https://docs.uni.example\\@evil.example", "docs uni.example", "localhost", "https://", "docs.uni.example:99999999" }) {
            assertNull(String.valueOf(typed), ServerChoice.originOf(typed, false));
        }
    }
}
