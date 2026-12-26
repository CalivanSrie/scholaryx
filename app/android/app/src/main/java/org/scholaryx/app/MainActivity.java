package org.scholaryx.app;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;
import java.util.Arrays;

public class MainActivity extends BridgeActivity {

    private static final String LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int ANDROID_17 = 37;
    private static final String CLOSE_TOP_DIALOG =
        "(() => { const open = [...document.querySelectorAll('dialog[open]')].at(-1); if (!open) return false;" +
        " if (open.dispatchEvent(new Event('cancel', { cancelable: true }))) open.close(); return true; })()";

    private final ActivityResultLauncher<String> askLocalNetwork = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(),
        (granted) -> {
            if (granted && getBridge() != null) {
                getBridge().getWebView().loadUrl(getBridge().getAppUrl());
            }
        }
    );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        boolean passkeys = PasskeyPlugin.isPossible();
        config = new ServerChoice(this).load();
        registerPlugin(ShellPlugin.class);
        registerPlugin(ServerPlugin.class);
        if (passkeys) {
            registerPlugin(PasskeyPlugin.class);
        }
        super.onCreate(savedInstanceState);
        if (getBridge() != null) {
            getBridge().setWebViewClient(new ShellWebViewClient(getBridge()));
            AppCache.tidy(getBridge().getWebView());
        }
        if (passkeys && getBridge() != null) {
            PasskeyPlugin.turnOn(getBridge().getWebView());
        }
        EdgeToEdge.enable(this);
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView view = getBridge() == null ? null : getBridge().getWebView();
                    if (view == null) {
                        moveTaskToBack(true);
                        return;
                    }
                    view.evaluateJavascript(CLOSE_TOP_DIALOG, (closed) -> {
                        if ("true".equals(closed)) {
                            return;
                        }
                        if (view.canGoBack()) {
                            view.goBack();
                        } else {
                            moveTaskToBack(true);
                        }
                    });
                }
            }
        );
        if (needsLocalNetwork()) {
            askLocalNetwork.launch(LOCAL_NETWORK);
        }
    }

    private boolean needsLocalNetwork() {
        if (Build.VERSION.SDK_INT < ANDROID_17 || checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        try {
            PackageInfo me = getPackageManager().getPackageInfo(getPackageName(), PackageManager.GET_PERMISSIONS);
            return me.requestedPermissions != null && Arrays.asList(me.requestedPermissions).contains(LOCAL_NETWORK);
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
}
