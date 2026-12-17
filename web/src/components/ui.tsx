import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react';
import { STATUS_LABEL, STATUS_TONE } from '@shared/workflow';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

// ----------------------------------------------------------------- Button
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover border border-transparent',
  secondary: 'bg-bg text-fg border border-line-strong hover:bg-hover',
  ghost: 'bg-transparent text-fg-muted hover:bg-hover hover:text-fg border border-transparent',
  danger: 'bg-danger text-white hover:opacity-90 border border-transparent',
  subtle: 'bg-muted text-fg hover:bg-hover border border-transparent',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'xs' | 'sm' | 'md';
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'secondary', size = 'sm', loading, icon, className, children, disabled, ...rest }, ref) {
  const sz = size === 'xs' ? 'h-6 px-2 text-xs gap-1' : size === 'sm' ? 'h-7 px-2.5 text-[13px] gap-1.5' : 'h-9 px-3.5 text-sm gap-2';
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx('inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap select-none transition-colors disabled:opacity-50 disabled:pointer-events-none', sz, VARIANTS[variant], className)}
      {...rest}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
});

export function IconButton({ label, className, children, active, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cx('inline-flex items-center justify-center size-7 rounded-md text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-40 disabled:pointer-events-none', active && 'bg-accent-soft text-accent', className)}
      {...rest}
    >
      {children}
    </button>
  );
}

// ----------------------------------------------------------------- Inputs
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx('h-8 w-full rounded-md border border-line-strong bg-bg px-2.5 text-[13px] placeholder:text-fg-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-60', className)}
      {...rest}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cx('w-full rounded-md border border-line-strong bg-bg px-2.5 py-1.5 text-[13px] placeholder:text-fg-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20', className)}
      {...rest}
    />
  );
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cx('h-8 rounded-md border border-line-strong bg-bg px-2 text-[13px] focus:border-accent focus:outline-none', className)} {...rest}>
      {children}
    </select>
  );
});

export function Checkbox({ checked, onChange, label, disabled, className, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; className?: string; indeterminate?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <label className={cx('inline-flex items-center gap-2 select-none', disabled ? 'opacity-50' : 'cursor-pointer', className)}>
      <input ref={ref} type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label && <span>{label}</span>}
    </label>
  );
}

export function Field({ label, hint, children, error }: { label: ReactNode; hint?: ReactNode; children: ReactNode; error?: string | null }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      {children}
      {hint && !error && <span className="block text-xs text-fg-subtle">{hint}</span>}
      {error && <span className="block text-xs text-danger">{error}</span>}
    </label>
  );
}

// ----------------------------------------------------------------- Display
const TONES: Record<string, string> = {
  gray: 'bg-muted text-fg-muted',
  blue: 'bg-info-soft text-info',
  teal: 'bg-ok-soft text-ok',
  violet: 'bg-accent-soft text-accent',
  amber: 'bg-warn-soft text-warn',
  red: 'bg-danger-soft text-danger',
  green: 'bg-ok-soft text-ok',
};

export function Badge({ tone = 'gray', children, className }: { tone?: string; children: ReactNode; className?: string }) {
  return <span className={cx('inline-flex items-center gap-1 rounded px-1.5 h-5 text-[11px] font-medium whitespace-nowrap', TONES[tone] ?? TONES.gray, className)}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'gray'}>{STATUS_LABEL[status] ?? status}</Badge>;
}

