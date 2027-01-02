// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class AppCacheTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void savedFilesGoWithAnUpdateOrWhenTheyAreTooMany() {
        assertFalse("first start", AppCache.isDue(0, 10103, 0));
        assertFalse("every other start", AppCache.isDue(10103, 10103, AppCache.MOST));
        assertTrue("an update of the app", AppCache.isDue(10103, 10200, 0));
        assertTrue("too many files", AppCache.isDue(10103, 10103, AppCache.MOST + 1));
    }

    @Test
    public void onlyOldPhotosOfTheCameraAreDropped() throws IOException {
        File old = folder.newFile("JPEG_1.jpg");
        File fresh = folder.newFile("JPEG_2.jpg");
        File other = folder.newFile("notes.txt");
        assertTrue(old.setLastModified(1_000_000L));
        assertTrue(other.setLastModified(1_000_000L));
        AppCache.dropPhotos(folder.getRoot(), 2_000_000L);
        assertFalse(old.exists());
        assertTrue(fresh.exists());
        assertTrue(other.exists());
        AppCache.dropPhotos(null, 1);
    }

    @Test
    public void everySavedFileIsDroppedAtTheEnd() throws IOException {
        File place = folder.newFolder("calendar");
        Files.write(new File(place, "scholaryx.ics").toPath(), new byte[12]);
        AppCache.dropInside(place);
        assertEquals(0, place.listFiles().length);
        AppCache.dropInside(new File(place, "none"));
        AppCache.dropInside(null);
        File photo = folder.newFile("JPEG_3.jpg");
        AppCache.dropPhotos(folder.getRoot(), Long.MAX_VALUE);
        assertFalse(photo.exists());
    }

    @Test
    public void theSizeCountsFoldersInside() throws IOException {
        File inside = folder.newFolder("a", "b");
        Files.write(new File(inside, "x").toPath(), new byte[300]);
        Files.write(folder.newFile("y").toPath(), new byte[24]);
        assertEquals(324, AppCache.sizeOf(folder.getRoot()));
        assertEquals(0, AppCache.sizeOf(null));
    }
}
