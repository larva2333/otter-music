package com.otterhub.music;

import android.view.Window;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 二级页（歌单详情 / 搜索结果等）隐藏底部系统手势条，避免手指操作贴底的
 * 播放条时误触系统 Home / 切屏手势。
 *
 * 用 BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE：手势条隐藏后仍可从屏幕边缘
 * 上滑临时唤出，几秒后自动收回。普通应用无法永久禁用系统 Home，这是
 * Android 的安全限制；这种「沉浸 sticky」既能防误触，也不会把用户困在应用里。
 */
@CapacitorPlugin(name = "GestureNav")
public class GestureNavPlugin extends Plugin {

    private WindowInsetsControllerCompat getController() {
        Window window = getBridge().getActivity().getWindow();
        return WindowCompat.getInsetsController(window, window.getDecorView());
    }

    @com.getcapacitor.PluginMethod
    public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat controller = getController();
            controller.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            );
            controller.hide(WindowInsetsCompat.Type.navigationBars());
        });
        call.resolve();
    }

    @com.getcapacitor.PluginMethod
    public void show(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat controller = getController();
            controller.show(WindowInsetsCompat.Type.navigationBars());
        });
        call.resolve();
    }
}
