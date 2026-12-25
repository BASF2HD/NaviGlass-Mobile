package com.naviglass.android;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Pure-Java 10-band graphic equalizer state, built-in presets, custom presets and validation.
 * Kept free of Android framework dependencies so it can be unit-tested on the JVM.
 */
final class EqualizerSettings {
    static final int BAND_COUNT = 10;
    static final int[] FREQUENCIES = {31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000};
    // Geometric-mean upper cutoff frequencies (f * sqrt(2)) for Android DynamicsProcessing 10-band PreEQ.
    static final float[] CUTOFF_FREQUENCIES = {44f, 88f, 177f, 354f, 707f, 1414f, 2828f, 5657f, 11314f, 22050f};
    static final float GAIN_MIN = -12f;
    static final float GAIN_MAX = 12f;
    static final float PREAMP_MIN = -12f;
    static final float PREAMP_MAX = 6f;
    static final int MAX_CUSTOM_PRESETS = 50;

    static final class Preset {
        final String id;
        final String name;
        final float[] bands;
        final float preamp;
        final boolean builtIn;

        Preset(String id, String name, float[] bands, float preamp, boolean builtIn) {
            this.id = id;
            this.name = name;
            this.bands = Arrays.copyOf(bands, BAND_COUNT);
            this.preamp = preamp;
            this.builtIn = builtIn;
        }
    }

    static final List<Preset> BUILTIN_PRESETS = Collections.unmodifiableList(Arrays.asList(
        new Preset("flat", "Flat", new float[]{0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f}, 0f, true),
        new Preset("bass-boost", "Bass Boost", new float[]{6f, 5.5f, 4.5f, 3f, 1f, 0f, 0f, 0f, 0f, 0f}, 0f, true),
        new Preset("treble-boost", "Treble Boost", new float[]{0f, 0f, 0f, 0f, 0f, 1f, 2.5f, 4f, 5f, 6f}, 0f, true),
        new Preset("vocal", "Vocal", new float[]{-2f, -2f, -1f, 0f, 2f, 3.5f, 3.5f, 2f, 0f, -1f}, 0f, true),
        new Preset("rock", "Rock", new float[]{5f, 4f, 3f, 1f, -1f, -1f, 1f, 3f, 4f, 4.5f}, 0f, true),
        new Preset("electronic", "Electronic", new float[]{5f, 4.5f, 1.5f, 0f, -2f, 1.5f, 1f, 1.5f, 4f, 5f}, 0f, true),
        new Preset("classical", "Classical", new float[]{4f, 3f, 2.5f, 2f, -1f, -1f, 0f, 2f, 3f, 3.5f}, 0f, true)
    ));

    private boolean enabled;
    private final float[] bands = new float[BAND_COUNT];
    private float preamp;
    private String presetId = "flat";
    private final List<Preset> custom = new ArrayList<>();

    EqualizerSettings() {}

    static EqualizerSettings fromJson(String raw) {
        EqualizerSettings settings = new EqualizerSettings();
        if (raw == null || raw.isEmpty()) return settings;
        try {
            JSONObject obj = new JSONObject(raw);
            settings.enabled = obj.optBoolean("enabled", false);
            JSONArray savedBands = obj.optJSONArray("bands");
            if (savedBands != null && savedBands.length() == BAND_COUNT) {
                for (int i = 0; i < BAND_COUNT; i++) {
                    settings.bands[i] = clampBand((float) savedBands.optDouble(i, 0.0));
                }
            }
            settings.preamp = clampPreamp((float) obj.optDouble("preamp", 0.0));
            JSONArray savedCustom = obj.optJSONArray("custom");
            if (savedCustom != null) {
                for (int i = 0; i < savedCustom.length() && settings.custom.size() < MAX_CUSTOM_PRESETS; i++) {
                    JSONObject item = savedCustom.optJSONObject(i);
                    if (item == null) continue;
                    String id = item.optString("id", "");
                    String name = sanitizeName(item.optString("name", ""));
                    JSONArray itemBands = item.optJSONArray("bands");
                    if (!id.matches("custom-[a-z0-9-]{1,40}") || name.isEmpty() || itemBands == null || itemBands.length() != BAND_COUNT) {
                        continue;
                    }
                    float[] parsedBands = new float[BAND_COUNT];
                    for (int b = 0; b < BAND_COUNT; b++) parsedBands[b] = clampBand((float) itemBands.optDouble(b, 0.0));
                    float parsedPreamp = clampPreamp((float) item.optDouble("preamp", 0.0));
                    settings.custom.add(new Preset(id, name, parsedBands, parsedPreamp, false));
                }
            }
            String savedPreset = obj.optString("presetId", "flat");
            settings.presetId = savedPreset.isEmpty() || settings.findPreset(savedPreset) != null ? savedPreset : "";
        } catch (Exception ignored) {
            return new EqualizerSettings();
        }
        return settings;
    }

