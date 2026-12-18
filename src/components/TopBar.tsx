import React from 'react';
import { Menu, Server, Sparkles } from 'lucide-react';
import type { AppLanguage, DatabaseMode } from '../types/db';
import { t } from '../utils/i18n';

export type WorkspaceTab = 'query' | 'visualize' | 'schema';

interface TopBarProps {
  language: AppLanguage;
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  activeProjectName: string;
  activeDatabase?: string;
  activeMode: DatabaseMode;
  isLiveServer?: boolean;
  onOpenMobileSidebar: () => void;
  onOpenDbConnectionModal: () => void;
  onOpenAiCoBuilder: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  language,
  activeTab,
  onSelectTab,
  activeProjectName,
  activeDatabase,
  activeMode,
  isLiveServer = false,
  onOpenMobileSidebar,
  onOpenDbConnectionModal,
  onOpenAiCoBuilder,
}) => {
  const navItems: { id: WorkspaceTab; label: string }[] = [
    { id: 'query', label: t(language, 'navQuery') },
    { id: 'visualize', label: t(language, 'navVisualize') },
    { id: 'schema', label: t(language, 'navSchema') },
  ];

  const contextLabel = activeDatabase
    ? `${activeProjectName} / ${activeDatabase}`
    : activeProjectName;

  return (
    <header
      className="h-14 shrink-0 border-b flex items-center justify-between gap-3 sm:gap-6 px-3.5 sm:px-4 lg:px-6"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Zone 1: Brand wordmark + mobile menu + quick DB server trigger */}
      <div className="flex items-center gap-2.5 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          aria-label="Buka panel proyek dan skema"
          className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border transition-colors hover:opacity-80 cursor-pointer"
          style={{
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-primary)',
          }}
        >
          <Menu className="w-4 h-4" />
        </button>

        <span
          className="text-base sm:text-lg font-bold tracking-tight whitespace-nowrap shrink-0"
          style={{ color: 'var(--text-primary)' }}
        >
          SkemaLens
        </span>

        <button
          type="button"
          onClick={onOpenDbConnectionModal}
          title={contextLabel}
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition-colors hover:opacity-85 max-w-[250px] cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          {isLiveServer ? (
            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
          ) : (
            <Server className="w-3 h-3 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          )}
          <span className="truncate font-medium">{contextLabel}</span>
          <span
            className="font-mono-tabular text-[10px] shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            · {activeMode.toUpperCase()}
          </span>
        </button>
      </div>

      {/* Zone 2: Clean single-line navigation tabs */}
      <nav aria-label="Navigasi ruang kerja" className="hidden md:flex items-center gap-6">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className="relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              style={{
                color: isActive ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {item.label}
              {isActive && (
                <span
                  className="absolute bottom-0 left-0 right-0 h-0.5"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Primary action (+ compact mobile server icon) */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenDbConnectionModal}
          aria-label={t(language, 'serverConnections')}
          title={t(language, 'serverConnections')}
          className="sm:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
            color: isLiveServer ? '#10b981' : 'var(--text-secondary)',
          }}
        >
          <Server className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenAiCoBuilder}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-semibold text-white rounded-lg transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
          style={{ backgroundColor: 'var(--accent-primary)' }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{t(language, 'aiCoBuilder')}</span>
        </button>
      </div>
    </header>
  );
};

export const MobileTabStrip: React.FC<{
  language: AppLanguage;
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}> = ({ language, activeTab, onSelectTab }) => {
  const navItems: { id: WorkspaceTab; label: string }[] = [
    { id: 'query', label: t(language, 'navQuery') },
    { id: 'visualize', label: t(language, 'navVisualize') },
    { id: 'schema', label: t(language, 'navSchema') },
  ];

  return (
    <div
      className="md:hidden flex items-center justify-around gap-1 px-3 py-1.5 border-b"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {navItems.map((item) => {
        const isActive = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectTab(item.id)}
            className="flex-1 py-1.5 px-2 text-xs font-medium rounded-md whitespace-nowrap text-center transition-colors cursor-pointer"
            style={{
              backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
              color: isActive ? 'var(--accent-text)' : 'var(--text-secondary)',
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
};
