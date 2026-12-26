// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
package org.scholaryx.app;

import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Map;
import org.json.JSONObject;

public class ShellWebViewClient extends BridgeWebViewClient {

    private final Bridge bridge;
    private String reason = "";

    public ShellWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    static boolean isServerDown(int status) {
        return status >= 500;
    }

    static String networkReason(int code, CharSequence description) {
        String name = description == null ? "" : description.toString().replaceFirst("^net::", "");
        return name.matches("[A-Z0-9_]{1,60}") ? name : "ERROR " + code;
    }

    static boolean isAheadOfTime(Map<String, String> asked, Map<String, String> answered) {
        return hasHeader(asked, "Sec-Purpose", "prefetch") || hasHeader(asked, "Purpose", "prefetch") || hasHeader(answered, "Cf-Speculation-Refused", "");
    }

    private static boolean hasHeader(Map<String, String> headers, String name, String part) {
        if (headers == null) {
            return false;
        }
        for (Map.Entry<String, String> header : headers.entrySet()) {
            if (name.equalsIgnoreCase(header.getKey()) && String.valueOf(header.getValue()).contains(part)) {
                return true;
            }
        }
        return false;
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (isAheadOfTime(request.getRequestHeaders(), response.getResponseHeaders())) {
            return;
        }
        if (request.isForMainFrame()) {
            if (!isServerDown(response.getStatusCode())) {
                return;
            }
            reason = "HTTP " + response.getStatusCode();
        }
        super.onReceivedHttpError(view, request, response);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (isAheadOfTime(request.getRequestHeaders(), null)) {
            return;
        }
        if (request.isForMainFrame()) {
            reason = networkReason(error.getErrorCode(), error.getDescription());
        }
        super.onReceivedError(view, request, error);
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        super.onPageFinished(view, url);
        if (url != null && url.equals(bridge.getErrorUrl())) {
            String server = bridge.getServerUrl() == null ? "" : bridge.getServerUrl();
            boolean choose = new ServerChoice(view.getContext()).isOpen();
            view.evaluateJavascript("window.scxReason && window.scxReason('" + reason + "', " + JSONObject.quote(server) + ", " + choose + ")", null);
        }
    }
}
