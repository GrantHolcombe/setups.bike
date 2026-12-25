import * as React from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, TextField, Typography,
} from '@mui/material';
import KeyIcon from '@mui/icons-material/KeyOutlined';
import { requestEmailCode, verifyEmailCode } from '../../signin';
import { autofillAvailable, passkeysSupported, signInWithPasskey } from '../../passkeys';
import CodeInput from './CodeInput';
import type { ISignupSource } from '../../signupSource';

// The API's passkey challenges last 5 minutes; the waiting autofill request gets a new one before that.
const AUTOFILL_REFRESH_MS = 4 * 60_000;

interface ISignInDialogProps {
  open: boolean;
  onClose: () => void;
  // starts Google sign-in; the app closes the dialog (onClose is only for cancelling)
  onGoogle: () => void;
  // email-code or passkey sign-in finished
  onSignedIn: (token: string, isNew: boolean, method: 'email' | 'passkey') => void;
  signupSource: ISignupSource;
}

const GoogleMark = () => (
  <svg width='18' height='18' viewBox='0 0 48 48' aria-hidden='true'>
    <path fill='#EA4335' d='M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z' />
    <path fill='#4285F4' d='M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z' />
    <path fill='#FBBC05' d='M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z' />
    <path fill='#34A853' d='M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z' />
  </svg>
);