export function Progress({ value, className, tone }: { value: number; className?: string; tone?: 'auto' | 'accent' }) {
  const v = Math.max(0, Math.min(100, value));
  const color = tone === 'accent' ? 'bg-accent' : v >= 100 ? 'bg-ok' : v >= 70 ? 'bg-accent' : v >= 40 ? 'bg-warn' : 'bg-danger';
  return (
    <div className={cx('h-1.5 w-full rounded-full bg-muted overflow-hidden', className)} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx('h-full rounded-full', color)} style={{ width: `${v}%` }} />
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-4 animate-spin text-fg-subtle', className)} />;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-6 gap-2">
      {icon && <div className="text-fg-subtle mb-1">{icon}</div>}
      <div className="font-medium text-fg">{title}</div>
      {children && <div className="text-fg-muted max-w-md text-[13px]">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Card({ children, className, title, actions }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={cx('rounded-lg border border-line bg-bg', className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 px-4 h-11 border-b border-line">
          <div className="font-medium text-[13px]">{title}</div>
          <div className="flex items-center gap-1">{actions}</div>
        </div>
      )}
      {children}
    </div>
  );
}

export function Stat({ label, value, hint, tone, onClick }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' | 'warn' | 'ok'; onClick?: () => void }) {
  const C = onClick ? 'button' : 'div';
  return (
    <C onClick={onClick} className={cx('text-left rounded-lg border border-line bg-bg px-4 py-3', onClick && 'hover:border-line-strong hover:bg-subtle')}>
      <div className="text-xs text-fg-muted">{label}</div>
      <div className={cx('text-xl font-semibold mt-0.5 tabular-nums', tone === 'danger' && 'text-danger', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</div>
      {hint && <div className="text-xs text-fg-subtle mt-0.5">{hint}</div>}
    </C>
  );
}

export function Tabs<T extends string>({ value, onChange, items, className }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode; count?: number }[]; className?: string }) {
  return (
    <div className={cx('flex items-center gap-1 border-b border-line', className)} role="tablist">
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cx('h-9 px-2.5 -mb-px border-b-2 text-[13px] whitespace-nowrap', value === it.value ? 'border-accent text-fg font-medium' : 'border-transparent text-fg-muted hover:text-fg')}
        >
          {it.label}
          {it.count !== undefined && <span className="ml-1.5 text-xs text-fg-subtle tabular-nums">{it.count.toLocaleString()}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <div className="inline-flex rounded-md border border-line-strong p-0.5 bg-subtle">
      {items.map((it) => (
        <button key={it.value} onClick={() => onChange(it.value)} className={cx('h-6 px-2 rounded text-xs', value === it.value ? 'bg-bg shadow-sm text-fg font-medium' : 'text-fg-muted hover:text-fg')}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

// ----------------------------------------------------------------- Modal
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 520,
  bodyClassName,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  bodyClassName?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-[8vh] overflow-y-auto" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" className="w-full rounded-lg border border-line bg-bg shadow-pop flex flex-col max-h-[86vh]" style={{ maxWidth: width }}>
        <div className="flex items-center justify-between px-4 h-12 border-b border-line shrink-0">
          <div className="font-semibold text-sm">{title}</div>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className={cx('p-4 overflow-y-auto', bodyClassName)}>{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-line shrink-0">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ----------------------------------------------------------------- Popover / Menu
export interface MenuItem {
  label?: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  divider?: boolean;
  checked?: boolean;
}

export function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <div className="min-w-48 py-1 rounded-md border border-line bg-bg shadow-pop text-[13px]" role="menu">
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="my-1 border-t border-line" />
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
            className={cx('w-full flex items-center gap-2 px-2.5 h-7 text-left hover:bg-hover disabled:opacity-40', it.danger && 'text-danger')}
          >
            <span className="w-4 flex justify-center text-fg-subtle">{it.checked !== undefined ? (it.checked ? '✓' : '') : it.icon}</span>
            <span className="flex-1">{it.label}</span>
            {it.shortcut && <span className="text-[11px] text-fg-subtle">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}

export function FloatingMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.min(x, window.innerWidth - r.width - 8), y: Math.min(y, window.innerHeight - r.height - 8) });
  }, [x, y]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="fixed z-[60]" style={{ left: pos.x, top: pos.y }}>
      <MenuList items={items} onClose={onClose} />
    </div>,
    document.body,
  );
}

export function Dropdown({ trigger, items, align = 'left' }: { trigger: (open: () => void) => ReactNode; items: MenuItem[] | (() => MenuItem[]); align?: 'left' | 'right' }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const open = () => {
    const r = anchor.current!.getBoundingClientRect();
    setAt({ x: align === 'right' ? r.right - 200 : r.left, y: r.bottom + 4 });
  };
  return (
    <>
      <span ref={anchor} className="inline-flex">
        {trigger(open)}
      </span>
      {at && <FloatingMenu x={at.x} y={at.y} items={typeof items === 'function' ? items() : items} onClose={() => setAt(null)} />}
    </>
  );
}

export function Popover({ trigger, children, align = 'left', width = 280 }: { trigger: (toggle: () => void, open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: number }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (at) return setAt(null);
    const r = anchor.current!.getBoundingClientRect();
    setAt({ x: Math.max(8, Math.min(align === 'right' ? r.right - width : r.left, window.innerWidth - width - 8)), y: r.bottom + 4 });
  };
  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => {
      if (panel.current?.contains(e.target as Node) || anchor.current?.contains(e.target as Node)) return;
      setAt(null);
    };
    window.addEventListener('mousedown', down, true);
    return () => window.removeEventListener('mousedown', down, true);
  }, [at]);
  return (
    <>
      <span ref={anchor} className="inline-flex">
        {trigger(toggle, !!at)}
      </span>
      {at &&
        createPortal(
          <div ref={panel} className="fixed z-[55] rounded-md border border-line bg-bg shadow-pop" style={{ left: at.x, top: at.y, width }}>
            {children(() => setAt(null))}
          </div>,
          document.body,
        )}
    </>
  );
}

