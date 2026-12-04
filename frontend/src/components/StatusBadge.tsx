import { AlertTriangle, CheckCircle2, Clock, OctagonAlert } from 'lucide-react';

interface StatusBadgeProps {
  tone: 'ok' | 'warn' | 'danger' | 'neutral';
  label: string;
}

export function StatusBadge({ tone, label }: StatusBadgeProps) {
  const cls =
    tone === 'ok'
      ? 'badge badge-ok'
      : tone === 'warn'
        ? 'badge badge-warn'
        : tone === 'danger'
          ? 'badge badge-danger'
          : 'badge';

  return (
    <span className={cls}>
      {tone === 'ok' && <CheckCircle2 size={13} aria-hidden="true" />}
      {tone === 'warn' && <AlertTriangle size={13} aria-hidden="true" />}
      {tone === 'danger' && <OctagonAlert size={13} aria-hidden="true" />}
      {tone === 'neutral' && <Clock size={13} aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
