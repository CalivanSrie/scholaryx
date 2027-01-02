// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "ScxShell")
public class ShellPlugin extends Plugin {

    @PluginMethod
    public void saveFile(PluginCall call) {
        OwnPage.only(this, call, () -> askPlace(call));
    }

    private void askPlace(PluginCall call) {
        String name = call.getString("name");
        if (name == null || name.isEmpty() || call.getString("data") == null) {
            call.reject("name and data are required");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("type", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(call, intent, "placeChosen");
        } catch (RuntimeException e) {
            call.reject("No app can save files", e);
        }
    }

    @ActivityCallback
    private void placeChosen(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Intent chosen = result.getData();
        Uri place = result.getResultCode() == Activity.RESULT_OK && chosen != null ? chosen.getData() : null;
        if (place == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        getBridge().execute(() -> write(call, place));
    }

    private void write(PluginCall call, Uri place) {
        try (OutputStream out = getContext().getContentResolver().openOutputStream(place, "wt")) {
            if (out == null) {
                throw new IOException("The chosen place cannot be written");
            }
            out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
        } catch (IOException | RuntimeException e) {
            call.reject("The file could not be saved", new Exception(e));
            return;
        }
        call.resolve(new JSObject().put("saved", true));
    }

    @PluginMethod
    public void openCalendar(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("data is required");
            return;
        }
        OwnPage.only(this, call, () -> {
            File file = new File(AppCache.calendarFolder(getContext()), "scholaryx.ics");
            File folder = file.getParentFile();
            try {
                if (!folder.isDirectory() && !folder.mkdirs()) {
                    throw new IOException("No room for the calendar file");
                }
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(Base64.decode(data, Base64.DEFAULT));
                }
                Uri place = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                Intent view = CalendarApps.intentFor(getContext().getPackageManager(), place);
                if (view != null) {
                    getActivity().startActivity(view);
                }
                call.resolve(new JSObject().put("opened", view != null));
            } catch (IOException | RuntimeException e) {
                call.resolve(new JSObject().put("opened", false));
            }
        });
    }

    @PluginMethod
    public void haptic(PluginCall call) {
        int kind = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.VIRTUAL_KEY;
        OwnPage.only(this, call, () -> {
            getActivity().runOnUiThread(() -> getBridge().getWebView().performHapticFeedback(kind));
            call.resolve();
        });
    }

    @PluginMethod
    public void canTakePhotos(PluginCall call) {
        OwnPage.only(this, call, () -> {
            boolean yes = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(getContext().getPackageManager()) != null;
            call.resolve(new JSObject().put("yes", yes));
        });
    }

    @PluginMethod
    public void cacheInfo(PluginCall call) {
        OwnPage.only(this, call, () -> call.resolve(AppCache.info(getContext())));
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        OwnPage.only(this, call, () -> {
            AppCache.dropFiles(getContext());
            getActivity().runOnUiThread(() -> call.resolve(AppCache.clear(getBridge().getWebView())));
        });
    }

    @PluginMethod
    public void dropFiles(PluginCall call) {
        OwnPage.only(this, call, () -> {
            AppCache.dropFiles(getContext());
            call.resolve();
        });
    }

    @PluginMethod
    public void print(PluginCall call) {
        OwnPage.only(this, call, () -> printPage(call));
    }

    private void printPage(PluginCall call) {
        String title = call.getString("title", "Scholaryx");
        getActivity().runOnUiThread(() -> {
            try {
                PrintManager printer = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                PrintDocumentAdapter pages = getBridge().getWebView().createPrintDocumentAdapter(title);
                printer.print(title, new EndingAdapter(pages, call::resolve), new PrintAttributes.Builder().build());
            } catch (RuntimeException e) {
                call.reject("Printing is not available", e);
            }
        });
    }

    private static final class EndingAdapter extends PrintDocumentAdapter {

        private final PrintDocumentAdapter pages;
        private final Runnable ended;

        EndingAdapter(PrintDocumentAdapter pages, Runnable ended) {
            this.pages = pages;
            this.ended = ended;
        }

        @Override
        public void onStart() {
            pages.onStart();
        }

        @Override
        public void onLayout(
            PrintAttributes before,
            PrintAttributes after,
            CancellationSignal cancel,
            LayoutResultCallback callback,
            Bundle extras
        ) {
            pages.onLayout(before, after, cancel, callback, extras);
        }

        @Override
        public void onWrite(PageRange[] ranges, ParcelFileDescriptor target, CancellationSignal cancel, WriteResultCallback callback) {
            pages.onWrite(ranges, target, cancel, callback);
        }

        @Override
        public void onFinish() {
            pages.onFinish();
            ended.run();
        }
    }
}
