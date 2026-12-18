import React, { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Database,
  Flame,
  Globe,
  Image as ImageIcon,
  Info,
  Moon,
  Palette,
  Play,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AiProviderConfig,
  AiProviderId,
  AppLanguage,
  ThemeAnimationSpeed,
  ThemeAnimationStyle,
  ThemeBackdropPreset,
  ThemeConfig,
  ThemeMode,
  ThemePreset,
} from '../types/db';
import { LANGUAGE_OPTIONS, t } from '../utils/i18n';
import { getBackdropStyle } from './InteractiveThemeLayer';

interface SetupConfigWizardProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppLanguage;
  theme: ThemeConfig;
  aiConfig: AiProviderConfig;
  onApplyConfig: (
    nextLang: AppLanguage,
    nextTheme: ThemeConfig,
    nextAi: AiProviderConfig,
  ) => void;
}

type SettingTab = 'theme' | 'language' | 'ai';

const PRESET_COLORS: Record<
  ThemePreset,
  {
    label: string;
    subtitle: string;
    primaryLight: string;
    primaryDark: string;
    canvasLight: string;
    panelLight: string;
    subtleLight: string;
    borderLight: string;
    canvasDark: string;
    panelDark: string;
    subtleDark: string;
    borderDark: string;
  }
> = {
  anime: {
    label: 'Anime Semangat',
    subtitle: 'Shonen crimson & solar gold penuh energi',
    primaryLight: '#dc2626',
    primaryDark: '#e11d48',
    canvasLight: '#fffaf6',
    panelLight: '#ffffff',
    subtleLight: '#fff1eb',
    borderLight: '#f3d2c8',
    canvasDark: '#0b0d18',
    panelDark: '#131729',
    subtleDark: '#1b213b',
    borderDark: '#2c355b',
  },
  indigo: {
    label: 'Slate Indigo',
    subtitle: 'Netral modern dengan aksen indigo',
    primaryLight: '#4338ca',
    primaryDark: '#4f46e5',
    canvasLight: '#f8fafc',
    panelLight: '#ffffff',
    subtleLight: '#f1f5f9',
    borderLight: '#e2e8f0',
    canvasDark: '#0b1120',
    panelDark: '#111827',
    subtleDark: '#1e293b',
    borderDark: '#273449',
  },
  emerald: {
    label: 'Emerald Lab',
    subtitle: 'Teal tenang untuk analisis data',
    primaryLight: '#0f766e',
    primaryDark: '#0f766e',
    canvasLight: '#f8fafc',
    panelLight: '#ffffff',
    subtleLight: '#f0fdfa',
    borderLight: '#e2e8f0',
    canvasDark: '#091312',
    panelDark: '#0f1d1c',
    subtleDark: '#172b29',
    borderDark: '#233f3c',
  },
  amber: {
    label: 'Amber Paper',
    subtitle: 'Kertas hangat kontras oker tajam',
    primaryLight: '#b45309',
    primaryDark: '#b45309',
    canvasLight: '#faf8f5',
    panelLight: '#ffffff',
    subtleLight: '#f4efe8',
    borderLight: '#e7dfd3',
    canvasDark: '#141210',
    panelDark: '#1c1917',
    subtleDark: '#292524',
    borderDark: '#3b3531',
  },
  cobalt: {
    label: 'Cobalt Ink',
    subtitle: 'Biru kobalt ala konsol klasik',
    primaryLight: '#1d4ed8',
    primaryDark: '#2563eb',
    canvasLight: '#f8fafc',
    panelLight: '#ffffff',
    subtleLight: '#eff6ff',
    borderLight: '#e2e8f0',
    canvasDark: '#090d16',
    panelDark: '#0f1624',
    subtleDark: '#172236',
    borderDark: '#25334d',
  },
};

const GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Default)' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Cepat)' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Analisis Mendalam)' },
];