    static float clampBand(float value) {
        if (Float.isNaN(value) || Float.isInfinite(value)) return 0f;
        float clamped = Math.max(GAIN_MIN, Math.min(GAIN_MAX, value));
        return Math.round(clamped * 2f) / 2f;
    }

    static float clampPreamp(float value) {
        if (Float.isNaN(value) || Float.isInfinite(value)) return 0f;
        float clamped = Math.max(PREAMP_MIN, Math.min(PREAMP_MAX, value));
        return Math.round(clamped * 2f) / 2f;
    }

    static String sanitizeName(String value) {
        if (value == null) return "";
        String cleaned = value.replaceAll("[\\u0000-\\u001f]", "").trim();
        return cleaned.length() > 40 ? cleaned.substring(0, 40) : cleaned;
    }

    boolean isEnabled() { return enabled; }
    float[] bands() { return Arrays.copyOf(bands, BAND_COUNT); }
    float band(int index) { return bands[index]; }
    float preamp() { return preamp; }
    String presetId() { return presetId; }
    List<Preset> customPresets() { return Collections.unmodifiableList(custom); }

    Preset findPreset(String id) {
        if (id == null || id.isEmpty()) return null;
        for (Preset p : BUILTIN_PRESETS) if (p.id.equals(id)) return p;
        for (Preset p : custom) if (p.id.equals(id)) return p;
        return null;
    }

    void setEnabled(boolean enabled) { this.enabled = enabled; }

    void setBand(int index, float gain) {
        if (index < 0 || index >= BAND_COUNT) throw new IllegalArgumentException("Invalid band index");
        bands[index] = clampBand(gain);
        presetId = matchingPresetId();
    }

    void setPreamp(float gain) {
        preamp = clampPreamp(gain);
        presetId = matchingPresetId();
    }

    boolean applyPreset(String id) {
        Preset preset = findPreset(id);
        if (preset == null) return false;
        System.arraycopy(preset.bands, 0, bands, 0, BAND_COUNT);
        preamp = preset.preamp;
        presetId = preset.id;
        return true;
    }

    void reset() { applyPreset("flat"); }

    Preset savePreset(String rawName) {
        String clean = sanitizeName(rawName);
        if (clean.isEmpty()) throw new IllegalArgumentException("Enter a preset name.");
        String lower = clean.toLowerCase(Locale.ROOT);
        for (Preset p : BUILTIN_PRESETS) {
            if (p.name.toLowerCase(Locale.ROOT).equals(lower)) {
                throw new IllegalArgumentException("That name is used by a built-in preset.");
            }
        }
        int existingIndex = -1;
        for (int i = 0; i < custom.size(); i++) {
            if (custom.get(i).name.toLowerCase(Locale.ROOT).equals(lower)) {
                existingIndex = i;
                break;
            }
        }
        if (existingIndex < 0 && custom.size() >= MAX_CUSTOM_PRESETS) {
            throw new IllegalArgumentException("Delete a custom preset before saving another.");
        }
        String id = existingIndex >= 0
            ? custom.get(existingIndex).id
            : "custom-" + Long.toString(System.currentTimeMillis(), 36) + "-" + Integer.toString(Math.abs((clean + System.nanoTime()).hashCode()), 36);
        if (id.length() > 47) id = id.substring(0, 47);
        Preset saved = new Preset(id, clean, bands, preamp, false);
        if (existingIndex >= 0) custom.set(existingIndex, saved);
        else custom.add(saved);
        presetId = saved.id;
        return saved;
    }

    boolean deletePreset(String id) {
        for (int i = 0; i < custom.size(); i++) {
            if (custom.get(i).id.equals(id)) {
                custom.remove(i);
                if (presetId.equals(id)) presetId = "";
                return true;
            }
        }
        return false;
    }

    private String matchingPresetId() {
        Preset current = findPreset(presetId);
        if (current != null && current.preamp == preamp && Arrays.equals(current.bands, bands)) {
            return current.id;
        }
        return "";
    }

    JSONObject toJson() throws JSONException {
        JSONArray bandArray = new JSONArray();
        for (float g : bands) bandArray.put(g);
        JSONArray customArray = new JSONArray();
        for (Preset p : custom) {
            JSONArray pb = new JSONArray();
            for (float g : p.bands) pb.put(g);
            customArray.put(new JSONObject()
                .put("id", p.id)
                .put("name", p.name)
                .put("bands", pb)
                .put("preamp", p.preamp));
        }
        return new JSONObject()
            .put("enabled", enabled)
            .put("bands", bandArray)
            .put("preamp", preamp)
            .put("presetId", presetId)
            .put("custom", customArray);
    }
}
