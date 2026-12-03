import React from 'react';
import {AlertTriangle, CheckCircle2, Crosshair, RefreshCw} from 'lucide-react';
import type {FindingDisplayStatus, FindingLocation, FindingReport} from '../types/printFindings';

interface Props {
  report: FindingReport | null;
  status?: FindingDisplayStatus;
  busy?: boolean;
  disabled?: boolean;
  onCheck?: () => void;
  onLocate?: (location: FindingLocation) => void;
  title?: string;
}

const metric = (value: number | string) => typeof value === 'number'
  ? (Number.isFinite(value) ? Number(value.toFixed(3)).toLocaleString() : 'Unknown') : String(value);
const measurementRows = (items: Array<{name: string; value: number | string; unit: string}>) => <dl className="mt-1 text-[11px] text-fc-textMuted space-y-0.5">
  {items.map((item, index) => <div key={index} className="flex gap-1 flex-wrap"><dt>{item.name.replace(/_/g, ' ')}:</dt><dd className="fc-tabular">{metric(item.value)} {item.unit}</dd></div>)}
</dl>;
const importantMeasurements = (items: Array<{name: string; value: number | string; unit: string}>) => {
  const priority = ['height', 'narrow_contact_extent', 'contact_area_estimate', 'unsupported_model_length', 'maximum_bridge_path_length'];
  return items.filter(item => item.name !== 'method' && item.name !== 'evidence_scope').map((item, index) => ({item, index}))
    .sort((a, b) => {
      const rank = (name: string) => priority.includes(name) ? priority.indexOf(name) : priority.length;
      return rank(a.item.name) - rank(b.item.name) || a.index - b.index;
    }).slice(0, 3).map(entry => entry.item);
};

export const PrintWarningsPanel: React.FC<Props> = ({report, status = report?.status || 'unknown', busy = false,
  disabled = false, onCheck, onLocate, title = 'Print stability'}) => {
  const count = report?.findings.length || 0;
  const label = busy ? 'Checking…' : status === 'stale' ? 'Stale · recheck' : status === 'unknown' ? 'Not checked / unavailable'
    : status === 'error' ? 'Check failed' : count ? `${count} finding${count === 1 ? '' : 's'}` : 'No findings';
  return <section aria-label={title} data-testid="print-warnings-panel" data-status={busy ? 'checking' : status}
    className="rounded-fc-card border border-fc-borderStrong bg-fc-layer1 text-fc-textPrimary text-xs overflow-hidden">
    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-fc-borderSubtle">
      <div className="flex items-center gap-2 min-w-0">
        {status === 'ready' && !count ? <CheckCircle2 className="h-4 w-4 text-fc-textSecondary shrink-0" /> : <AlertTriangle className="h-4 w-4 text-fc-warning shrink-0" />}
        <span className="font-semibold">{title}</span>
      </div>
      {onCheck && <button type="button" onClick={onCheck} disabled={disabled || busy}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-fc-btn border border-fc-borderStrong hover:bg-fc-layer2 disabled:opacity-40 shrink-0">
        <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />{busy ? 'Checking…' : report ? 'Recheck' : 'Check print stability'}
      </button>}
    </div>
    <div className="px-3 py-2 space-y-2">
      <p className={`font-medium ${status === 'stale' || status === 'error' ? 'text-fc-warning' : 'text-fc-textSecondary'}`} role="status">{label}</p>
      {status === 'stale' && <p className="text-fc-textMuted">Placement, plate, material or settings changed. These findings describe the previous check.</p>}
      {status !== 'stale' && report?.reasons.map((reason, index) => <p key={index} className="text-fc-textMuted break-words">{reason}</p>)}
      {!report && <p className="text-fc-textMuted">Check the actual plate placement for thin upright parts, bed contact and overhangs.</p>}
      {report && status === 'ready' && <p className="text-[11px] text-fc-textMuted">
        Checked: {[report.coverage.geometry && 'geometry', report.coverage.toolpath && 'toolpaths'].filter(Boolean).join(' + ') || 'no available evidence'}.
        {!count && ' No issues were found by the available checks; this is not a print-success guarantee.'}
      </p>}
      {!!count && <div className="max-h-[min(45vh,360px)] overflow-y-auto space-y-2 pr-1" data-testid="print-warning-list">
        {report!.findings.map(finding => <article key={finding.id} data-finding-code={finding.code}
          data-object-id={finding.object_id || ''} data-component-id={finding.component_id || ''}
          className={`border-l-2 pl-2 py-1 ${finding.severity === 'error' ? 'border-fc-danger' : finding.severity === 'warning' ? 'border-fc-warning' : 'border-fc-borderStrong'} ${status === 'stale' ? 'opacity-60' : ''}`}>
          <div className="flex items-start gap-2 justify-between">
            <p className="font-semibold leading-4">{finding.title}</p>
            <span className="text-[10px] uppercase text-fc-textMuted shrink-0">{finding.severity}</span>
          </div>
          <p className="text-[10px] text-fc-textMuted mt-0.5">{finding.source === 'geometry' ? 'Geometry' : 'Toolpath'}{finding.object_name ? ` · ${finding.object_name}` : ' · Plate'}{finding.component_id ? ` · ${finding.component_id}` : ''}</p>
          <p className="text-fc-textSecondary mt-1 leading-4 break-words">{finding.explanation}</p>
          {!!finding.evidence.length && measurementRows(importantMeasurements(finding.evidence))}
          {finding.evidence.length > 3 && <details className="text-[11px] text-fc-textMuted mt-1">
            <summary className="cursor-pointer hover:text-fc-textSecondary">All measurements ({finding.evidence.length})</summary>
            {measurementRows(finding.evidence)}
          </details>}
          {finding.affected_layers && <p className="text-[11px] text-fc-textMuted">Layers {finding.affected_layers.start}–{finding.affected_layers.end}</p>}
          <p className="mt-1 text-fc-textSecondary leading-4">{finding.suggested_action}</p>
          {onLocate && (finding.object_id || finding.bounds || finding.affected_layers) && <button type="button"
            disabled={disabled || busy || status === 'stale' || status === 'error'}
            onClick={() => onLocate({plateId: report!.plate_id, objectId: finding.object_id, bounds: finding.bounds,
              layer: finding.affected_layers?.start, sourceLine: finding.source_line})}
            className="mt-1.5 inline-flex items-center gap-1 text-fc-accentBright hover:underline disabled:opacity-40 disabled:no-underline"
            aria-label={`Locate ${finding.object_name || finding.title}`}><Crosshair className="h-3 w-3" />{finding.affected_layers ? 'Show affected layer' : 'Locate component'}</button>}
        </article>)}
      </div>}
    </div>
  </section>;
};
