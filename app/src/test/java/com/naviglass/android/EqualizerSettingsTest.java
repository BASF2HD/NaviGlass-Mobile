package com.naviglass.android;

import org.junit.Test;
import static org.junit.Assert.*;

public final class EqualizerSettingsTest {
    @Test
    public void defaultsToFlatAndOff() {
        EqualizerSettings s = new EqualizerSettings();
        assertFalse(s.isEnabled());
        assertEquals("flat", s.presetId());
        assertEquals(0f, s.preamp(), 0.001f);
        assertEquals(10, s.bands().length);
        for (float g : s.bands()) assertEquals(0f, g, 0.001f);
    }

    @Test
    public void clampsBandsPreampAndSanitisesNames() {
        assertEquals(12f, EqualizerSettings.clampBand(40f), 0.001f);
        assertEquals(-12f, EqualizerSettings.clampBand(-40f), 0.001f);
        assertEquals(1.5f, EqualizerSettings.clampBand(1.26f), 0.001f);
        assertEquals(0f, EqualizerSettings.clampBand(Float.NaN), 0.001f);
        assertEquals(6f, EqualizerSettings.clampPreamp(99f), 0.001f);
        assertEquals(-12f, EqualizerSettings.clampPreamp(-99f), 0.001f);
        assertEquals("Clean", EqualizerSettings.sanitizeName("  Clean\u0007  "));
        assertEquals(40, EqualizerSettings.sanitizeName("a".repeat(60)).length());
    }

    @Test
    public void builtInPresetsApplyAndReset() {
        assertEquals(7, EqualizerSettings.BUILTIN_PRESETS.size());
        EqualizerSettings s = new EqualizerSettings();
        assertTrue(s.applyPreset("rock"));
        assertEquals("rock", s.presetId());
        assertEquals(5f, s.band(0), 0.001f);
        assertEquals(0f, s.preamp(), 0.001f);
        s.setBand(0, 2f);
        assertEquals("", s.presetId());
        s.reset();
        assertEquals("flat", s.presetId());
        assertEquals(0f, s.band(0), 0.001f);
    }

    @Test
    public void customPresetsSaveOverwriteApplyAndDelete() {
        EqualizerSettings s = new EqualizerSettings();
        s.setEnabled(true);
        s.setBand(3, 4.5f);
        s.setPreamp(-1.5f);
        EqualizerSettings.Preset saved = s.savePreset("  Late night  ");
        assertEquals("Late night", saved.name);
        assertEquals(saved.id, s.presetId());

        s.setBand(3, 2f);
        EqualizerSettings.Preset updated = s.savePreset("late NIGHT");
        assertEquals(saved.id, updated.id);
        assertEquals(1, s.customPresets().size());

        try { s.savePreset("Rock"); fail("Should reject built-in name"); } catch (IllegalArgumentException expected) {}
        try { s.savePreset("   "); fail("Should reject blank name"); } catch (IllegalArgumentException expected) {}

        s.reset();
        assertEquals(0f, s.band(3), 0.001f);
        assertTrue(s.applyPreset(saved.id));
        assertEquals(2f, s.band(3), 0.001f);
        assertEquals(-1.5f, s.preamp(), 0.001f);

        assertTrue(s.deletePreset(saved.id));
        assertEquals("", s.presetId());
        assertFalse(s.deletePreset("flat"));
    }
}
