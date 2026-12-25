import { render, screen, fireEvent, act } from '@testing-library/react';
import { useInstallOption, promptInstall, isIOS } from './pwa';
import InstallHelpDialog from './components/Header/AppMenu/InstallHelpDialog';

const setUA = (ua: string, touch = 0) => {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: touch, configurable: true });
};
const setStandalone = (on: boolean) => {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes('standalone'), media: q, addEventListener() {}, removeEventListener() {} })) as any;
};

function Probe() {
  return <span data-testid='opt'>{String(useInstallOption())}</span>;
}

afterEach(() => { setUA('Mozilla/5.0 (Windows NT 10.0) Chrome/120'); setStandalone(false); });

test('iPhone Safari gets Add to Home Screen steps', () => {
  setUA('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1');
  setStandalone(false);
  render(<Probe />);
  expect(screen.getByTestId('opt').textContent).toBe('ios');
});

test('iPad (reports as a Mac with touch) counts as iOS', () => {
  setUA('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15', 5);
  expect(isIOS()).toBe(true);
});

test('nothing is offered once the app is installed', () => {
  setUA('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  setStandalone(true);
  render(<Probe />);
  expect(screen.getByTestId('opt').textContent).toBe('null');
});

test('desktop Chrome offers Install App once the browser allows it, and uses its prompt', async () => {
  setStandalone(false);
  render(<Probe />);
  expect(screen.getByTestId('opt').textContent).toBe('null');
  const event: any = new Event('beforeinstallprompt');
  event.prompt = vi.fn(async () => {});
  event.userChoice = Promise.resolve({ outcome: 'accepted' });
  act(() => { window.dispatchEvent(event); });
  expect(screen.getByTestId('opt').textContent).toBe('prompt');
  let installed = false;
  await act(async () => { installed = await promptInstall(); });
  expect(event.prompt).toHaveBeenCalled();
  expect(installed).toBe(true);
  expect(screen.getByTestId('opt').textContent).toBe('null');
});

test('the iOS help explains Share > Add to Home Screen', () => {
  const onClose = vi.fn();
  render(<InstallHelpDialog open onClose={onClose} />);
  expect(screen.getByText('Add to Home Screen')).toBeTruthy();
  fireEvent.click(screen.getByText('Got it'));
  expect(onClose).toHaveBeenCalled();
});

describe('reloading when a service worker takes over', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  const reload = vi.fn();
  // a fresh copy of pwa.ts with a fake service worker container; returns "another worker took over"
  const start = async (controller: object | null) => {
    vi.resetModules();
    vi.stubEnv('PROD', true);
    const sw: any = Object.assign(new EventTarget(), {
      controller, register: async () => Object.assign(new EventTarget(), { waiting: null, installing: null }),
    });
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    vi.stubGlobal('location', { ...window.location, reload });
    (await import('./pwa')).registerServiceWorker();
    return () => sw.dispatchEvent(new Event('controllerchange'));
  };
  afterEach(() => {
    vi.unstubAllEnvs(); vi.unstubAllGlobals(); reload.mockClear();
    if (original) Object.defineProperty(navigator, 'serviceWorker', original); else delete (navigator as any).serviceWorker;
  });

  test('not on the first install, but on the update after it', async () => {
    const change = await start(null);
    change();
    expect(reload).not.toHaveBeenCalled();
    change();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('once, when an update replaces the version in charge', async () => {
    const change = await start({});
    change(); change();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
