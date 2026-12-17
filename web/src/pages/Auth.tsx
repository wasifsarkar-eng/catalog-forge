import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { post, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Field, Input } from '../components/ui';

function AuthLayout({ title, subtitle, children }: { title: string; subtitle: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-h-full flex items-center justify-center bg-subtle p-4">
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-2 mb-6 justify-center">
          <div className="size-8 rounded-lg bg-accent text-accent-fg flex items-center justify-center font-bold text-sm">CF</div>
          <span className="font-semibold">Catalog Forge</span>
        </div>
        <div className="rounded-lg border border-line bg-bg p-6 shadow-sm">
          <h1 className="text-base font-semibold">{title}</h1>
          <p className="text-fg-muted text-[13px] mt-1 mb-5">{subtitle}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { user, refresh } = useAuth();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to={params.get('next') || '/'} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/login', { email, password });
      await refresh();
      nav(params.get('next') || '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout title="Sign in" subtitle="Manage and submit your product catalogs.">
      <form onSubmit={submit} className="space-y-3">
        <Field label="Email">
          <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <div className="text-danger text-[13px]">{error}</div>}
        <Button type="submit" variant="primary" size="md" className="w-full" loading={busy}>
          Sign in
        </Button>
      </form>
      <p className="text-[13px] text-fg-muted mt-4 text-center">
        New client? <Link to="/register" className="text-accent font-medium">Create an account</Link>
      </p>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { user, refresh } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', organizationName: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/register', form);
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout title="Create your account" subtitle="Your company gets its own private workspace.">
      <form onSubmit={submit} className="space-y-3">
        <Field label="Your name">
          <Input required value={form.name} onChange={set('name')} autoComplete="name" autoFocus />
        </Field>
        <Field label="Company / store name">
          <Input required value={form.organizationName} onChange={set('organizationName')} autoComplete="organization" />
        </Field>
        <Field label="Work email">
          <Input type="email" required value={form.email} onChange={set('email')} autoComplete="email" />
        </Field>
        <Field label="Password" hint="At least 8 characters">
          <Input type="password" required minLength={8} value={form.password} onChange={set('password')} autoComplete="new-password" />
        </Field>
        {error && <div className="text-danger text-[13px]">{error}</div>}
        <Button type="submit" variant="primary" size="md" className="w-full" loading={busy}>
          Create account
        </Button>
      </form>
      <p className="text-[13px] text-fg-muted mt-4 text-center">
        Already have an account? <Link to="/login" className="text-accent font-medium">Sign in</Link>
      </p>
    </AuthLayout>
  );
}
