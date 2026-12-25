import * as React from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { useAppContext } from '../../../App';
import { ApiError, errorText, post } from '../../../billing';

export interface IAppMenuProps {
    open: boolean;
    closeModal: Function;
}

const EMPTY = { brand: '', model: '' };

// Add a bike. Follows the dialog pattern in docs/STYLE_GUIDE.md.
export default function AddBikeModal({ open, closeModal }: IAppMenuProps) {
    const [newBike, setNewBike] = React.useState(EMPTY);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const { token, setLoading, refreshBikes, openUpgrade, sessionExpired } = useAppContext();
    const valid = newBike.brand.trim().length > 0 && newBike.model.trim().length > 0;

    const cancel = () => { setNewBike(EMPTY); setError(''); closeModal(); };

    const saveNewBike = async () => {
        if (!valid || busy) return;
        setBusy(true);
        setError('');
        try {
            await post('AddBike', { token, brand: newBike.brand.trim(), model: newBike.model.trim() });
            setNewBike(EMPTY);
            closeModal();
            setLoading(true);
            refreshBikes();
        } catch (err) {
            console.warn(err);
            const status = err instanceof ApiError ? err.status : 0;
            //free plan is full: offer Pro (the typed bike is kept for after upgrading)
            if (status === 403) { closeModal(); openUpgrade('limit'); }
            else {
                if (status === 401) sessionExpired();
                setError(errorText(err, "Your bike wasn't added. Check your connection and try again."));
            }
        }
        setBusy(false);
    };

    const submitOnEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') saveNewBike(); };

    return (
        <Dialog open={open} onClose={busy ? undefined : cancel} maxWidth='xs' fullWidth>
            <DialogTitle>Add a bike</DialogTitle>
            <DialogContent>
                <Typography variant='body2' sx={{ mb: 1, color: 'text.secondary' }}>
                    Add a steed to the stable!
                </Typography>
                <TextField autoFocus fullWidth autoComplete='off' id='bikeBrand' label='Brand' variant='standard'
                    slotProps={{ htmlInput: { maxLength: 255 } }} sx={{ mb: 1 }} value={newBike.brand} onKeyDown={submitOnEnter}
                    onChange={(e) => setNewBike((b) => ({ ...b, brand: e.target.value }))} />
                <TextField fullWidth autoComplete='off' id='bikeModel' label='Model' variant='standard'
                    slotProps={{ htmlInput: { maxLength: 255 } }} value={newBike.model} onKeyDown={submitOnEnter}
                    helperText={valid ? ' ' : 'Enter a brand and model to save'}
                    onChange={(e) => setNewBike((b) => ({ ...b, model: e.target.value }))} />
                {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
            </DialogContent>
            <DialogActions>
                <Button color='inherit' disabled={busy} onClick={cancel}>Cancel</Button>
                <Button variant='contained' disabled={!valid || busy} onClick={saveNewBike}>{busy ? 'Saving…' : 'Save'}</Button>
            </DialogActions>
        </Dialog>
    );
}
