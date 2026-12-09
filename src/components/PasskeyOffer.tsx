import * as React from 'react';
import { Alert, Button, Snackbar } from '@mui/material';
import { useAppContext } from '../App';
import { addPasskey, dismissOffer, unlockName } from '../passkeys';

// Offered once after a Google or email-code sign-in, on a device that can make a passkey and
// when the account has none (App.tsx decides). "Not now" is remembered on this device; the bike
// menu's Passkeys dialog can always add one. A one-time question, so a green snackbar with the
// answers as its buttons (docs/STYLE_GUIDE.md).
export default function PasskeyOffer({ onDone }: { onDone: (added: boolean) => void }) {
  const { token } = useAppContext();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const add = async () => {
    setBusy(true);
    setError('');
    try {
      const added = await addPasskey(token);
      if (added) { onDone(true); return; }
    } catch (err: any) {
      setError(err?.message || "Couldn't add the passkey. Try again from the bike menu > Passkeys.");
    }
    setBusy(false);
  };

  return (
    <Snackbar open anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
      <Alert severity='info' color='success' variant='filled' icon={false} role='region' aria-label='Sign in faster next time'
        sx={{ maxWidth: 520, alignItems: 'center' }}
        action={
          <>
            <Button color='inherit' size='small' disabled={busy} onClick={() => { dismissOffer(); onDone(false); }}>Not now</Button>
            <Button color='inherit' size='small' disabled={busy} onClick={add} sx={{ fontWeight: 700 }}>Add a passkey</Button>
          </>
        }>
        <b>Sign in faster next time?</b> Add a passkey and use {unlockName()} instead of a code.
        {error && <div style={{ marginTop: 4 }}>{error}</div>}
      </Alert>
    </Snackbar>
  );
}
