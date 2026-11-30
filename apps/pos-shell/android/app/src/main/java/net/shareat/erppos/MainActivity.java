package net.shareat.erppos;

import android.os.Bundle;
import android.webkit.CookieManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The ERP page reaches the printer through window.Capacitor.Plugins.ThermalPrinter (T-532 S1 bridge).
        registerPlugin(ThermalPrinterPlugin.class);
        super.onCreate(savedInstanceState);
    }

    // T-667 S1: Android writes cookies to disk lazily. Flush when the app leaves the screen so a tablet set-up
    // (the shareat_pos_tablet cookie) survives the app being killed soon after.
    @Override
    public void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public void onStop() {
        CookieManager.getInstance().flush();
        super.onStop();
    }
}
