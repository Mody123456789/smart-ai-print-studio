import React from 'react';
import { Cpu, Power, AlertTriangle, Play, Pause, Square, RefreshCw } from 'lucide-react';

interface HeaderProps {
  state: string;
  job: any;
  onConnect: () => void;
  onDisconnect: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onEmergencyStop: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  state,
  job,
  onConnect,
  onDisconnect,
  onPause,
  onResume,
  onCancel,
  onEmergencyStop,
}) => {
  const isOperational = state === 'OPERATIONAL';
  const isPrinting = state === 'PRINTING';
  const isPaused = state === 'PAUSED';

  return (
    <header className="bg-dark-800 border-b border-dark-600 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
      {/* Brand & Printer State */}
      <div className="flex items-center space-x-3">
        <div className="p-2 bg-gradient-to-tr from-cyan-600 to-blue-600 rounded-lg shadow-md shadow-cyan-900/30">
          <Cpu className="w-6 h-6 text-white" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            SmartPrint <span className="text-cyan-400">AI</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-dark-700 text-gray-400 border border-dark-600 font-mono">
              Marlin 2.x
            </span>
          </h1>
          <div className="flex items-center gap-2 text-xs">
            <span className={`w-2 h-2 rounded-full ${
              isPrinting ? 'bg-cyan-400 animate-pulse' :
              isPaused ? 'bg-amber-400' :
              isOperational ? 'bg-emerald-400' : 'bg-rose-500'
            }`} />
            <span className="font-semibold uppercase tracking-wider text-gray-300">{state}</span>
            {job?.filename && (
              <span className="text-gray-400">| File: <strong className="text-gray-200">{job.filename}</strong> ({job.completion}%)</span>
            )}
          </div>
        </div>
      </div>

      {/* Action Controls */}
      <div className="flex items-center gap-3">
        {state === 'CLOSED' ? (
          <button
            onClick={onConnect}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg font-medium text-sm transition-all shadow-lg shadow-emerald-950/40"
          >
            <Power className="w-4 h-4" /> Connect Printer
          </button>
        ) : (
          <button
            onClick={onDisconnect}
            className="flex items-center gap-1.5 bg-dark-700 hover:bg-dark-600 border border-dark-600 text-gray-300 px-3 py-2 rounded-lg text-sm transition-all"
          >
            <Power className="w-4 h-4 text-rose-400" /> Disconnect
          </button>
        )}

        {/* Print Lifecycle Controls */}
        {isPrinting && (
          <button
            onClick={onPause}
            className="flex items-center gap-2 bg-amber-600 hover:bg-amber-500 text-white px-4 py-2 rounded-lg font-medium text-sm transition-all shadow-md shadow-amber-950/40"
          >
            <Pause className="w-4 h-4" /> Pause Print
          </button>
        )}

        {isPaused && (
          <button
            onClick={onResume}
            className="flex items-center gap-2 bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-2 rounded-lg font-medium text-sm transition-all shadow-md shadow-cyan-950/40"
          >
            <Play className="w-4 h-4" /> Resume Print
          </button>
        )}

        {(isPrinting || isPaused) && (
          <button
            onClick={onCancel}
            className="flex items-center gap-1.5 bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/40 px-3 py-2 rounded-lg font-medium text-sm transition-all"
          >
            <Square className="w-4 h-4" /> Cancel
          </button>
        )}

        {/* Emergency Stop Button */}
        <button
          onClick={onEmergencyStop}
          className="flex items-center gap-2 bg-rose-700 hover:bg-rose-600 text-white px-4 py-2 rounded-lg font-bold text-sm tracking-wide transition-all shadow-lg shadow-rose-950/50 active:scale-95"
          title="Send M112 Emergency Kill Command"
        >
          <AlertTriangle className="w-4 h-4" /> M112 STOP
        </button>
      </div>
    </header>
  );
};
