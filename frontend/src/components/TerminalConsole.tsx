import React, { useState, useRef, useEffect } from 'react';
import { Terminal as TerminalIcon, Send } from 'lucide-react';

interface TerminalProps {
  logs: string[];
  onSendCommand: (cmd: string) => void;
}

export const TerminalConsole: React.FC<TerminalProps> = ({ logs, onSendCommand }) => {
  const [inputCmd, setInputCmd] = useState<string>('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputCmd.trim()) return;
    onSendCommand(inputCmd);
    setInputCmd('');
  };

  return (
    <div className="bg-dark-800 border border-dark-600 rounded-xl p-5 shadow-lg flex flex-col justify-between">
      <div className="pb-3 border-b border-dark-700 flex items-center justify-between">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <TerminalIcon className="w-5 h-5 text-cyan-400" /> Marlin G-Code Terminal
        </h2>
        <span className="text-xs text-gray-500 font-mono">Real-time Serial I/O</span>
      </div>

      {/* Terminal log output */}
      <div className="bg-black/90 rounded-lg p-3 my-4 h-48 overflow-y-auto font-mono text-[11px] leading-relaxed border border-dark-700 space-y-1">
        {logs.length === 0 ? (
          <div className="text-gray-600 italic">Terminal ready. Waiting for serial commands...</div>
        ) : (
          logs.map((line, i) => (
            <div
              key={i}
              className={
                line.startsWith('TX:')
                  ? 'text-cyan-400'
                  : line.startsWith('RX:')
                  ? 'text-emerald-400'
                  : line.includes('Error')
                  ? 'text-rose-400 font-bold'
                  : 'text-gray-300'
              }
            >
              {line}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Command input form */}
      <form onSubmit={handleSend} className="flex gap-2">
        <input
          type="text"
          value={inputCmd}
          onChange={(e) => setInputCmd(e.target.value)}
          placeholder="Send G-code command (e.g. G28, M105, M114)..."
          className="flex-1 bg-dark-900 border border-dark-700 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-cyan-400"
        />
        <button
          type="submit"
          className="bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-2 rounded-lg font-medium text-xs flex items-center gap-1.5 transition-all shadow-md shadow-cyan-950/40"
        >
          <Send className="w-3.5 h-3.5" /> Send
        </button>
      </form>
    </div>
  );
};
