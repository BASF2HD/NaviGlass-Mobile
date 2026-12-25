package com.naviglass.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.audiofx.DynamicsProcessing;
import androidx.media3.common.C;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Native Android 10-band graphic equalizer backed by DynamicsProcessing (API 28+).
 * Attaches lazily to ExoPlayer's audio session only when enabled, so turning EQ off
 * never modifies playback, position, or audio quality.
 */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class AudioEqualizer implements AutoCloseable {
    private static final String PREFS_NAME = "equalizer";
    private static final String PREFS_KEY = "state";
    private static final int CHANNEL_COUNT = 2;

    private final SharedPreferences prefs;
    private final ExoPlayer player;
    private final Runnable changed;
    private final Player.Listener sessionListener;
    private final EqualizerSettings settings;
    private DynamicsProcessing effect;
    private int attachedSessionId = C.AUDIO_SESSION_ID_UNSET;
    private boolean supported = true;
    private String message = "";

    AudioEqualizer(Context context, ExoPlayer player, Runnable changed) {
        this.prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        this.player = player;
        this.changed = changed;
        this.settings = EqualizerSettings.fromJson(prefs.getString(PREFS_KEY, ""));
        this.sessionListener = new Player.Listener() {
            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                if (audioSessionId != attachedSessionId && (settings.isEnabled() || effect != null)) {
                    releaseEffect();
                    apply(false);
                }
            }
        };
        player.addListener(sessionListener);
        if (settings.isEnabled()) apply(false);
    }

    private void save() {
        try {
            prefs.edit().putString(PREFS_KEY, settings.toJson().toString()).apply();
        } catch (Exception ignored) { /* Session state still applies. */ }
    }

    private boolean ensureEffect() {
        if (!supported) return false;
        int sessionId = player.getAudioSessionId();
        if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId <= 0) return false;
        if (effect != null && attachedSessionId == sessionId) return true;
        releaseEffect();
        try {
            DynamicsProcessing.Config config = new DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                CHANNEL_COUNT,
                true, EqualizerSettings.BAND_COUNT,
                false, 0,
                false, 0,
                true
            ).build();
            DynamicsProcessing dp = new DynamicsProcessing(0, sessionId, config);
            DynamicsProcessing.Eq preEq = new DynamicsProcessing.Eq(true, true, EqualizerSettings.BAND_COUNT);
            for (int i = 0; i < EqualizerSettings.BAND_COUNT; i++) {
                preEq.setBand(i, new DynamicsProcessing.EqBand(true, EqualizerSettings.CUTOFF_FREQUENCIES[i], settings.band(i)));
            }
            dp.setPreEqAllChannelsTo(preEq);
            // Transparent brick-wall limiter at 0 dBFS: 0 dB change below 0 dBFS, catches true overs on heavy boosts.
            DynamicsProcessing.Limiter limiter = new DynamicsProcessing.Limiter(true, true, 0, 3.0f, 100.0f, 20.0f, 0.0f, 0.0f);
            dp.setLimiterAllChannelsTo(limiter);
            dp.setInputGainAllChannelsTo(settings.preamp());
            dp.setEnabled(settings.isEnabled());
            effect = dp;
            attachedSessionId = sessionId;
            message = "";
            return true;
        } catch (Exception e) {
            releaseEffect();
            supported = false;
            message = "Native equalizer is unavailable on this device. Playback continues without it.";
            return false;
        }
    }

    private void apply(boolean notify) {
        if (settings.isEnabled()) {
            if (ensureEffect()) {
                try {
                    effect.setInputGainAllChannelsTo(settings.preamp());
                    for (int i = 0; i < EqualizerSettings.BAND_COUNT; i++) {
                        effect.setPreEqBandAllChannelsTo(i, new DynamicsProcessing.EqBand(true, EqualizerSettings.CUTOFF_FREQUENCIES[i], settings.band(i)));
                    }
                    effect.setEnabled(true);
                    message = "";
                } catch (Exception e) {
                    message = "Could not apply equalizer settings.";
                }
            }
        } else if (effect != null) {
            try {
                effect.setEnabled(false);
            } catch (Exception ignored) {}
        }
        if (notify) changed.run();
    }

    void update(String op, int band, float value, String presetId, String name) {
        if (op == null) throw new IllegalArgumentException("Missing equalizer operation");
        switch (op) {
            case "toggle":
                settings.setEnabled(!settings.isEnabled());
                break;
            case "setEnabled":
                settings.setEnabled(value != 0f);
                break;
            case "band":
                settings.setBand(band, value);
                break;
            case "preamp":
                settings.setPreamp(value);
                break;
            case "preset":
                if (!settings.applyPreset(presetId)) throw new IllegalArgumentException("Unknown preset");
                break;
            case "reset":
                settings.reset();
                break;
            case "savePreset":
                settings.savePreset(name);
                break;
            case "deletePreset":
                if (!settings.deletePreset(presetId)) throw new IllegalArgumentException("Cannot delete preset");
                break;
            default:
                throw new IllegalArgumentException("Unknown equalizer operation");
        }
        save();
        apply(true);
    }

    JSONObject snapshot() throws JSONException {
        return settings.toJson()
            .put("supported", supported)
            .put("message", message);
    }

    private void releaseEffect() {
        if (effect != null) {
            try { effect.setEnabled(false); } catch (Exception ignored) {}
            try { effect.release(); } catch (Exception ignored) {}
            effect = null;
        }
        attachedSessionId = C.AUDIO_SESSION_ID_UNSET;
    }

    @Override
    public void close() {
        player.removeListener(sessionListener);
        releaseEffect();
    }
}
