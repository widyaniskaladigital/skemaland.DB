import React from 'react';
import { Check, Moon, Sun, X } from 'lucide-react';
import type { ThemeConfig, ThemePreset } from '../types/db';

interface ThemeCustomizerProps {
  isOpen: boolean;
  onClose: () => void;
  theme: ThemeConfig;
  onChangeTheme: (next: ThemeConfig) => void;
}

const PRESETS: {
  id: ThemePreset;
  name: string;
  desc: string;
  swatchLight: string;
  swatchDark: string;
}[] = [
  {
    id: 'anime',
    name: 'Anime Semangat',
    desc: 'Energi shonen merah-oranye menyala dengan kontras tinggi',
    swatchLight: '#dc2626',
    swatchDark: '#e11d48',
  },
  {
    id: 'indigo',
    name: 'Slate Indigo',
    desc: 'Netral bersih dengan aksen indigo presisi',
    swatchLight: '#4338ca',
    swatchDark: '#6366f1',
  },
  {
    id: 'emerald',
    name: 'Emerald Lab',
    desc: 'Nuansa hijau teal tenang untuk analisis lama',
    swatchLight: '#0f766e',
    swatchDark: '#14b8a6',
  },
  {
    id: 'amber',
    name: 'Amber Paper',
    desc: 'Kertas hangat dengan aksen oker kontras tinggi',
    swatchLight: '#b45309',
    swatchDark: '#f59e0b',
  },
  {
    id: 'cobalt',
    name: 'Cobalt Ink',
    desc: 'Tinta biru kobalt tajam bergaya konsol klasik',
    swatchLight: '#1d4ed8',
    swatchDark: '#3b82f6',
  },
];

export const ThemeCustomizer: React.FC<ThemeCustomizerProps> = ({
  isOpen,
  onClose,
  theme,
  onChangeTheme,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="theme-dialog-title"
    >
      <div
        className="w-full max-w-md rounded-xl border shadow-xl overflow-hidden"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-4 border-b"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <h2 id="theme-dialog-title" className="text-base font-semibold">
            Kustomisasi Tema Tampilan
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pengaturan tema"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Light / Dark Mode */}
          <div className="space-y-2">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              Mode Pencahayaan
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onChangeTheme({ ...theme, mode: 'light' })}
                className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border text-sm font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    theme.mode === 'light' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                  borderColor:
                    theme.mode === 'light' ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  color: theme.mode === 'light' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Sun className="w-4 h-4" />
                <span>Terang</span>
              </button>

              <button
                type="button"
                onClick={() => onChangeTheme({ ...theme, mode: 'dark' })}
                className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border text-sm font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    theme.mode === 'dark' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                  borderColor:
                    theme.mode === 'dark' ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  color: theme.mode === 'dark' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Moon className="w-4 h-4" />
                <span>Gelap</span>
              </button>
            </div>
          </div>

          {/* Accent & Surface Presets */}
          <div className="space-y-2">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              Palet Warna & Permukaan
            </span>
            <div className="space-y-2">
              {PRESETS.map((preset) => {
                const selected = theme.preset === preset.id;
                const swatch = theme.mode === 'dark' ? preset.swatchDark : preset.swatchLight;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChangeTheme({ ...theme, preset: preset.id })}
                    className="w-full flex items-center justify-between gap-3 p-3 rounded-lg border text-left transition-colors cursor-pointer"
                    style={{
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--surface-panel)',
                      borderColor: selected ? 'var(--accent-primary)' : 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-6 h-6 rounded-md shrink-0 border border-black/10"
                        style={{ backgroundColor: swatch }}
                      />
                      <div className="min-w-0">
                        <div
                          className="text-sm font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {preset.name}
                        </div>
                        <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                          {preset.desc}
                        </div>
                      </div>
                    </div>
                    {selected && (
                      <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div
          className="flex justify-end px-5 py-3.5 border-t"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          >
            Selesai
          </button>
        </div>
      </div>
    </div>
  );
};
