export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso).getTime();
  const s = Math.round((Date.now() - d) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function num(n: number | null | undefined): string {
  if (n === null || n === undefined) return '0';
  return n.toLocaleString();
}

export function plural(n: number, word: string, pluralWord?: string) {
  return `${n.toLocaleString()} ${n === 1 ? word : (pluralWord ?? word + 's')}`;
}

export const ACTION_LABELS: Record<string, string> = {
  'project.created': 'created the project',
  'project.updated': 'updated project settings',
  'project.duplicated': 'duplicated a project',
  'project.archived': 'archived the project',
  'project.assigned': 'changed reviewers',
  'media.uploaded': 'uploaded images',
  'workflow.submit': 'submitted the catalog for review',
  'workflow.withdraw': 'withdrew the submission',
  'workflow.start_review': 'started the review',
  'workflow.request_changes': 'requested changes',
  'workflow.reject': 'rejected the submission',
  'workflow.approve': 'approved the catalog',
  'workflow.reopen': 'reopened the catalog',
  'comment.comment': 'commented',
  'comment.correction': 'requested a correction',
  'comment.internal': 'added an internal note',
  'comment.resolved': 'resolved a comment',
  'export.requested': 'started an export',
  'export.completed': 'exported the catalog',
  'import.started': 'started an import',
  'import.completed': 'imported a file',
  'history.reverted': 'reverted changes',
  'snapshot.created': 'saved a version',
  'snapshot.restore_requested': 'restored a previous version',
  'template.created': 'saved a template',
  'auth.login': 'signed in',
  'auth.register': 'created an account',
};
