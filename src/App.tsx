import React, { useRef, useState, useEffect, useContext, createContext } from 'react';
import { useGoogleLogin, useGoogleOAuth, googleLogout } from '@react-oauth/google';
import { jwtDecode } from 'jwt-decode';
import './App.css';
import BikeCard from './components/BikeCard/BikeCard';
import Header from './components/Header/Header';
import { Alert, Button, Snackbar } from '@mui/material';
import type { UpgradeReason } from './components/Billing/UpgradeDialog';
import { ApiError, IAccount, getAccount, openBillingPortal, post } from './billing';
import { IBikeSetup, listSetups } from './setups';
import { IShare, SHARE_PARAM, copyShare, listShares } from './shares';
import { LoadingOverlay } from './components/Spinner';
import { EmailPrompt, LazyPart, NameDialog, PasskeyOffer, SharedSetupView, SignInDialog, UpgradeDialog, WhenOpened, preloadParts } from './lazy';
import { deviceCanMakePasskeys, listPasskeys, offerDismissed, passkeysSupported } from './passkeys';
import { profileFromToken } from './signin';
import { applyUpdate, useUpdateAvailable } from './pwa';
import { readSignupSource } from './signupSource';
import { listenForSignIn, syncLanding, takeSignInParam } from './landing';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';

export interface IUser {
  credentialStr: string;
}

export interface IBike {
  bike_id: number,
  app_user_id: number,
  brand: string,
  model: string,
  front_tire: number,
  rear_tire: number,
  front_sus_pressure: number,
  rear_sus_pressure: number,
  front_sus_comp_1: number,
  front_sus_comp_2: number,
  front_sus_comp_count: number,
  front_sus_rebound_1: number,
  front_sus_rebound_2: number,
  front_sus_rebound_count: number,
  front_tokens: number,
  rear_sus_comp_1: number,
  rear_sus_comp_2: number,
  rear_sus_comp_count: number,
  rear_sus_rebound_1: number,
  rear_sus_rebound_2: number,
  rear_sus_rebound_count: number,
  rear_tokens: number,
  garage_order: number,
  //Pro: the saved setup last applied or saved on this bike
  active_setup_id?: number | null
}

export interface IProfile {
    "id": string,
    "email": string,
    "verified_email": boolean,
    "name": string,
    "given_name": string,
    "family_name": string,
    "picture": string,
    "hd": string
}

export interface IJWT {
  "app_user_id": number,
  "first_name": string,
  "last_name": string,
  "email_address": string
}


//light or dark, following the browser/system setting (matches the CSS tokens in landing/landing.css)
const makeTheme = (mode: 'light' | 'dark') => createTheme({
  palette: {
    mode,
    ...(mode === 'dark' && { background: { default: '#121212', paper: '#1e1e1e' } }),
    primary: {
      main: '#daa530',
      // dark text on gold fills (7.6:1); white on gold was 2.2:1
      contrastText: '#1c1c1c',
    },
    secondary: {
      main: '#FF0000',
    },
  },
  components: {
    // Dropdown menus don't lock page scrolling. MUI's lock sets overflow: hidden on the page,
    // which made iPhone Safari jump to the top while a menu was open. Dialogs keep their lock.
    MuiPopover: { defaultProps: { disableScrollLock: true } },
    MuiMenu: { defaultProps: { disableScrollLock: true } },
    // Gold used as text or an outline follows --gold-text (deeper in light mode, bright in dark)
    MuiButton: {
      styleOverrides: {
        root: ({ ownerState }) => ({
          ...(ownerState.color === 'primary' && ownerState.variant !== 'contained' && {
            color: 'var(--gold-text)',
          }),
          ...(ownerState.color === 'primary' && ownerState.variant === 'outlined' && {
            borderColor: 'var(--gold-text)',
          }),
        }),
      },
    },
    MuiChip: {
      styleOverrides: {
        root: ({ ownerState }) => ({
          ...(ownerState.color === 'primary' && ownerState.variant === 'outlined' && {
            color: 'var(--gold-text)',
            borderColor: 'var(--gold-text)',
          }),
        }),
      },
    },
    // focused text fields: label and underline
    MuiInputLabel: {
      styleOverrides: { root: { '&.Mui-focused': { color: 'var(--gold-text)' } } },
    },
    MuiInput: {
      styleOverrides: { underline: { '&:after': { borderBottomColor: 'var(--gold-text)' } } },
    },
    MuiOutlinedInput: {
      styleOverrides: { root: { '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold-text)' } } },
    },
  },
});