const LOCAL_MODEL_SUGGESTIONS = ['qwen2.5-coder', 'llama3.2', 'deepseek-coder-v2', 'gpt-4o-mini'];

export const SetupConfigWizard: React.FC<SetupConfigWizardProps> = ({
  isOpen,
  onClose,
  language,
  theme,
  aiConfig,
  onApplyConfig,
}) => {
  const [activeTab, setActiveTab] = useState<SettingTab>('theme');
  const [draftLang, setDraftLang] = useState<AppLanguage>(language);
  const [draftTheme, setDraftTheme] = useState<ThemeConfig>(theme);
  const [draftAi, setDraftAi] = useState<AiProviderConfig>(aiConfig);

  useEffect(() => {
    if (!isOpen) return;
    setDraftLang(language);
    setDraftTheme(theme);
    setDraftAi(aiConfig);
  }, [isOpen, language, theme, aiConfig]);

  const handleBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new window.Image();
      img.onload = () => {
        const maxDim = 1440;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        setDraftTheme((prev) => ({
          ...prev,
          backdropPreset: 'custom_image',
          customBackgroundUrl: dataUrl,
          panelOpacity: prev.panelOpacity && prev.panelOpacity < 0.98 ? prev.panelOpacity : 0.82,
          backdropBlur: prev.backdropBlur ?? 10,
        }));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  if (!isOpen) return null;

  const previewIsDark = draftTheme.mode === 'dark';
  const presetInfo = PRESET_COLORS[draftTheme.preset] || PRESET_COLORS.anime;
  const previewAccent =
    draftTheme.customAccent ||
    (previewIsDark ? presetInfo.primaryDark : presetInfo.primaryLight);
  const previewOpacity = draftTheme.panelOpacity ?? 0.9;
  const previewHasBackdrop =
    (draftTheme.backdropPreset || 'none') !== 'none' &&
    (draftTheme.backdropPreset !== 'custom_image' || Boolean(draftTheme.customBackgroundUrl));
  const previewAlphaHex = (hex: string, alpha: number) => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return hex;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };
  const previewBgCanvas = previewHasBackdrop
    ? previewAlphaHex(
        previewIsDark ? presetInfo.canvasDark : presetInfo.canvasLight,
        Math.max(0.2, previewOpacity - 0.25),
      )
    : previewIsDark
      ? presetInfo.canvasDark
      : presetInfo.canvasLight;
  const previewBgPanel = previewHasBackdrop
    ? previewAlphaHex(previewIsDark ? presetInfo.panelDark : presetInfo.panelLight, previewOpacity)
    : previewIsDark
      ? presetInfo.panelDark
      : presetInfo.panelLight;
  const previewBgSubtle = previewHasBackdrop
    ? previewAlphaHex(
        previewIsDark ? presetInfo.subtleDark : presetInfo.subtleLight,
        Math.min(0.96, previewOpacity + 0.04),
      )
    : previewIsDark
      ? presetInfo.subtleDark
      : presetInfo.subtleLight;
  const previewBorder = previewIsDark ? presetInfo.borderDark : presetInfo.borderLight;
  const previewText = previewIsDark ? '#f8fafc' : '#18131a';
  const previewMuted = previewIsDark ? '#9893b4' : '#64748b';
  const isCompact = draftTheme.density === 'compact';

  const handleProviderChange = (provider: AiProviderId) => {
    if (provider === 'gemini') {
      setDraftAi({
        ...draftAi,
        provider,
        model: GEMINI_MODELS.some((m) => m.id === draftAi.model)
          ? draftAi.model
          : 'gemini-4-hydrogen',
      });
    } else if (provider === 'ollama') {
      setDraftAi({
        ...draftAi,
        provider,
        baseUrl: draftAi.baseUrl || 'http://localhost:11434/v1',
        model: GEMINI_MODELS.some((m) => m.id === draftAi.model) ? 'qwen2.5-coder' : draftAi.model,
      });
    } else {
      setDraftAi({
        ...draftAi,
        provider,
        baseUrl: draftAi.baseUrl || 'http://localhost:8000/v1',
        model: GEMINI_MODELS.some((m) => m.id === draftAi.model) ? 'gpt-4o-mini' : draftAi.model,
      });
    }
  };

  const handleApply = () => {
    onApplyConfig(draftLang, draftTheme, draftAi);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="w-full max-w-4xl rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-4 shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: previewAccent }}
            >
              <Settings className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id="settings-modal-title" className="text-base font-bold truncate">
                {t(draftLang, 'configSettings')} — SkemaLens
              </h2>
              <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                Atur tema tampilan, bahasa antarmuka, dan provider AI workspace Anda.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pengaturan"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          className="px-6 py-2.5 border-b flex items-center gap-2 overflow-x-auto shrink-0"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          {(
            [
              { id: 'theme', label: t(draftLang, 'themeLabel'), icon: Palette },
              { id: 'language', label: 'Bahasa / Language', icon: Globe },
              { id: 'ai', label: t(draftLang, 'aiProviderTab'), icon: Bot },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const selected = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                style={{
                  backgroundColor: selected ? 'var(--accent-soft)' : 'transparent',
                  borderColor: selected ? 'var(--accent-primary)' : 'transparent',
                  color: selected ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'theme' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Theme Controls */}
              <div className="lg:col-span-5 space-y-5">
                {/* Appearance Mode */}
                <div className="space-y-2">
                  <span
                    className="block text-xs font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {t(draftLang, 'themeModeTitle')}
                  </span>
                  <div className="grid grid-cols-2 gap-2.5">
                    {(
                      [
                        { id: 'light', label: t(draftLang, 'lightMode'), icon: Sun },
                        { id: 'dark', label: t(draftLang, 'darkMode'), icon: Moon },
                      ] as { id: ThemeMode; label: string; icon: typeof Sun }[]
                    ).map((m) => {
                      const Icon = m.icon;
                      const active = draftTheme.mode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setDraftTheme({ ...draftTheme, mode: m.id })}
                          className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Color Preset */}
                <div className="space-y-2">
                  <span
                    className="block text-xs font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {t(draftLang, 'colorPresetTitle')}
                  </span>
                  <div className="space-y-2">
                    {(Object.keys(PRESET_COLORS) as ThemePreset[]).map((key) => {
                      const item = PRESET_COLORS[key];
                      const active = draftTheme.preset === key && !draftTheme.customAccent;
                      const swatch = previewIsDark ? item.primaryDark : item.primaryLight;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() =>
                            setDraftTheme({ ...draftTheme, preset: key, customAccent: undefined })
                          }
                          className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border text-left cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-5 h-5 rounded-md shrink-0 flex items-center justify-center text-white"
                              style={{ backgroundColor: swatch }}
                            >
                              {key === 'anime' && <Flame className="w-3 h-3" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-xs font-semibold truncate">
                                {item.label}
                              </span>
                              <span
                                className="block text-[11px] truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {item.subtitle}
                              </span>
                            </span>
                          </span>
                          {active && (
                            <Check
                              className="w-4 h-4 shrink-0"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Color Picker */}
                <div className="space-y-2">
                  <span
                    className="block text-xs font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {t(draftLang, 'customAccentTitle')}
                  </span>
                  <div className="flex items-center gap-2.5">
                    <label
                      className="flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-mono-tabular cursor-pointer flex-1"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Palette className="w-3.5 h-3.5" style={{ color: previewAccent }} />
                      <input
                        type="color"
                        value={previewAccent}
                        onChange={(e) =>
                          setDraftTheme({ ...draftTheme, customAccent: e.target.value })
                        }
                        aria-label="Pilih warna aksen kustom"
                        className="w-6 h-5 rounded border-0 bg-transparent cursor-pointer"
                      />
                      <span>{previewAccent.toUpperCase()}</span>
                    </label>
                    {draftTheme.customAccent && (
                      <button
                        type="button"
                        onClick={() => setDraftTheme({ ...draftTheme, customAccent: undefined })}
                        title="Reset ke palet bawaan"
                        className="p-2 rounded-lg border hover:opacity-80 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Density */}
                <div className="space-y-2">
                  <span
                    className="block text-xs font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {t(draftLang, 'densityTitle')}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'comfortable', label: t(draftLang, 'densityComfortable') },
                        { id: 'compact', label: t(draftLang, 'densityCompact') },
                      ] as const
                    ).map((d) => {
                      const active = (draftTheme.density || 'comfortable') === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => setDraftTheme({ ...draftTheme, density: d.id })}
                          className="py-2 px-3 rounded-lg border text-xs font-medium cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Transparent Glass & Custom Backdrop */}
                <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                  <span
                    className="block text-xs font-semibold pt-2"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Background Transparan &amp; Wallpaper
                  </span>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'none', label: 'Polos' },
                        { id: 'shonen_flame', label: 'Shonen Flame' },
                        { id: 'sakura_sky', label: 'Sakura Sky' },
                        { id: 'cyber_night', label: 'Cyber Night' },
                        { id: 'custom_image', label: 'Foto Kustom' },
                      ] as { id: ThemeBackdropPreset; label: string }[]
                    ).map((bp) => {
                      const active = (draftTheme.backdropPreset || 'none') === bp.id;
                      return (
                        <button
                          key={bp.id}
                          type="button"
                          onClick={() =>
                            setDraftTheme({
                              ...draftTheme,
                              backdropPreset: bp.id,
                              panelOpacity:
                                bp.id === 'none'
                                  ? 1
                                  : draftTheme.panelOpacity && draftTheme.panelOpacity < 0.98
                                    ? draftTheme.panelOpacity
                                    : 0.86,
                              backdropBlur: bp.id === 'none' ? 0 : draftTheme.backdropBlur ?? 10,
                            })
                          }
                          className="px-2 py-1.5 rounded-lg border text-[11px] font-medium truncate cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {bp.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    <label
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium hover:opacity-85 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Upload className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      <span>Upload Gambar Latar</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleBgUpload}
                        className="sr-only"
                      />
                    </label>
                    {draftTheme.customBackgroundUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftTheme({
                            ...draftTheme,
                            customBackgroundUrl: undefined,
                            backdropPreset:
                              draftTheme.backdropPreset === 'custom_image'
                                ? 'shonen_flame'
                                : draftTheme.backdropPreset,
                          })
                        }
                        title="Hapus gambar latar kustom"
                        className="p-1.5 rounded-lg border text-red-600 hover:bg-red-500/10 cursor-pointer"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 block">
                      <div className="flex items-center justify-between text-[11px]">
                        <span style={{ color: 'var(--text-secondary)' }}>Opasitas Panel</span>
                        <span className="font-mono-tabular" style={{ color: 'var(--text-muted)' }}>
                          {Math.round((draftTheme.panelOpacity ?? 0.9) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={55}
                        max={100}
                        value={Math.round((draftTheme.panelOpacity ?? 0.9) * 100)}
                        onChange={(e) =>
                          setDraftTheme({
                            ...draftTheme,
                            panelOpacity: Number(e.target.value) / 100,
                          })
                        }
                        className="w-full cursor-pointer"
                        style={{ accentColor: previewAccent }}
                      />
                    </label>

                    <label className="space-y-1 block">
                      <div className="flex items-center justify-between text-[11px]">
                        <span style={{ color: 'var(--text-secondary)' }}>Blur Kaca</span>
                        <span className="font-mono-tabular" style={{ color: 'var(--text-muted)' }}>
                          {draftTheme.backdropBlur ?? 8}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={20}
                        value={draftTheme.backdropBlur ?? 8}
                        onChange={(e) =>
                          setDraftTheme({
                            ...draftTheme,
                            backdropBlur: Number(e.target.value),
                          })
                        }
                        className="w-full cursor-pointer"
                        style={{ accentColor: previewAccent }}
                      />
                    </label>
                  </div>
                </div>

                {/* Custom Interactive Animations */}
                <div className="space-y-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                  <span
                    className="block text-xs font-semibold pt-2"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Animasi Interaktif
                  </span>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'none', label: 'Mati' },
                        { id: 'shonen_sparks', label: 'Shonen Sparks' },
                        { id: 'breeze', label: 'Sakura Breeze' },
                        { id: 'speedlines', label: 'Speedlines' },
                        { id: 'aura_pulse', label: 'Aura Pulse' },
                      ] as { id: ThemeAnimationStyle; label: string }[]
                    ).map((anim) => {
                      const active = (draftTheme.animationStyle || 'none') === anim.id;
                      return (
                        <button
                          key={anim.id}
                          type="button"
                          onClick={() => setDraftTheme({ ...draftTheme, animationStyle: anim.id })}
                          className="px-2 py-1.5 rounded-lg border text-[11px] font-medium truncate cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {anim.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'slow', label: 'Lambat' },
                        { id: 'normal', label: 'Normal' },
                        { id: 'fast', label: 'Cepat' },
                      ] as { id: ThemeAnimationSpeed; label: string }[]
                    ).map((spd) => {
                      const active = (draftTheme.animationSpeed || 'normal') === spd.id;
                      return (
                        <button
                          key={spd.id}
                          type="button"
                          onClick={() => setDraftTheme({ ...draftTheme, animationSpeed: spd.id })}
                          className="py-1 px-2 rounded-lg border text-[11px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: active
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: active
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                            color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                          }}
                        >
                          {spd.label}
                        </button>
                      );
                    })}
                  </div>

                  <label className="flex items-center justify-between gap-2 text-xs cursor-pointer pt-0.5">
                    <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                      <Sparkles className="w-3.5 h-3.5" style={{ color: previewAccent }} />
                      <span>Percikan Interaktif Kursor</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(draftTheme.interactiveCursor)}
                      onChange={(e) =>
                        setDraftTheme({ ...draftTheme, interactiveCursor: e.target.checked })
                      }
                      className="w-4 h-4 rounded cursor-pointer"
                      style={{ accentColor: previewAccent }}
                    />
                  </label>
                </div>
              </div>

              {/* Right: Live Workspace Preview */}
              <div className="lg:col-span-7 space-y-2 lg:sticky lg:top-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {t(draftLang, 'previewTitle')}
                  </span>
                  <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--text-muted)' }}>
                    {presetInfo.label} · {Math.round(previewOpacity * 100)}%
                  </span>
                </div>

                <div
                  aria-label="Pratinjau langsung tema SkemaLens"
                  className="rounded-xl border overflow-hidden shadow-md select-none relative"
                  style={{
                    ...(previewHasBackdrop ? getBackdropStyle(draftTheme) : { backgroundColor: previewBgCanvas }),
                    borderColor: previewBorder,
                    color: previewText,
                  }}
                >
                  {draftTheme.backdropPreset === 'custom_image' && !draftTheme.customBackgroundUrl && (
                    <div
                      className="px-3 py-1.5 text-[10px] flex items-center gap-1.5 border-b"
                      style={{
                        backgroundColor: previewBgSubtle,
                        borderColor: previewBorder,
                        color: previewMuted,
                      }}
                    >
                      <ImageIcon className="w-3 h-3" />
                      <span>Unggah gambar latar untuk mode Foto Kustom</span>
                    </div>
                  )}
                  {/* Mini TopBar */}
                  <div
                    className="h-10 px-3 border-b flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: previewBgPanel,
                      borderColor: previewBorder,
                      backgroundImage:
                        draftTheme.preset === 'anime'
                          ? 'linear-gradient(115deg, transparent 68%, rgba(245, 158, 11, 0.12) 68%, rgba(220, 38, 38, 0.14) 100%)'
                          : undefined,
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold">SkemaLens</span>
                      <span
                        className="text-[10px] px-2 py-0.5 rounded border"
                        style={{
                          backgroundColor: previewBgSubtle,
                          borderColor: previewBorder,
                          color: previewMuted,
                        }}
                      >
                        PostgreSQL · prod
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-[10px] font-medium">
                      <span style={{ color: previewAccent }}>{t(draftLang, 'navQuery')}</span>
                      <span style={{ color: previewMuted }}>{t(draftLang, 'navVisualize')}</span>
                      <span style={{ color: previewMuted }}>{t(draftLang, 'navSchema')}</span>
                    </div>
                    <span
                      className="px-2 py-1 rounded text-[10px] font-semibold text-white"
                      style={{ backgroundColor: previewAccent }}
                    >
                      AI
                    </span>
                  </div>

                  {/* Mini Body */}
                  <div className="flex h-64">
                    <div
                      className="w-40 shrink-0 border-r p-2.5 space-y-2 text-[10px]"
                      style={{
                        backgroundColor: previewBgPanel,
                        borderColor: previewBorder,
                      }}
                    >
                      <div className="font-semibold" style={{ color: previewMuted }}>
                        {t(draftLang, 'databasesList')}
                      </div>
                      <div className="space-y-1 pl-1">
                        <div
                          className="flex items-center gap-1.5 px-1.5 py-1 rounded font-semibold"
                          style={{
                            backgroundColor: previewBgSubtle,
                            color: previewAccent,
                          }}
                        >
                          <Database className="w-3 h-3 shrink-0" />
                          <span className="truncate">app_production</span>
                        </div>
                        <div
                          className="pl-3 space-y-1 border-l"
                          style={{ borderColor: previewBorder }}
                        >
                          <div className="flex items-center gap-1">
                            <Table2 className="w-2.5 h-2.5" style={{ color: previewAccent }} />
                            <span>customers</span>
                          </div>
                          <div className="flex items-center gap-1" style={{ color: previewMuted }}>
                            <Table2 className="w-2.5 h-2.5" />
                            <span>orders</span>
                          </div>
                          <div className="flex items-center gap-1" style={{ color: previewMuted }}>
                            <Table2 className="w-2.5 h-2.5" />
                            <span>invoices</span>
                          </div>
                        </div>
                        <div
                          className="flex items-center gap-1.5 px-1.5 py-0.5"
                          style={{ color: previewMuted }}
                        >
                          <Database className="w-3 h-3 shrink-0" />
                          <span>analytics_dw</span>
                        </div>
                      </div>
                    </div>

                    <div
                      className={`flex-1 flex flex-col overflow-hidden ${
                        isCompact ? 'p-2 gap-2' : 'p-3 gap-2.5'
                      }`}
                    >
                      <div
                        className="rounded-lg border overflow-hidden"
                        style={{
                          backgroundColor: previewBgPanel,
                          borderColor: previewBorder,
                        }}
                      >
                        <div
                          className="px-2.5 py-1.5 border-b flex items-center justify-between text-[10px]"
                          style={{
                            backgroundColor: previewBgSubtle,
                            borderColor: previewBorder,
                          }}
                        >
                          <span style={{ color: previewMuted }}>SQL</span>
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-white font-semibold"
                            style={{ backgroundColor: previewAccent }}
                          >
                            <Play className="w-2.5 h-2.5 fill-current" />
                            <span>{t(draftLang, 'runQuery')}</span>
                          </span>
                        </div>
                        <div className="p-2 text-[10px] font-mono-tabular">
                          SELECT id, name, city FROM customers LIMIT 10;
                        </div>
                      </div>

                      <div
                        className="flex-1 rounded-lg border overflow-hidden text-[10px]"
                        style={{
                          backgroundColor: previewBgPanel,
                          borderColor: previewBorder,
                        }}
                      >
                        <div
                          className="grid grid-cols-3 px-2.5 py-1.5 border-b font-semibold"
                          style={{
                            backgroundColor: previewBgSubtle,
                            borderColor: previewBorder,
                            color: previewMuted,
                          }}
                        >
                          <span>id</span>
                          <span>name</span>
                          <span>city</span>
                        </div>
                        {[
                          ['101', 'Nadia Putri', 'Jakarta'],
                          ['102', 'Bima Pratama', 'Bandung'],
                          ['103', 'Raka Wijaya', 'Surabaya'],
                        ].map(([id, name, city]) => (
                          <div
                            key={id}
                            className={`grid grid-cols-3 px-2.5 border-b font-mono-tabular ${
                              isCompact ? 'py-1' : 'py-1.5'
                            }`}
                            style={{ borderColor: previewBorder }}
                          >
                            <span>{id}</span>
                            <span>{name}</span>
                            <span style={{ color: previewMuted }}>{city}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'language' && (
            <div className="max-w-xl space-y-5">
              <div className="space-y-2">
                <label
                  htmlFor="setting-lang-select"
                  className="text-sm font-semibold flex items-center gap-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Globe className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                  <span>{t(draftLang, 'langLabel')}</span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  {LANGUAGE_OPTIONS.map((opt) => {
                    const selected = draftLang === opt.code;
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        onClick={() => setDraftLang(opt.code)}
                        className="flex items-center justify-between px-4 py-3 rounded-lg border text-sm font-medium cursor-pointer"
                        style={{
                          backgroundColor: selected
                            ? 'var(--accent-soft)'
                            : 'var(--surface-subtle)',
                          borderColor: selected
                            ? 'var(--accent-primary)'
                            : 'var(--border-hairline)',
                          color: selected ? 'var(--accent-text)' : 'var(--text-primary)',
                        }}
                      >
                        <span>{opt.label}</span>
                        {selected && (
                          <Check className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="flex items-start gap-3 p-4 rounded-xl border text-xs leading-relaxed"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Info
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: 'var(--accent-primary)' }}
                />
                <span>{t(draftLang, 'configStep1Note')}</span>
              </div>
            </div>
          )}

          {activeTab === 'ai' && (
            <div className="max-w-2xl space-y-5">
              {/* Provider Selection */}
              <div className="space-y-2">
                <span
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Pilih Provider AI
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {(
                    [
                      {
                        id: 'gemini',
                        title: 'Google Gemini',
                        desc: 'Proxy server bawaan (rekomendasi)',
                      },
                      {
                        id: 'ollama',
                        title: 'Ollama Lokal',
                        desc: 'LLM offline di mesin lokal Anda',
                      },
                      {
                        id: 'openai_compat',
                        title: 'OpenAI-Compatible',
                        desc: 'vLLM / LM Studio / Proxy kustom',
                      },
                    ] as const
                  ).map((p) => {
                    const selected = draftAi.provider === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleProviderChange(p.id)}
                        className="p-3 rounded-lg border text-left space-y-1 cursor-pointer"
                        style={{
                          backgroundColor: selected
                            ? 'var(--accent-soft)'
                            : 'var(--surface-subtle)',
                          borderColor: selected
                            ? 'var(--accent-primary)'
                            : 'var(--border-hairline)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="text-xs font-bold"
                            style={{
                              color: selected ? 'var(--accent-text)' : 'var(--text-primary)',
                            }}
                          >
                            {p.title}
                          </span>
                          {selected && (
                            <Check
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                          )}
                        </div>
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {p.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Model & Endpoint */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="ai-model-field"
                    className="block text-xs font-semibold"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Model AI
                  </label>
                  {draftAi.provider === 'gemini' ? (
                    <select
                      id="ai-model-field"
                      value={draftAi.model}
                      onChange={(e) => setDraftAi({ ...draftAi, model: e.target.value })}
                      className="w-full px-3 py-2 text-xs font-medium rounded-lg border outline-none cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {GEMINI_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="space-y-1.5">
                      <input
                        id="ai-model-field"
                        type="text"
                        value={draftAi.model}
                        onChange={(e) => setDraftAi({ ...draftAi, model: e.target.value })}
                        placeholder="contoh: qwen2.5-coder"
                        className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <div className="flex flex-wrap gap-1">
                        {LOCAL_MODEL_SUGGESTIONS.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setDraftAi({ ...draftAi, model: m })}
                            className="px-2 py-0.5 rounded border text-[10px] font-mono-tabular hover:opacity-80 cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {draftAi.provider === 'gemini' ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-resp-lang"
                      className="block text-xs font-semibold"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Bahasa Jawaban AI
                    </label>
                    <select
                      id="ai-resp-lang"
                      value={draftAi.responseLanguage || 'auto'}
                      onChange={(e) =>
                        setDraftAi({
                          ...draftAi,
                          responseLanguage: e.target.value as AppLanguage | 'auto',
                        })
                      }
                      className="w-full px-3 py-2 text-xs font-medium rounded-lg border outline-none cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="auto">Ikuti Bahasa Antarmuka</option>
                      {LANGUAGE_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ai-baseurl-field"
                      className="block text-xs font-semibold"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Base URL Server
                    </label>
                    <input
                      id="ai-baseurl-field"
                      type="url"
                      value={draftAi.baseUrl || ''}
                      onChange={(e) => setDraftAi({ ...draftAi, baseUrl: e.target.value })}
                      placeholder="http://localhost:11434/v1"
                      className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Temperature */}
              <div className="space-y-2">
                <span
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Gaya Respons AI (Temperature)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 0.2, label: 'Presisi (0.2)', desc: 'Fokus sintaks akurat' },
                    { value: 0.5, label: 'Seimbang (0.5)', desc: 'Ideal untuk SQL & ERD' },
                    { value: 0.8, label: 'Kreatif (0.8)', desc: 'Eksplorasi ide proyek' },
                  ].map((opt) => {
                    const active = Math.abs(draftAi.temperature - opt.value) < 0.05;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setDraftAi({ ...draftAi, temperature: opt.value })}
                        className="p-2.5 rounded-lg border text-left cursor-pointer"
                        style={{
                          backgroundColor: active
                            ? 'var(--accent-soft)'
                            : 'var(--surface-subtle)',
                          borderColor: active
                            ? 'var(--accent-primary)'
                            : 'var(--border-hairline)',
                        }}
                      >
                        <div
                          className="text-xs font-semibold"
                          style={{ color: active ? 'var(--accent-text)' : 'var(--text-primary)' }}
                        >
                          {opt.label}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Security Notice (No client API key UI) */}
              <div
                className="flex items-start gap-3 p-3.5 rounded-xl border text-xs leading-relaxed"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                <ShieldCheck
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: 'var(--accent-primary)' }}
                />
                <span>
                  Seluruh permintaan AI diproses melalui proxy server. Kredensial API Gemini (
                  <code>GEMINI_API_KEY</code>) maupun provider kompatibel (
                  <code>AI_PROVIDER_API_KEY</code>) dikelola secara aman di environment/Secrets
                  server.
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-3.5 border-t flex items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border hover:opacity-80 cursor-pointer"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            Batal
          </button>

          <button
            type="button"
            onClick={handleApply}
            className="px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer"
            style={{ backgroundColor: previewAccent }}
          >
            {t(draftLang, 'configApply')} Setting
          </button>
        </div>
      </div>
    </div>
  );
};
