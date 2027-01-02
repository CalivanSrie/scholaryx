// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class OwnPageTest {

    private static final String SERVER = "https://docs.example.edu";
    private static final String LOCAL = "https://localhost";

    @Test
    public void pagesOfTheServerAndOfTheAppAreOwn() {
        assertTrue(OwnPage.isOwn("https://docs.example.edu/login?x=1#y", SERVER, LOCAL));
        assertTrue(OwnPage.isOwn("https://DOCS.example.edu:443/", SERVER, LOCAL));
        assertTrue(OwnPage.isOwn("https://localhost/offline-page.html", SERVER, LOCAL));
        assertTrue(OwnPage.isOwn("http://10.0.2.2:3000/home", "http://10.0.2.2:3000", LOCAL));
    }

    @Test
    public void everyOtherPageIsNot() {
        for (String page : new String[] {
            "https://login.microsoftonline.com/common/oauth2", "https://docs.example.edu.evil.example/", "https://docs.example.edu@evil.example/", "http://docs.example.edu/",
            "https://docs.example.edu:8443/", "about:blank", "data:text/html,x", "", null
        }) {
            assertFalse(page, OwnPage.isOwn(page, SERVER, LOCAL));
        }
        assertFalse(OwnPage.isOwn("https://docs.example.edu/", null, LOCAL));
    }
}
