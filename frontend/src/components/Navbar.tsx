import React, { useState, useRef, useEffect } from 'react';
import {
  Layers,
  Activity,
  Play,
  Pause,
  Square,
  Home,
  Save,
  ChevronDown,
  FileDown,
  UploadCloud,
  ShieldCheck,
  Printer,
  Box,
  Palette,
  HelpCircle,
  Terminal,
} from 'lucide-react';
import { LogoWordmark } from './brand/Logo';

export type ActiveTab = 'slicer' | 'preview' | 'device';
export type GcodeExportFormat = 'portable' | 'native' | 'prusa';

export interface NavbarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  printerState: string;
  simulator?: boolean;
  port?: string | null;
  temperatures: {
    tool0: { actual: number; target: number };
    bed: { actual: number; target: number };
  };
  job?: any;
  aiStatus?: any;
  activeModelName?: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onEmergencyStop: () => void;
  onLoadModel?: (filename: string) => void;
  onSlicePlate?: () => void;
  onSliceAll?: () => void;
  onExportGcode?: (format?: GcodeExportFormat) => void;
  onSendToPrinter?: (filename?: string) => void;
  onSaveProject?: () => void;
  onOpenSkinCustomizer?: () => void;
  onOpenHelp?: () => void;
  onOpenSerialMonitor?: () => void;
  serialErrorCount?: number;
  lastResponseMs?: number | null;
  onImportFiles?: (files: File[]) => void;
  isSlicing?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onTabChange,
  printerState,
  simulator = false,
  port = null,
  temperatures,
  aiStatus,
  activeModelName = null,
  onConnect,
  onDisconnect,
  onPause,
  onResume,
  onCancel,
  onEmergencyStop,
  onLoadModel,
  onSlicePlate,
  onSliceAll,
  onExportGcode,
  onSendToPrinter,
  onSaveProject,
  onOpenSkinCustomizer,
  onOpenHelp,
  onOpenSerialMonitor,
  serialErrorCount = 0,
  lastResponseMs = null,
  onImportFiles,
  isSlicing = false,
}) => {
  const isPrinting = printerState === 'PRINTING';
  const isPaused = printerState === 'PAUSED';
  const isOperational = printerState === 'OPERATIONAL';

  const [isFileMenuOpen, setIsFileMenuOpen] = useState<boolean>(false);
  const [isCalibMenuOpen, setIsCalibMenuOpen] = useState<boolean>(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState<boolean>(false);
  const [isSliceMenuOpen, setIsSliceMenuOpen] = useState<boolean>(false);
  const [exportAction, setExportAction] = useState<'export' | 'print'>('export');
  const [savedToast, setSavedToast] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleClickOutside = () => {
      setIsFileMenuOpen(false);
      setIsCalibMenuOpen(false);
      setIsExportMenuOpen(false);
      setIsSliceMenuOpen(false);
    };
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  const handleSave = () => {
    if (onSaveProject) {
      onSaveProject();
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0 && onImportFiles) {
      onImportFiles(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  const officialCalibrations = [
    { name: 'Calibration cube', model: 'OrcaCube_v2.stl', desc: 'Import a dimension and tolerance cube into SmartPrint' },
    { name: 'Overhang and detail test', model: 'calicat.stl', desc: 'Import the calibration cat into SmartPrint' },
  ];

  const recentModels = [
    { name: '3DBenchy.stl', desc: 'Official 3D Benchy Calibration Boat' },
    { name: 'OrcaCube_v2.stl', desc: 'OrcaSlicer Dimension & Tolerance Cube' },
    { name: 'Voron_Design_Cube_v7.stl', desc: 'Voron Design Benchmark Cube' },
    { name: 'calicat.stl', desc: 'Calibration Cat (Overhangs & Detail)' },
    { name: 'Stanford_Bunny.stl', desc: 'Curvature Benchmark Bunny' },
  ];

  const projectTitle = activeModelName
    ? activeModelName.replace(/\.(stl|3mf|obj|gcode)$/i, '')
    : 'Untitled';

  const portLabel = simulator
    ? 'Simulator (Virtual)'
    : port
    ? `Port: ${port}`
    : 'Port: Not connected';

  return (
    <div className="w-full select-none font-sans z-30">
      <input
        type="file"
        multiple
        ref={fileInputRef}
        accept=".stl,.3mf,.obj,.gcode,.gco,.g"
        onChange={handleFilePicked}
        className="hidden"
      />

      {/* =========================================================================
          ROW 1: Top Menu Bar (height: 30px, Fluent-Carbon canvas)
      ========================================================================= */}
      <div className="h-[30px] bg-fc-canvas text-fc-textSecondary border-b border-fc-borderSubtle px-3 flex items-center justify-between text-xs font-normal">
        {/* Left: Brand Wordmark + Menus & Quick Tools */}
        <div className="flex items-center space-x-1.5">
          <LogoWordmark size={18} className="mr-1.5" />

          <div className="h-3.5 w-[1px] bg-fc-borderSubtle mr-0.5" />

          {/* File Menu */}
          <div className="relative">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsFileMenuOpen(!isFileMenuOpen);
                setIsCalibMenuOpen(false);
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded-fc-btn hover:bg-fc-layer2 hover:text-fc-textPrimary transition-colors"
            >
              <span>File</span>
              <ChevronDown className="w-3 h-3 text-fc-textMuted" />
            </button>

            {isFileMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full left-0 mt-0.5 w-64 bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-2xl py-1 z-50 text-xs text-fc-textPrimary"
              >
                {onImportFiles && (
                  <>
                    <button
                      onClick={() => {
                        fileInputRef.current?.click();
                        setIsFileMenuOpen(false);
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                    >
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>Import 3MF / STL / OBJ...</span>
                    </button>
                    <button type="button" onClick={() => {
                      window.dispatchEvent(new CustomEvent('smartprint:open-gcode'));
                      setIsFileMenuOpen(false);
                    }} className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors">
                      <FileDown className="w-3.5 h-3.5" /><span>Open G-code...</span>
                    </button>
                    <div className="border-t border-fc-borderSubtle my-1" />
                  </>
                )}
                <div className="px-3 py-1 text-[10px] uppercase font-mono text-fc-textMuted">
                  Recent Handy Models
                </div>
                {recentModels.map((m) => (
                  <button
                    key={m.name}
                    onClick={() => {
                      if (onLoadModel) onLoadModel(m.name);
                      setIsFileMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-1 hover:bg-fc-accent hover:text-fc-accentFg flex items-center justify-between transition-colors ${
                      activeModelName === m.name ? 'text-fc-accentBright font-semibold' : ''
                    }`}
                  >
                    <span>{m.name}</span>
                    <span className="text-[10px] text-fc-textMuted font-mono">STL</span>
                  </button>
                ))}
                <div className="border-t border-fc-borderSubtle my-1" />
                <button
                  onClick={() => {
                    handleSave();
                    setIsFileMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save active plate project ({projectTitle}.3mf)</span>
                </button>
                <button
                  onClick={() => {
                    if (onExportGcode) onExportGcode();
                    setIsFileMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Export G-code File...</span>
                </button>
              </div>
            )}
          </div>

          {/* Save Icon */}
          <button
            onClick={handleSave}
            title="Save Project (Ctrl+S)"
            aria-label="Save active plate project (Ctrl+S)"
            className="p-1 rounded-fc-btn hover:bg-fc-layer2 hover:text-fc-textPrimary transition-colors text-fc-textMuted relative"
          >
            <Save className="w-3.5 h-3.5" />
            {savedToast && (
              <span className="absolute -bottom-5 left-0 bg-fc-accent text-fc-accentFg text-[9px] px-1 py-0.2 rounded-fc-btn shadow">
                Saved!
              </span>
            )}
          </button>

          <div className="h-3 w-[1px] bg-fc-borderSubtle mx-1" />

          {/* Calibration Dropdown */}
          <div className="relative">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsCalibMenuOpen(!isCalibMenuOpen);
                setIsFileMenuOpen(false);
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded-fc-btn hover:bg-fc-layer2 hover:text-fc-textPrimary transition-colors"
            >
              <span>Calibration</span>
              <ChevronDown className="w-3 h-3 text-fc-textMuted" />
            </button>

            {isCalibMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full left-0 mt-0.5 w-72 bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-2xl py-1 z-50 text-xs text-fc-textPrimary"
              >
                <div className="px-3 py-1 text-[10px] uppercase font-mono text-fc-accentBright font-bold border-b border-fc-borderSubtle">
                  Calibration Models
                </div>
                {officialCalibrations.map((c) => (
                  <button
                    key={c.name}
                    onClick={() => {
                      onLoadModel?.(c.model);
                      setIsCalibMenuOpen(false);
                    }}
                    className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg transition-colors border-b border-fc-borderSubtle last:border-none group"
                  >
                    <div className="font-medium text-fc-textPrimary group-hover:text-fc-accentFg">
                      {c.name}
                    </div>
                    <div className="text-[10px] text-fc-textMuted group-hover:text-fc-accentFg/80 leading-tight">
                      {c.desc}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Center: Active Project Title */}
        <div className="font-medium text-fc-textSecondary text-xs tracking-wide truncate max-w-[240px]">
          <span>{projectTitle}</span>
        </div>

        {/* Right: Marlin Telemetry & Hardware State Pill */}
        <div className="flex items-center space-x-2 text-[11px] fc-tabular">
          <div
            data-tour="nav-telemetry"
            title={`Printer Telemetry • ${portLabel}`}
            className="bg-fc-layer2 border border-fc-borderStrong px-2.5 py-0.5 rounded-fc-btn fc-tabular flex items-center space-x-2 text-fc-textSecondary"
          >
            <div>
              <span className="text-fc-textMuted mr-1 text-[10px]">NOZ</span>
              <span className="text-rose-400 font-bold">{temperatures.tool0.actual.toFixed(0)}</span>
              <span className="text-fc-textMuted text-[10px]">/{temperatures.tool0.target.toFixed(0)}°</span>
            </div>
            <span className="text-fc-borderStrong">|</span>
            <div>
              <span className="text-fc-textMuted mr-1 text-[10px]">BED</span>
              <span className="text-cyan-400 font-bold">{temperatures.bed.actual.toFixed(0)}</span>
              <span className="text-fc-textMuted text-[10px]">/{temperatures.bed.target.toFixed(0)}°</span>
            </div>
            <span className="text-fc-borderStrong">|</span>
            <div className="flex items-center gap-1 font-sans text-[11px]">
              <span
                className={`w-2 h-2 rounded-full ${
                  isPrinting
                    ? 'bg-fc-accent animate-pulse'
                    : isPaused
                    ? 'bg-fc-warning'
                    : isOperational
                    ? 'bg-fc-success'
                    : 'bg-fc-danger'
                }`}
              />
              <span className="text-fc-textPrimary uppercase text-[10px] font-semibold">
                {printerState}
              </span>
              {simulator && (
                <span
                  className="ml-1 px-1.5 py-0.2 rounded bg-fc-warning/20 border border-fc-warning/50 text-fc-warning text-[9px] font-bold tracking-wider uppercase"
                  title="Simulated printer telemetry active"
                >
                  SIMULATOR
                </span>
              )}
            </div>
          </div>

          {/* AI Supervisor Badge */}
          {aiStatus?.enabled && (
            <div
              className={`flex items-center gap-1 px-2 py-0.5 rounded-fc-btn border text-[10px] font-sans ${
                aiStatus.risk > 0.6
                  ? 'bg-rose-950/60 border-fc-danger text-fc-danger'
                  : 'bg-fc-accentSubtle border-fc-accentBorder text-fc-accentBright'
              }`}
              title={`Obico AI Supervisor: Risk ${Math.round((aiStatus.risk || 0) * 100)}%`}
            >
              <ShieldCheck
                className={`w-3 h-3 ${aiStatus.risk > 0.6 ? 'text-fc-danger' : 'text-fc-accentBright'}`}
              />
              <span>AI Guard</span>
            </div>
          )}

          {/* Live Serial Monitor Button */}
          <button
            type="button"
            data-tour="nav-serial"
            onClick={() => onOpenSerialMonitor?.()}
            title="Open Live Serial Monitor & Printer Diagnostics"
            className="flex items-center gap-1.5 px-2 py-0.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary transition-colors text-[11px] font-sans cursor-pointer"
          >
            <Terminal className="w-3 h-3 text-fc-accentBright" />
            <span>Serial</span>
            {typeof lastResponseMs === 'number' && Number.isFinite(lastResponseMs) && (
              <span className="px-1 py-0.2 rounded bg-fc-input border border-fc-borderSubtle text-emerald-400 text-[10px] fc-tabular">
                {lastResponseMs.toFixed(0)}ms
              </span>
            )}
            {(serialErrorCount || 0) > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-500/25 border border-rose-500/60 text-rose-300 text-[10px] font-bold fc-tabular">
                {serialErrorCount}
              </span>
            )}
          </button>

          {/* Help & Tutorials Button */}
          <button
            type="button"
            data-tour="nav-help"
            onClick={() => onOpenHelp?.()}
            title="Help & Tutorials"
            aria-label="Help & Tutorials"
            className="p-1 px-1.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary transition-colors flex items-center gap-1 cursor-pointer font-sans"
          >
            <HelpCircle className="w-3.5 h-3.5 text-fc-accentBright" />
          </button>

          {/* Skin / Theme Customizer Button */}
          <button
            type="button"
            data-tour="nav-skin"
            onClick={() => onOpenSkinCustomizer?.()}
            title="Customize Theme & Skin"
            aria-label="Customize Theme & Skin"
            className="p-1 px-1.5 rounded-fc-btn bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary transition-colors flex items-center gap-1 cursor-pointer font-sans"
          >
            <Palette className="w-3.5 h-3.5 text-fc-accentBright" />
          </button>

          {/* Connect / Disconnect */}
          {printerState === 'CLOSED' || printerState === 'DISCONNECTED' || printerState === 'ERROR' ? (
            <button
              type="button"
              data-tour="nav-connect"
              onClick={onConnect}
              className="bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg px-2 py-0.5 rounded-fc-btn font-sans text-[11px] font-medium transition-colors cursor-pointer"
            >
              Connect
            </button>
          ) : (
            <button
              type="button"
              data-tour="nav-connect"
              onClick={onDisconnect}
              disabled={printerState === 'CONNECTING'}
              className="bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary px-2 py-0.5 rounded-fc-btn font-sans text-[11px] transition-colors cursor-pointer"
            >
              {printerState === 'CONNECTING' ? 'Connecting…' : 'Disconnect'}
            </button>
          )}

          {/* M112 Emergency Stop */}
          <button
            type="button"
            data-tour="nav-estop"
            onClick={onEmergencyStop}
            className="bg-fc-danger hover:opacity-90 text-white px-2 py-0.5 rounded-fc-btn font-sans font-bold text-[10px] transition-opacity cursor-pointer"
            title="M112 Emergency Stop"
          >
            M112
          </button>
        </div>
      </div>

      {/* =========================================================================
          ROW 2: Action & Workspace Bar (height: 38px, Fluent-Carbon layer1)
      ========================================================================= */}
      <div className="h-[38px] bg-fc-layer1 text-fc-textPrimary border-b border-fc-borderSubtle px-3 flex items-center justify-between">
        {/* Left: Workspace Tabs */}
        <div className="flex items-center gap-1 h-full">
          {/* Home Icon */}
          <button
            onClick={() => onTabChange('slicer')}
            title="Home"
            className="h-[30px] px-2.5 rounded-fc-btn flex items-center justify-center text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer2 transition-colors"
          >
            <Home className="w-4 h-4" />
          </button>

          <div data-tour="nav-tabs" className="flex items-center gap-1">
            {/* Prepare (Slicer) Tab */}
            <button
              onClick={() => onTabChange('slicer')}
              data-active={activeTab === 'slicer' ? 'true' : 'false'}
              className={`h-[30px] px-3.5 rounded-fc-btn flex items-center gap-1.5 text-xs transition-colors ${
                activeTab === 'slicer'
                  ? 'bg-fc-accent text-fc-accentFg font-medium'
                  : 'text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer2'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              <span>Prepare</span>
            </button>

            {/* Preview Tab */}
            <button
              onClick={() => onTabChange('preview')}
              data-active={activeTab === 'preview' ? 'true' : 'false'}
              className={`h-[30px] px-3.5 rounded-fc-btn flex items-center gap-1.5 text-xs transition-colors ${
                activeTab === 'preview'
                  ? 'bg-fc-accent text-fc-accentFg font-medium'
                  : 'text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer2'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>

            {/* Device Tab */}
            <button
              onClick={() => onTabChange('device')}
              data-active={activeTab === 'device' ? 'true' : 'false'}
              className={`h-[30px] px-3.5 rounded-fc-btn flex items-center gap-1.5 text-xs transition-colors relative ${
                activeTab === 'device'
                  ? 'bg-fc-accent text-fc-accentFg font-medium'
                  : 'text-fc-textSecondary hover:text-fc-textPrimary hover:bg-fc-layer2'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Device</span>
              {isPrinting && (
                <span className="w-1.5 h-1.5 rounded-full bg-fc-accentBright animate-ping absolute top-1.5 right-1.5" />
              )}
            </button>
          </div>
        </div>

        {/* Right: Split Action Buttons */}
        <div className="flex items-center space-x-2">
          {/* Print Controls if printing */}
          {isPrinting && (
            <button
              onClick={onPause}
              className="flex items-center gap-1 bg-fc-warning hover:opacity-90 text-black px-2.5 py-1 rounded-fc-btn text-xs font-medium transition-opacity"
            >
              <Pause className="w-3 h-3" /> Pause
            </button>
          )}
          {isPaused && (
            <button
              onClick={onResume}
              className="flex items-center gap-1 bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg px-2.5 py-1 rounded-fc-btn text-xs font-medium transition-colors"
            >
              <Play className="w-3 h-3" /> Resume
            </button>
          )}
          {(isPrinting || isPaused) && (
            <button
              onClick={onCancel}
              className="flex items-center gap-1 bg-rose-600/20 hover:bg-fc-danger text-fc-danger hover:text-white border border-fc-danger px-2 py-1 rounded-fc-btn text-xs transition-colors"
            >
              <Square className="w-3 h-3" /> Stop
            </button>
          )}

          {/* Split Button 1: [ ⌄ | Slice plate ] */}
          <div data-tour="nav-slice" className="relative inline-flex rounded-fc-btn shadow-sm">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsSliceMenuOpen(!isSliceMenuOpen);
              }}
              disabled={isSlicing}
              className={`bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg px-2 py-1 rounded-l-fc-btn border-r border-black/20 text-xs flex items-center justify-center transition-colors cursor-pointer ${
                isSlicing ? 'opacity-60 cursor-not-allowed' : ''
              }`}
              title="Slice Options"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
            <button
              onClick={onSlicePlate}
              disabled={isSlicing}
              className={`bg-fc-accent hover:bg-fc-accentHover text-fc-accentFg px-3.5 py-1 rounded-r-fc-btn text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                isSlicing ? 'opacity-60 cursor-not-allowed' : ''
              }`}
              title="Slice plate with active preset"
            >
              {isSlicing ? (
                <>
                  <div className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                  <span>Slicing…</span>
                </>
              ) : (
                <>
                  <Layers className="w-3.5 h-3.5" />
                  <span>Slice plate</span>
                </>
              )}
            </button>

            {isSliceMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full right-0 mt-1 w-44 bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-2xl py-1 z-50 text-xs text-fc-textPrimary"
              >
                <button
                  onClick={() => {
                    if (onSliceAll) onSliceAll();
                    setIsSliceMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Slice all</span>
                </button>
                <button
                  onClick={() => {
                    if (onSlicePlate) onSlicePlate();
                    setIsSliceMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Slice plate</span>
                </button>
              </div>
            )}
          </div>

          {/* Split Button 2: [ ⌄ | Export G-code file / Print plate ] */}
          <div className="relative inline-flex rounded-fc-btn shadow-sm">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setIsExportMenuOpen(!isExportMenuOpen);
              }}
              className="bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textSecondary hover:text-fc-textPrimary px-2 py-1 rounded-l-fc-btn border-r-0 text-xs flex items-center justify-center transition-colors"
              title="Output Options"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
            <button
              onClick={() => {
                if (exportAction === 'print' && onSendToPrinter) onSendToPrinter();
                else if (onExportGcode) onExportGcode('portable');
              }}
              disabled={isSlicing}
              className="bg-fc-layer2 hover:bg-fc-layer3 border border-fc-borderStrong text-fc-textPrimary px-3.5 py-1 rounded-r-fc-btn text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              {exportAction === 'print' ? (
                <Printer className="w-3.5 h-3.5 text-fc-textSecondary" />
              ) : (
                <FileDown className="w-3.5 h-3.5 text-fc-textSecondary" />
              )}
              <span>{exportAction === 'print' ? 'Print plate' : 'Export G-code file'}</span>
            </button>

            {isExportMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full right-0 mt-1 w-60 bg-fc-layer2 border border-fc-borderStrong rounded-fc-card shadow-2xl py-1 z-50 text-xs text-fc-textPrimary"
              >
                <button
                  onClick={() => {
                    setExportAction('export');
                    if (onExportGcode) onExportGcode();
                    setIsExportMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5 shrink-0" />
                  <span>Export G-code file</span>
                </button>
                <button
                  disabled={isSlicing}
                  title="Download the unmodified original slicer file without added viewer metadata"
                  onClick={() => {
                    setExportAction('export');
                    onExportGcode?.('native');
                    setIsExportMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg disabled:opacity-40 flex items-center gap-2 transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5 shrink-0" />
                  <span>Export original G-code (raw)</span>
                </button>
                <button
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('smartprint:export-sliced-project'));
                    setIsExportMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <FileDown className="w-3.5 h-3.5 shrink-0" />
                  <span>Export plate sliced file (.3mf)</span>
                </button>
                <button
                  onClick={() => {
                    setExportAction('print');
                    if (onSendToPrinter) onSendToPrinter();
                    setIsExportMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <Printer className="w-3.5 h-3.5 shrink-0" />
                  <span>Print plate (Marlin)</span>
                </button>
                <button
                  onClick={() => {
                    if (onSendToPrinter) onSendToPrinter();
                    setIsExportMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-fc-accent hover:text-fc-accentFg flex items-center gap-2 transition-colors"
                >
                  <UploadCloud className="w-3.5 h-3.5 shrink-0" />
                  <span>Send to Printer</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