// "Clip In": Continue with Google, a passkey, or a one-time code by email (cards "Sign-in 2" and
// "Sign-in with passkey"). Passkeys are offered two ways: the button opens the browser's passkey
// dialog, and the email field lists them in its autofill suggestions (conditional mediation),
// which waits in the background while the first step is showing.
// Follows the dialog pattern in docs/STYLE_GUIDE.md. Never says whether an address has an account.
export default function SignInDialog({ open, onClose, onGoogle, onSignedIn, signupSource }: ISignInDialogProps) {
  const [step, setStep] = React.useState<'start' | 'code'>('start');
  const [email, setEmail] = React.useState('');
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [resent, setResent] = React.useState(false);
  const [codeKey, setCodeKey] = React.useState(0);

  // The dialog stays mounted between openings (WhenOpened), so every opening starts clean,
  // including busy: a successful sign-in left it true, which disabled everything after a logout.
  React.useEffect(() => {
    if (open) { setStep('start'); setCode(''); setError(''); setResent(false); setBusy(false); }
  }, [open]);

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canPasskey = React.useMemo(() => passkeysSupported(), []);

  const passkeyDone = (token: string | null) => {
    if (!token) return false;
    setBusy(false);
    setEmail('');
    onSignedIn(token, false, 'passkey');
    return true;
  };
  const passkeyError = (err: any) =>
    setError(err?.message || "That passkey didn't work. Try again, or use Google or an email code.");

  // The email field's passkey suggestions: one waiting request while the first step shows.
  // Leaving the step (sending a code, closing) cancels it quietly. A new request (autofillRun)
  // replaces it after the button was used without signing in, after a picked passkey failed, and
  // before its challenge expires (once the page is visible, so a forgotten tab stays quiet).
  const autofill = React.useRef<AbortController | null>(null);
  const [autofillRun, setAutofillRun] = React.useState(0);
  React.useEffect(() => {
    if (!open || step !== 'start' || !canPasskey) return;
    const controller = new AbortController();
    autofill.current = controller;
    const { signal } = controller;
    const renew = () => { if (!signal.aborted) setAutofillRun((n) => n + 1); };
    (async () => {
      if (!(await autofillAvailable()) || signal.aborted) return;
      const timer = window.setTimeout(() => {
        if (document.visibilityState === 'visible') renew();
        else document.addEventListener('visibilitychange', renew, { once: true, signal });
      }, AUTOFILL_REFRESH_MS);
      signal.addEventListener('abort', () => window.clearTimeout(timer));
      try {
        passkeyDone(await signInWithPasskey({ conditional: true, signal: controller.signal }));
      } catch (err) {
        if (!signal.aborted) { passkeyError(err); renew(); }
      }
    })();
    return () => controller.abort();
    // passkeyDone and onSignedIn only matter once a passkey is picked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, canPasskey, autofillRun]);

  // The button: the browser can only run one passkey request at a time, so the autofill one
  // stops first.
  const passkeyButton = async () => {
    autofill.current?.abort();
    setBusy(true);
    setError('');
    try {
      if (passkeyDone(await signInWithPasskey())) return;
    } catch (err) {
      passkeyError(err);
    }
    setBusy(false);
    setAutofillRun((n) => n + 1);
  };

  const send = async (again = false) => {
    if (!validEmail) { setError('Enter a valid email address.'); return; }
    setBusy(true);
    setError('');
    try {
      await requestEmailCode(email.trim());
      setStep('code');
      setCode('');
      setCodeKey((k) => k + 1); // empties the boxes
      setResent(again);
    } catch (err: any) {
      setError(err?.message || 'Could not send the code. Please try again.');
    }
    setBusy(false);
  };

  const verify = async (entered = code) => {
    if (busy) return;
    const digits = entered.replace(/\D/g, '');
    if (digits.length !== 6) { setError('Enter the 6-digit code from the email.'); return; }
    setBusy(true);
    setError('');
    try {
      const { token, isNew } = await verifyEmailCode(email.trim(), digits, signupSource);
      // signed in: forget the address (a shared device shouldn't show it to the next person)
      setBusy(false);
      setEmail('');
      onSignedIn(token, isNew, 'email');
    } catch (err: any) {
      setError(err?.status === 401
        ? "That code didn't work. Check the latest email, or send a new code."
        : err?.message || 'Could not sign in. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth='xs' fullWidth>
      <DialogTitle>{step === 'start' ? 'Clip in' : 'Check your email'}</DialogTitle>
      <DialogContent>
        {step === 'start' ? (
          <>
            <Typography variant='body2' sx={{ mb: 2, color: 'text.secondary' }}>
              Sign in or create your free garage.
            </Typography>
            <Button fullWidth variant='outlined' color='inherit' startIcon={<GoogleMark />} disabled={busy}
              onClick={onGoogle} sx={{ textTransform: 'none', fontSize: '1rem' }}>
              Continue with Google
            </Button>
            {canPasskey && (
              <Button fullWidth variant='outlined' color='inherit' startIcon={<KeyIcon />} disabled={busy}
                onClick={passkeyButton} sx={{ textTransform: 'none', fontSize: '1rem', mt: 1.5 }}>
                Sign in with a passkey
              </Button>
            )}
            <Divider sx={{ my: 2, color: 'text.secondary', fontSize: '0.875rem' }}>or</Divider>
            <Box component='form' noValidate onSubmit={(e) => { e.preventDefault(); send(); }}>
              <TextField fullWidth label='Email' type='email' autoComplete={canPasskey ? 'email webauthn' : 'email'} value={email}
                onChange={(e) => setEmail(e.target.value)} disabled={busy} slotProps={{ htmlInput: { inputMode: 'email' } }} />
              <Button fullWidth type='submit' variant='contained' sx={{ mt: 2 }} disabled={busy}>
                Email me a code
              </Button>
            </Box>
            <Typography variant='caption' component='p' sx={{ mt: 2, color: 'text.secondary', '& a': { color: 'var(--gold-text)' } }}>
              No password needed: we'll email you a 6-digit code. By continuing you agree to
              the <a href='/terms.html'>Terms</a> and <a href='/privacy.html'>Privacy Policy</a>.
            </Typography>
          </>
        ) : (
          <Box component='form' noValidate onSubmit={(e) => { e.preventDefault(); verify(); }}>
            <Typography variant='body2' sx={{ mb: 2, color: 'text.secondary' }}>
              {resent ? 'We sent a new code to ' : 'We sent a 6-digit code to '}
              <strong>{email.trim()}</strong>. It works for 10 minutes.
            </Typography>
            {/* signs in as soon as the sixth digit is in (typed or pasted) */}
            <CodeInput key={codeKey} disabled={busy} onChange={setCode} onComplete={(c) => verify(c)} />
            <Button fullWidth type='submit' variant='contained' sx={{ mt: 2 }} disabled={busy}>
              Sign in
            </Button>
          </Box>
        )}
        {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        {step === 'code' && (
          <>
            <Button color='inherit' disabled={busy} onClick={() => { setStep('start'); setError(''); }}>Change email</Button>
            <Button disabled={busy} onClick={() => send(true)}>Send a new code</Button>
          </>
        )}
        {step === 'start' && <Button color='inherit' disabled={busy} onClick={onClose}>Cancel</Button>}
      </DialogActions>
    </Dialog>
  );
}
