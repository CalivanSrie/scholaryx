// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class SignInPluginTest {

    private static final String CODE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    private static final String SERVER = "https://docs.uni.example";

    @Test
    public void theBrowserGetsOnlyTheHashOfTheProof() {
        assertEquals(CODE, SignInPlugin.challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
        assertEquals(SERVER + "/api/auth/sso?app=" + CODE, SignInPlugin.startOf(SERVER, "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
        assertNull(SignInPlugin.startOf(null, "x"));
        assertNull(SignInPlugin.startOf("", "x"));
    }

    @Test
    public void theWayBackOpensTheSignInPageOfTheChosenServerOnly() {
        assertEquals(SERVER + "/login?signed-in=" + CODE, SignInPlugin.pageFor("scholaryx://signed-in?code=" + CODE, SERVER));
        assertEquals(SERVER + "/login?signed-in=" + CODE, SignInPlugin.pageFor("scholaryx://signed-in?code=" + CODE, SERVER + "/login"));
        for (String bad : new String[] {
            null, "", "scholaryx://signed-in", "scholaryx://signed-in?code=short", "scholaryx://signed-in?code=" + CODE + "&to=https://other.example",
            "scholaryx://signed-in?code=" + CODE.replace('E', '/'), "scholaryx://other?code=" + CODE, "https://signed-in?code=" + CODE,
        }) {
            assertNull(bad, SignInPlugin.pageFor(bad, SERVER));
        }
        assertNull(SignInPlugin.pageFor("scholaryx://signed-in?code=" + CODE, null));
        assertNull(SignInPlugin.pageFor("scholaryx://signed-in?code=" + CODE, ""));
    }
}