// ----------------------------------------------------------------- Toasts & confirm
type ToastKind = 'success' | 'error' | 'info' | 'warning';
interface Toast {
  id: number;
  kind: ToastKind;
  message: ReactNode;
  action?: { label: string; onClick: () => void };
}
interface UiCtx {
  toast: (kind: ToastKind, message: ReactNode, action?: Toast['action']) => void;
  confirm: (opts: { title: string; message?: ReactNode; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  prompt: (opts: { title: string; label?: string; initial?: string; confirmLabel?: string; multiline?: boolean; placeholder?: string }) => Promise<string | null>;
}
const UiContext = createContext<UiCtx>(null as any);
export const useUi = () => useContext(UiContext);

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dialog, setDialog] = useState<null | { kind: 'confirm' | 'prompt'; opts: any; resolve: (v: any) => void }>(null);
  const [promptValue, setPromptValue] = useState('');
  const seq = useRef(0);
  const toast = useCallback((kind: ToastKind, message: ReactNode, action?: Toast['action']) => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-4), { id, kind, message, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 4500);
  }, []);
  const confirm = useCallback((opts: any) => new Promise<boolean>((resolve) => setDialog({ kind: 'confirm', opts, resolve })), []);
  const prompt = useCallback(
    (opts: any) =>
      new Promise<string | null>((resolve) => {
        setPromptValue(opts.initial ?? '');
        setDialog({ kind: 'prompt', opts, resolve });
      }),
    [],
  );
  const close = (v: any) => {
    dialog?.resolve(v);
    setDialog(null);
  };
  const icons = { success: <CheckCircle2 className="size-4 text-ok" />, error: <XCircle className="size-4 text-danger" />, info: <Info className="size-4 text-info" />, warning: <AlertTriangle className="size-4 text-warn" /> };
  return (
    <UiContext.Provider value={{ toast, confirm, prompt }}>
      {children}
      {createPortal(
        <div className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2 w-[360px] max-w-[calc(100vw-2rem)]" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="flex items-start gap-2.5 rounded-md border border-line bg-bg px-3 py-2.5 shadow-pop text-[13px]">
              <span className="mt-0.5">{icons[t.kind]}</span>
              <div className="flex-1 min-w-0 break-words">{t.message}</div>
              {t.action && (
                <button className="text-accent font-medium text-xs mt-0.5" onClick={t.action.onClick}>
                  {t.action.label}
                </button>
              )}
              <button className="text-fg-subtle hover:text-fg" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} aria-label="Dismiss">
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
      <Modal
        open={!!dialog}
        onClose={() => close(dialog?.kind === 'confirm' ? false : null)}
        title={dialog?.opts.title}
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(dialog?.kind === 'confirm' ? false : null)}>
              Cancel
            </Button>
            <Button variant={dialog?.opts.danger ? 'danger' : 'primary'} onClick={() => close(dialog?.kind === 'confirm' ? true : promptValue)} autoFocus={dialog?.kind === 'confirm'}>
              {dialog?.opts.confirmLabel ?? 'Confirm'}
            </Button>
          </>
        }
      >
        {dialog?.kind === 'confirm' && <div className="text-fg-muted">{dialog.opts.message}</div>}
        {dialog?.kind === 'prompt' && (
          <Field label={dialog.opts.label ?? ''}>
            {dialog.opts.multiline ? (
              <Textarea autoFocus rows={4} value={promptValue} placeholder={dialog.opts.placeholder} onChange={(e) => setPromptValue(e.target.value)} />
            ) : (
              <Input autoFocus value={promptValue} placeholder={dialog.opts.placeholder} onChange={(e) => setPromptValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && close(promptValue)} />
            )}
          </Field>
        )}
      </Modal>
    </UiContext.Provider>
  );
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex items-center h-5 px-1.5 rounded border border-line-strong bg-subtle text-[11px] font-mono text-fg-muted">{children}</kbd>;
}