export type AppContent = {
  loading: boolean
  setLoading:(b:boolean) => void
  token: string
  refreshBikes: () => void
  //when the garage on screen was asked for: anything saved after that may be missing from it
  bikesAsOf?: number
  account?: IAccount
  refreshAccount: () => Promise<IAccount | undefined>
  openUpgrade: (reason?: UpgradeReason) => void
  manageBilling: () => void
  setups: IBikeSetup[]
  refreshSetups: () => Promise<void>
  //Pro 2.3: the user's own shared links
  shares: IShare[]
  refreshShares: () => Promise<void>
  //the API refused the token: ask to sign in again, keeping what's on screen
  sessionExpired: () => void
}
export const AppContext = createContext<AppContent>({
  loading: true,
  setLoading: () => { },
  token: "",
  refreshBikes: () =>{},
  refreshAccount: async () => undefined,
  openUpgrade: () => {},
  manageBilling: () => {},
  setups: [],
  refreshSetups: async () => {},
  shares: [],
  refreshShares: async () => {},
  sessionExpired: () => {}
})
export const useAppContext = () => useContext(AppContext)

//the longest the first garage load waits for the account details
const ACCOUNT_WAIT_MS = 3000;

//signed-in session kept across page reloads, until the app token expires
const SESSION_KEY = 'setupsBikeSession';
interface ISession {
  token: string,
  profile: IProfile
}

const loadSession = (): ISession | null => {
  try {
    const session: ISession = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!session?.token || !session.profile) return null;
    const { exp } = jwtDecode<{ exp?: number }>(session.token);
    //treat tokens that expire within a minute as already expired
    if (!exp || exp * 1000 < Date.now() + 60_000) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

const saveSession = (session: ISession | null) => {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    //storage blocked (private mode etc.): the session just won't survive a reload
  }
}

const savedSession = loadSession();

//Stripe sends people back with ?checkout=success|cancel or ?portal=return; read it once and
//tidy the address bar so a reload doesn't repeat the message
const returnedFrom = (() => {
  const params = new URLSearchParams(window.location.search);
  const checkout = params.get('checkout');
  const portal = params.get('portal');
  if (checkout || portal) window.history.replaceState(null, '', window.location.pathname);
  return { checkout, portal };
})();

//a shared setup link: setups.bike/?s=<id>
const initialShareId = new URLSearchParams(window.location.search).get(SHARE_PARAM);

//first-touch sign-up source from this visit's link (memory only; see src/signupSource.ts)
const signupSource = readSignupSource(window.location.search, SHARE_PARAM);

//?signin: a landing-page Clip In link followed before the app ran; open sign-in once loaded
const signInRequested = takeSignInParam();

