// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class ServerPluginTest {

    @Test
    public void thePickedLanguageGoesToTheServerAndComesBack() {
        assertEquals("scx_lang=en; Path=/; Max-Age=31536000; SameSite=Lax; Secure", ServerPlugin.languageCookie("en", true));
        assertEquals("scx_lang=th; Path=/; Max-Age=31536000; SameSite=Lax", ServerPlugin.languageCookie("th", false));
        for (String bad : new String[] { null, "", "EN", "en; Domain=x", "english" }) {
            assertNull(ServerPlugin.languageCookie(bad, true));
        }
        assertEquals("th", ServerPlugin.languageIn("a=1; scx_lang=th; b=2"));
        assertEquals("en", ServerPlugin.languageIn("scx_lang=en"));
        assertEquals("", ServerPlugin.languageIn("xscx_lang=th"));
        assertEquals("", ServerPlugin.languageIn(null));
    }
}
