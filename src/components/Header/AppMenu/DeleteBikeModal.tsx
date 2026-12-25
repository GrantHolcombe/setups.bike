import * as React from 'react';
import {
    Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormGroup, Typography,
} from '@mui/material';
import { Delete, DeleteOutlined } from '@mui/icons-material';
import { useAppContext, IBike } from '../../../App';
import { ApiError, errorText, post } from '../../../billing';

interface IDeleteBikesProps {
    open: boolean;
    closeModal: Function;
    bikeList?: IBike[];
}

// Retire (delete) bikes. Follows the dialog pattern in docs/STYLE_GUIDE.md.
export default function DeleteBikeModal({ open, closeModal, bikeList }: IDeleteBikesProps) {
    const [deleteList, setDeleteList] = React.useState<number[]>([]);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const { token, setLoading, refreshBikes, sessionExpired } = useAppContext();

    const handleClose = (): void => {
        setDeleteList([]);
        setError('');
        closeModal();
    };

    const toggle = (id: number) =>
        setDeleteList((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

    const deleteBike = async () => {
        setBusy(true);
        setError('');
        try {
            await post('DeleteBike', { token, deleteList });
            handleClose();
            setLoading(true);
            refreshBikes();
        } catch (err) {
            console.warn(err);
            if (err instanceof ApiError && err.status === 401) sessionExpired();
            setError(errorText(err, 'Nothing was removed. Check your connection and try again.'));
        }
        setBusy(false);
    };

    const n = deleteList.length;
    return (
        <Dialog open={open} onClose={busy ? undefined : handleClose} maxWidth='xs' fullWidth>
            <DialogTitle>Retire bikes</DialogTitle>
            <DialogContent>
                <Typography variant='body2' sx={{ mb: 1, color: 'text.secondary' }}>
                    All trail's end. Pick the bikes to remove. Their saved setups, ride notes and share
                    links are removed too, and this can't be undone.
                </Typography>
                <FormGroup>
                    {bikeList?.map((b) => {
                        const checked = deleteList.includes(b.bike_id);
                        return (
                            <FormControlLabel key={b.bike_id} label={`${b.brand} ${b.model}`}
                                sx={{ color: checked ? 'error.main' : 'inherit' }}
                                control={<Checkbox checked={checked} onChange={() => toggle(b.bike_id)}
                                    icon={<DeleteOutlined />} checkedIcon={<Delete />} color='error' />} />
                        );
                    })}
                </FormGroup>
                {error && <Alert severity='error' sx={{ mt: 2 }}>{error}</Alert>}
            </DialogContent>
            <DialogActions>
                <Button color='inherit' disabled={busy} onClick={handleClose}>Cancel</Button>
                <Button variant='contained' color='error' disabled={n === 0 || busy} onClick={deleteBike}>
                    {busy ? 'Removing…' : n > 1 ? `Remove ${n} bikes` : 'Remove bike'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
