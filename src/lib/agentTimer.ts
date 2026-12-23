import type { AgentToolStep } from '../types/agent';

/**
 * Formats an elapsed duration in milliseconds into a steady-width string
 * suited for tabular monospace counters (`0.0s` .. `59.9s`, then `1m 00s`).
 */
export function formatElapsedTime(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const totalTenths = Math.floor(safeMs / 100);
  if (totalTenths < 600) {
    return `${(totalTenths / 10).toFixed(1)}s`;
  }
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Derives a clear human-readable status message from currently running tool steps.
 */
export function getRunningStatusLabel(liveSteps: AgentToolStep[]): string {
  const activeStep = [...liveSteps].reverse().find((s) => s.status === 'running');
  if (!activeStep) {
    return 'Working on your workspace...';
  }
  switch (activeStep.name) {
    case 'write_file':
      return 'Writing workspace file...';
    case 'edit_file':
    case 'apply_edits':
      return 'Applying code edits...';
    case 'read_file':
    case 'read_file_range':
      return 'Inspecting files...';
    case 'search_text':
      return 'Searching codebase...';
    case 'build_project':
      return 'Building project...';
    case 'check_diagnostics':
      return 'Running diagnostics...';
    case 'inspect_browser':
      return 'Inspecting live preview...';
    case 'run_command':
      return 'Running shell command...';
    case 'web_search':
    case 'read_webpage':
      return 'Researching docs...';
    default:
      return `Running ${activeStep.name}...`;
  }
}
