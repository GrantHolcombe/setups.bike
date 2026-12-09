import * as React from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Typography,
} from '@mui/material';
import EditIcon from '@mui/icons-material/EditOutlined';
import DeleteIcon from '@mui/icons-material/DeleteOutlined';
import KeyIcon from '@mui/icons-material/KeyOutlined';
import { useAppContext } from '../../../App';
import Spinner from '../../Spinner';
import { IPasskey, addPasskey, listPasskeys, removePasskey, renamePasskey } from '../../../passkeys';

export const MAX_PASSKEYS = 10; // the addUser Lambda's limit (passkeys.js)

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

// Bike menu > Passkeys: the account's passkeys (name, added, last used), rename, remove, and add
// one from this device. Follows the dialog pattern in docs/STYLE_GUIDE.md.
export default function PasskeysDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { token } = useAppContext();
  const [passkeys, setPasskeys] = React.useState<IPasskey[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [renaming, setRenaming] = React.useState<IPasskey | null>(null);
  const [removing, setRemoving] = React.useState<IPasskey | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setPasskeys(null); setError(''); setNotice('');
    listPasskeys(token).then(setPasskeys).catch((err) => {
      setPasskeys([]);
      setError(err?.message || "Couldn't load your passkeys.");
    });
  }, [open, token]);

  const add = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const added = await addPasskey(token);
      if (added) {
        setPasskeys((list) => [...(list || []), added]);
        setNotice('Passkey added. Next time, sign in with it instead of a code.');
      }
    } catch (err: any) {
      setError(err?.message || "Couldn't add the passkey.");
    }
    setBusy(false);
  };

  const full = (passkeys?.length || 0) >= MAX_PASSKEYS;

  return (
    <>
      <Dialog open={open && !renaming && !removing} onClose={busy ? undefined : onClose} maxWidth='sm' fullWidth>
        <DialogTitle>Passkeys</DialogTitle>
        <DialogContent>
          <Typography variant='body2' sx={{ mb: 2, color: 'text.secondary' }}>
            Sign in with Face ID, a fingerprint, your screen lock or a security key instead of an email
            code. Your face or fingerprint never leaves your device; we only keep the passkey's public key.
          </Typography>
          {passkeys === null ? <Spinner /> : passkeys.length > 0 && (
            <Box component='ul' aria-label='Your passkeys' sx={{ listStyle: 'none', p: 0, m: 0, mb: 2 }}>
              {passkeys.map((p) => (
                <Box component='li' key={p.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1, borderBottom: '1px solid var(--border)' }}>
                  <KeyIcon sx={{ color: 'text.secondary' }} />
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant='body1' sx={{ overflowWrap: 'anywhere' }}>{p.name}</Typography>
                    <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                      Added {day(p.createdAt)} · {p.lastUsedAt ? `last used ${day(p.lastUsedAt)}` : 'not used yet'}
                    </Typography>
                  </Box>
                  <IconButton aria-label={`Rename ${p.name}`} disabled={busy} onClick={() => setRenaming(p)}><EditIcon /></IconButton>
                  <IconButton aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => setRemoving(p)}><DeleteIcon /></IconButton>
                </Box>
              ))}
            </Box>
          )}
          {passkeys !== null && passkeys.length === 0 && !error && (
            <Typography variant='body2' sx={{ mb: 2 }}>No passkeys yet.</Typography>
          )}
          {full && (
            <Typography variant='caption' component='p' sx={{ color: 'text.secondary' }}>
              {MAX_PASSKEYS} passkeys is the most an account can have. Remove one to add another.
            </Typography>
          )}
          {notice && <Alert severity='success' color='success' sx={{ mt: 2 }}>{notice}</Alert>}
          {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button color='inherit' disabled={busy} onClick={onClose}>Done</Button>
          <Button variant='contained' disabled={busy || passkeys === null || full} onClick={add}>
            {busy ? 'Adding…' : 'Add a passkey'}
          </Button>
        </DialogActions>
      </Dialog>
      <RenameDialog passkey={renaming} onClose={() => setRenaming(null)}
        onSaved={(p) => { setPasskeys((list) => (list || []).map((x) => (x.id === p.id ? p : x))); setRenaming(null); }} />
      <RemoveDialog passkey={removing} onClose={() => setRemoving(null)}
        onRemoved={(id) => { setPasskeys((list) => (list || []).filter((x) => x.id !== id)); setRemoving(null); setNotice(''); }} />
    </>
  );
}

function RenameDialog({ passkey, onClose, onSaved }: { passkey: IPasskey | null; onClose: () => void; onSaved: (p: IPasskey) => void }) {
  const { token } = useAppContext();
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  React.useEffect(() => { if (passkey) { setName(passkey.name); setError(''); setBusy(false); } }, [passkey]);
  const valid = name.trim().length > 0;

  const save = async () => {
    if (!passkey || !valid) return;
    setBusy(true); setError('');
    try {
      onSaved(await renamePasskey(token, passkey.id, name.trim()));
    } catch (err: any) {
      setError(err?.message || "Couldn't rename it.");
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!passkey} onClose={busy ? undefined : onClose} maxWidth='xs' fullWidth>
      <DialogTitle>Rename passkey</DialogTitle>
      <DialogContent>
        <Box component='form' noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
          <TextField variant='standard' fullWidth autoFocus label='Name' value={name} disabled={busy}
            onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 60 } }}
            helperText={valid ? ' ' : 'Give it a name'} />
        </Box>
        {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button color='inherit' disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant='contained' disabled={!valid || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</Button>
      </DialogActions>
    </Dialog>
  );
}

function RemoveDialog({ passkey, onClose, onRemoved }: { passkey: IPasskey | null; onClose: () => void; onRemoved: (id: string) => void }) {
  const { token } = useAppContext();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  React.useEffect(() => { if (passkey) { setError(''); setBusy(false); } }, [passkey]);

  const remove = async () => {
    if (!passkey) return;
    setBusy(true); setError('');
    try {
      await removePasskey(token, passkey.id);
      onRemoved(passkey.id);
    } catch (err: any) {
      setError(err?.message || "Couldn't remove it.");
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!passkey} onClose={busy ? undefined : onClose} maxWidth='xs' fullWidth>
      <DialogTitle>Remove passkey?</DialogTitle>
      <DialogContent>
        <Typography variant='body2'>
          {passkey?.name} stops working for Setups.Bike. You can still sign in with Google or an email
          code. To clear it from the device too, remove it in the device's password settings.
        </Typography>
        {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button color='inherit' disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant='contained' color='error' disabled={busy} onClick={remove}>{busy ? 'Removing…' : 'Remove'}</Button>
      </DialogActions>
    </Dialog>
  );
}
