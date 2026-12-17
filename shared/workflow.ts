// Submission & approval state machine shared by API and UI.

export const PROJECT_STATUSES = [
  { value: 'draft', label: 'Draft', tone: 'gray' },
  { value: 'in_progress', label: 'In Progress', tone: 'blue' },
  { value: 'ready_for_review', label: 'Ready for Review', tone: 'teal' },
  { value: 'submitted', label: 'Submitted', tone: 'violet' },
  { value: 'under_review', label: 'Under Review', tone: 'amber' },
  { value: 'changes_requested', label: 'Changes Requested', tone: 'red' },
  { value: 'resubmitted', label: 'Resubmitted', tone: 'violet' },
  { value: 'approved', label: 'Approved', tone: 'green' },
  { value: 'exported', label: 'Exported', tone: 'green' },
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number]['value'];

export const STATUS_LABEL: Record<string, string> = Object.fromEntries(PROJECT_STATUSES.map((s) => [s.value, s.label]));
export const STATUS_TONE: Record<string, string> = Object.fromEntries(PROJECT_STATUSES.map((s) => [s.value, s.tone]));

/** Statuses in which clients may edit catalog data. Staff can always edit. */
export const CLIENT_EDITABLE: ProjectStatus[] = ['draft', 'in_progress', 'ready_for_review', 'changes_requested'];

export const PENDING_REVIEW: ProjectStatus[] = ['submitted', 'resubmitted', 'under_review'];

export type WorkflowAction = 'submit' | 'start_review' | 'request_changes' | 'approve' | 'reject' | 'reopen' | 'withdraw';

export interface Transition {
  action: WorkflowAction;
  label: string;
  from: ProjectStatus[];
  to: ProjectStatus | ((from: ProjectStatus) => ProjectStatus);
  actor: 'client' | 'staff';
  requiresNote?: boolean;
}

export const TRANSITIONS: Transition[] = [
  {
    action: 'submit',
    label: 'Submit for review',
    from: ['draft', 'in_progress', 'ready_for_review', 'changes_requested'],
    to: (from) => (from === 'changes_requested' ? 'resubmitted' : 'submitted'),
    actor: 'client',
  },
  { action: 'withdraw', label: 'Withdraw submission', from: ['submitted', 'resubmitted'], to: 'in_progress', actor: 'client' },
  { action: 'start_review', label: 'Start review', from: ['submitted', 'resubmitted'], to: 'under_review', actor: 'staff' },
  { action: 'request_changes', label: 'Request changes', from: ['submitted', 'resubmitted', 'under_review'], to: 'changes_requested', actor: 'staff', requiresNote: true },
  { action: 'reject', label: 'Reject', from: ['submitted', 'resubmitted', 'under_review'], to: 'changes_requested', actor: 'staff', requiresNote: true },
  { action: 'approve', label: 'Approve catalog', from: ['submitted', 'resubmitted', 'under_review'], to: 'approved', actor: 'staff' },
  { action: 'reopen', label: 'Reopen for editing', from: ['approved', 'exported'], to: 'in_progress', actor: 'staff' },
];

export function availableTransitions(status: string, isStaff: boolean, canEdit: boolean): Transition[] {
  return TRANSITIONS.filter((t) => {
    if (!t.from.includes(status as ProjectStatus)) return false;
    if (t.actor === 'staff') return isStaff;
    // Staff may also submit on behalf of a client
    return canEdit || isStaff;
  });
}

export function nextStatus(t: Transition, from: string): ProjectStatus {
  return typeof t.to === 'function' ? t.to(from as ProjectStatus) : t.to;
}