function App() {
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)', { noSsr: true });
  const theme = React.useMemo(() => makeTheme(prefersDark ? 'dark' : 'light'), [prefersDark]);
  const [user, setUser] = useState<IUser>();
  const [profile, setProfile] = useState<IProfile | undefined>(savedSession?.profile);
  const [isAauthenticated, setIsAuthenticated] = useState<boolean>(!!savedSession);
  const [jwt, setJwt] = useState<string>(savedSession?.token || "");
  const [bikes, setBikes] = useState<Array<IBike>>();
  const [bikesAsOf, setBikesAsOf] = useState(0);
  //a saved session starts loading its garage right away
  const [isLoading, setIsLoading] = useState<boolean>(!!savedSession);
  const [addBikeOpen, setAddBikeOpen] = useState<boolean>(false);
  const [account, setAccount] = useState<IAccount>();
  //the one-time "news by email?" prompt was answered this visit (hides it right away)
  const [emailPromptDone, setEmailPromptDone] = useState(false);
  //the one-time passkey offer: 'check' after a Google or email-code sign-in, 'show' while it's up
  const [passkeyOffer, setPasskeyOffer] = useState<'no' | 'check' | 'show'>('no');
  //"Clip In": Google or an emailed code
  const [signInOpen, setSignInOpen] = useState(signInRequested && !savedSession);
  //new email sign-ups have no name; asked once per visit until they give one
  const [nameSkipped, setNameSkipped] = useState(false);
  const [upgrade, setUpgrade] = useState<{ open: boolean, reason: UpgradeReason }>({ open: false, reason: 'menu' });
  const updateReady = useUpdateAvailable();
  const [offline, setOffline] = useState<boolean>(!navigator.onLine);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const [notice, setNotice] = useState<{ severity: 'success' | 'info' | 'error', text: string, retry?: () => void } | null>(null);

  const [setups, setSetups] = useState<IBikeSetup[]>([]);
  const [shares, setShares] = useState<IShare[]>([]);
  const [sharedId, setSharedId] = useState<string | null>(initialShareId);
  const [pendingCopy, setPendingCopy] = useState<boolean>(false);
  const [copying, setCopying] = useState<boolean>(false);
  const [copyError, setCopyError] = useState<string>('');

  //Pro 2.3: the user's shared links (kept after Pro lapses so they can still be removed)
  const refreshShares = async (): Promise<void> => {
    if (!jwt) return;
    try {
      setShares(await listShares(jwt));
    } catch (err) {
      //keep the list we have: an empty one would look like the links were deleted
      console.warn(err);
      setNotice({ severity: 'error', text: "Couldn't refresh your shared links.", retry: refreshShares });
    }
  };

  const closeShared = () => {
    setSharedId(null);
    setCopyError('');
    setPendingCopy(false);
    window.history.replaceState(null, '', window.location.pathname);
  };

  const copySharedToGarage = async () => {
    if (!sharedId) return;
    if (!jwt) {
      //sign in first; the copy runs once the app token arrives
      setPendingCopy(true);
      setSignInOpen(true);
      return;
    }
    setPendingCopy(false);
    setCopying(true);
    setCopyError('');
    try {
      await copyShare(jwt, sharedId);
      closeShared();
      setNotice({ severity: 'success', text: 'Copied to your garage.' });
      setIsLoading(true);
      getBikes();
    } catch (err: any) {
      if (err?.code === 'FREE_LIMIT') openUpgrade('limit');
      if (err?.status === 401) logout();
      setCopyError(err?.message || 'Could not copy this setup. Please try again.');
    }
    setCopying(false);
  };

  useEffect(() => {
    if (jwt && pendingCopy) copySharedToGarage();
    // runs once when sign-in finishes; copySharedToGarage is a new function every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jwt, pendingCopy]);

  //Pro: every saved setup for every bike, loaded once and refreshed after changes
  const refreshSetups = async (): Promise<void> => {
    if (!jwt) return;
    try {
      setSetups(await listSetups(jwt));
    } catch (err) {
      //keep the list we have: an empty one would look like the setups were deleted
      console.warn(err);
      setNotice({ severity: 'error', text: "Couldn't refresh your saved setups.", retry: refreshSetups });
    }
  };

  //plan, bike count and limit for the signed-in user
  const refreshAccount = async (): Promise<IAccount | undefined> => {
    if (!jwt) return undefined;
    try {
      const a = await getAccount(jwt);
      setAccount(a);
      if (a.plan === 'pro' && a.billingEnabled) refreshSetups();
      else setSetups([]);
      if (a.billingEnabled) refreshShares();
      else setShares([]);
      return a;
    } catch (err: any) {
      console.warn(err);
      if (err?.status === 401) logout();
      return undefined;
    }
  };

  const openUpgrade = (reason: UpgradeReason = 'menu') => setUpgrade({ open: true, reason });

  const manageBilling = async () => {
    setIsLoading(true);
    try {
      const { url } = await openBillingPortal(jwt);
      window.location.assign(url);
    } catch (err: any) {
      setIsLoading(false);
      setNotice({ severity: 'error', text: err?.message || "Couldn't open billing. Please try again." });
    }
  };

  //after checkout, Stripe tells our webhook a moment later; check a few times until Pro shows up
  useEffect(() => {
    if (!jwt || !returnedFrom.checkout) return;
    if (returnedFrom.checkout === 'cancel') {
      setNotice({ severity: 'info', text: 'Checkout cancelled. You have not been charged.' });
    } else if (returnedFrom.checkout === 'success') {
      setNotice({ severity: 'info', text: 'Payment received. Setting up Pro…' });
      let tries = 0;
      const check = async () => {
        const a = await refreshAccount();
        if (a?.plan === 'pro') {
          setNotice({ severity: 'success', text: "You're on Pro. Thanks for supporting Setups.Bike!" });
        } else if (++tries < 8) {
          setTimeout(check, 2000);
        } else {
          setNotice({ severity: 'info', text: 'Payment received. Pro will appear in a minute; refresh if it doesn’t.' });
        }
      };
      check();
    }
    returnedFrom.checkout = null;
    // only when the token changes (on sign-in), not every time refreshAccount is recreated
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jwt]);

  //get googleAPI data once user logs in
  useEffect(
    () => {
        if (user) {
            fetch(`https://www.googleapis.com/oauth2/v1/userinfo?access_token=${user.credentialStr}`, {
                    headers: {
                        Authorization: `Bearer ${user.credentialStr}`,
                        Accept: 'application/json'
                    }
                })
                .then((res) => {
                    if (!res.ok) throw new Error(`userinfo ${res.status}`);
                    return res.json();
                })
                .then((data) => {
                    //set FE profile data
                    setProfile(data);
                    //toggles login/app screens
                    setIsAuthenticated(true);
                })
                .catch((err) => { console.warn(err); setUser(undefined); googleFailed(); });
        }
    },
    [ user ]
  );

  //after setting the FE profile data, create a user in DB
  //TODO errors gracefuly after creating initial row, clean that up maybe in the query
  useEffect(() => {
    if(profile && user) {
      const reqObj = {
        //addUser checks this with Google and takes the name and email from there
        accessToken: user.credentialStr,
        ...signupSource
      }
      addUser(reqObj);
    }
    // only when Google returns a profile, so sign-in runs once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  //garage is showing: fetch the dialogs and Pro features in the background, so opening one is instant
  useEffect(() => {
    if (isAauthenticated && bikes) preloadParts();
  }, [isAauthenticated, bikes]);

  //back online with a signed-in garage that never loaded: try again. Only after being offline: at
  //startup the sign-in effect below already loads it
  const wasOffline = useRef(false);
  useEffect(() => {
    if (wasOffline.current && !offline && jwt !== "" && !bikes) getBikes();
    wasOffline.current = offline;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline]);

  useEffect(() => {
    if(jwt !== "") {
      if (profile) saveSession({ token: jwt, profile });
      setIsLoading(true);
      getBikes();
    }
    // load the garage once per new token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jwt]);

  //add user lambda call
  const addUser = (reqObj: Record<string, unknown>) => {
    post<{ token: string }>('addUser', reqObj)
      .then(({ token }) => {
        //used up: a later profile change (saving a name) mustn't sign in again
        setUser(undefined);
        startSession(token);
        setPasskeyOffer('check');
      })
      .catch(err => {
        console.warn(err);
        //signing in again after the session expired: stay put, so unsaved edits aren't lost
        if (jwt === "") logout();
        setUser(undefined);
        googleFailed();
      });
  }

  const getBikes = async () => {
    const asked = Date.now();
    //also keeps the bike count and limit current after adds and deletes
    const accountLoaded = refreshAccount();
    try {
      const data = await post<IBike[]>('getBikes', { token: jwt });
      //the first time, wait for the account too: Pro adds rows to the cards, and a card that grows
      //under someone's finger swallows the tap. Not for long, though: the garage matters more
      if (!account) await Promise.race([accountLoaded, new Promise((r) => setTimeout(r, ACCOUNT_WAIT_MS))]);
      setBikes(data.sort((a, b) => a.garage_order - b.garage_order));
      setBikesAsOf(asked);
      setIsLoading(false);
    } catch (err) {
      //expired or invalid token: back to the sign-in screen
      if (err instanceof ApiError && err.status === 401) { logout(); return; }
      console.warn(err);
      setIsLoading(false);
      setOffline(!navigator.onLine);
      //offline, the banner explains and it loads again when back online; otherwise offer a retry
      if (navigator.onLine) {
        setNotice({ severity: 'error', text: "Couldn't load your garage.", retry: () => { setIsLoading(true); getBikes(); } });
      }
    }
  }
  
  
  //login button
  const login = useGoogleLogin({
    onSuccess: (codeResponse: any) => { setUser({credentialStr: codeResponse.access_token});},
    onError: (error) => { console.warn('Google sign-in failed', error); googleFailed(); },
    //the popup was closed (their choice, nothing to say) or never opened
    onNonOAuthError: (error) => {
      if (error.type === 'popup_closed') { setIsLoading(false); setPendingCopy(false); } else googleFailed();
    }
  });
  const { scriptLoadedSuccessfully: googleReady } = useGoogleOAuth();

  const googleFailed = () => {
    setIsLoading(false);
    setPendingCopy(false);
    setNotice({ severity: 'error', text: "Google sign-in didn't work. Try again, or use an email code." });
  };

  //from the sign-in dialog. A pending "copy to my garage" is kept, unlike when it's cancelled
  const startGoogle = () => {
    setSignInOpen(false);
    //Google's script is blocked or still loading: login() would silently do nothing
    if (!googleReady) { googleFailed(); return; }
    setIsLoading(true);
    login();
  };

  //a new app token from any sign-in. Usually from signed out; after an expired session the garage
  //is still on screen, and stays (with its unsaved edits) if it's the same rider
  const startSession = (token: string) => {
    if (jwt) {
      if (jwtDecode<IJWT>(jwt).app_user_id !== jwtDecode<IJWT>(token).app_user_id) clearAccountData();
      setNotice(null);
    }
    setIsLoading(true);
    setJwt(token);
  };

  const sessionExpired = () => {
    setSignInOpen(true);
    setNotice({ severity: 'error', text: 'Your session has expired. Sign in again to save your changes.' });
  };

  //email-code or passkey sign-in finished (SignInDialog); Google sign-in goes through login() above
  const emailSignedIn = (token: string, _isNew: boolean, method: 'email' | 'passkey') => {
    if (method === 'email') setPasskeyOffer('check');
    setSignInOpen(false);
    setProfile(profileFromToken(token));
    setIsAuthenticated(true);
    startSession(token);
  };

  //the name was saved (NameDialog): the new token carries it
  const nameSaved = (token: string) => {
    setProfile(profileFromToken(token));
    setJwt(token);
  };

  const needsName = (() => {
    if (!isAauthenticated || !jwt) return false;
    try { return !jwtDecode<IJWT>(jwt).first_name; } catch { return false; }
  })();

  //everything that belongs to one rider, so the next one starts clean
  const clearAccountData = () => {
    setBikes(undefined);
    setAccount(undefined);
    setSetups([]);
    setShares([]);
    setEmailPromptDone(false);
    setNameSkipped(false);
  };

  //logout button
  const logout = () => {
    googleLogout();
    saveSession(null);
    setIsAuthenticated(false);
    setIsLoading(false);
    setUser(undefined);
    setProfile(undefined);
    setJwt("");
    clearAccountData();
    setNotice(null);
    setPasskeyOffer('no');
  };

  //once after a Google or email-code sign-in (not a passkey one), after the name and email
  //questions: offer a passkey if this device can make one, it wasn't turned down here, and the
  //account has none
  const questionsDone = !!account && (!needsName || nameSkipped) && (account.marketingEmails !== null || emailPromptDone);
  useEffect(() => {
    if (passkeyOffer !== 'check' || !questionsDone || sharedId) return;
    let live = true;
    (async () => {
      const show = passkeysSupported() && !offerDismissed() && await deviceCanMakePasskeys()
        && (await listPasskeys(jwt).catch(() => [{}])).length === 0;
      if (live) setPasskeyOffer(show ? 'show' : 'no');
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passkeyOffer, questionsDone, sharedId]);

  const pastDue = account?.plan === 'pro' && account.planStatus === 'past_due';

  //the static landing page (index.html) shows when signed out with no shared setup open
  const showLanding = !isAauthenticated && !sharedId;
  useEffect(() => syncLanding(showLanding), [showLanding]);
  //its Clip In links open the sign-in dialog in place
  useEffect(() => listenForSignIn(() => setSignInOpen(true)), []);

  return (
    <ThemeProvider theme={theme}>
    <AppContext.Provider value={{ loading: isLoading, setLoading: setIsLoading, token: jwt, refreshBikes: getBikes, bikesAsOf, account, refreshAccount, openUpgrade, manageBilling, setups, refreshSetups, shares, refreshShares, sessionExpired }}>
      <LoadingOverlay visible={isLoading} />
      {!showLanding && <Header isAuth={isAauthenticated} profile={profile} bikeList={bikes} addBikeOpen={addBikeOpen} setAddBikeOpen={setAddBikeOpen} logout={logout}
        onAccountDeleted={() => { logout(); setNotice({ severity: 'success', text: 'Your account has been deleted.' }); }}/>}
      {offline && (
        <Alert severity='info' color='success' sx={{ maxWidth: 600, mx: 'auto', mb: 2, position: 'relative', zIndex: 1 }}>
          You're offline. Changes can't be saved until you're back online.
        </Alert>
      )}
      {sharedId ?
        <LazyPart fallback={<LoadingOverlay visible />}>
        <SharedSetupView shareId={sharedId} signedIn={!!jwt} belowWelcome={isAauthenticated} copying={copying} copyError={copyError}
          onCopy={copySharedToGarage} onClose={closeShared} />
        </LazyPart>
      : isAauthenticated && profile && bikes &&
        <div className='bikeInputForm'>
          {pastDue && (
            <Alert severity='warning' sx={{ maxWidth: 600, mx: 'auto', mb: 2 }}
              action={account?.canManageBilling ? <Button color='inherit' size='small' onClick={manageBilling}>Update card</Button> : undefined}>
              Your last Pro payment didn't go through. Update your card to keep Pro.
            </Alert>
          )}
          <div className='cardWrapper'>
            {bikes.map((e) => {
              return <BikeCard key={e.bike_id} thisBike={ e }/>
            })}
            {!isLoading && bikes.length === 0 && <Button className='swing ctaAdd' variant='contained' color='primary' onClick={() => setAddBikeOpen(true)}>Add a Bike</Button>}
          </div>
        </div>
      }
      <WhenOpened open={signInOpen}>
        <SignInDialog open={signInOpen} onClose={() => { setSignInOpen(false); setPendingCopy(false); }}
          onGoogle={startGoogle} onSignedIn={emailSignedIn} signupSource={signupSource} />
      </WhenOpened>
      <WhenOpened open={needsName && !nameSkipped}>
        <NameDialog open={needsName && !nameSkipped} token={jwt} onSaved={nameSaved} onSkip={() => setNameSkipped(true)} />
      </WhenOpened>
      {/* asked once of anyone who has never chosen (new sign-ups), after the name question */}
      {isAauthenticated && !sharedId && account?.marketingEmails === null && !emailPromptDone && (!needsName || nameSkipped) && (
        <LazyPart><EmailPrompt onDone={() => setEmailPromptDone(true)} /></LazyPart>
      )}
      {isAauthenticated && passkeyOffer === 'show' && (
        <LazyPart>
          <PasskeyOffer onDone={(added) => {
            setPasskeyOffer('no');
            if (added) setNotice({ severity: 'success', text: 'Passkey added. Next time, sign in with it instead of a code.' });
          }} />
        </LazyPart>
      )}
      <WhenOpened open={upgrade.open}>
        <UpgradeDialog open={upgrade.open} reason={upgrade.reason} onClose={() => setUpgrade({ ...upgrade, open: false })} />
      </WhenOpened>
      <Snackbar open={updateReady} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity='info' color='success' variant='filled'
          action={<Button color='inherit' size='small' onClick={applyUpdate}>Reload</Button>}>
          A new version of Setups.Bike is ready.
        </Alert>
      </Snackbar>
      <Snackbar open={!!notice} autoHideDuration={notice?.severity === 'success' ? 6000 : null} onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {/* bottom notifications are always the brand green; only errors are red (docs/STYLE_GUIDE.md) */}
        {notice ? <Alert severity={notice.severity} color={notice.severity === 'error' ? 'error' : 'success'}
          onClose={() => setNotice(null)} variant='filled'
          action={notice.retry && <Button color='inherit' size='small' onClick={() => { const { retry } = notice; setNotice(null); retry?.(); }}>Retry</Button>}>
          {notice.text}</Alert> : <span />}
      </Snackbar>
      {/* the landing page has its own static footer */}
      {!showLanding && <footer className='legalFooter'>
        <a href='terms.html'>Terms</a> · <a href='privacy.html'>Privacy</a> · <a href='refunds.html'>Refunds</a>
      </footer>}
    </AppContext.Provider>
    </ThemeProvider>
  )
}

export default App;
