import { render, screen } from '@testing-library/react';
import { AppContext, AppContent } from '../../App';
import UpgradeDialog from './UpgradeDialog';

const ctx: AppContent = {
  loading: false, setLoading: vi.fn(), token: 'tok', refreshBikes: vi.fn(),
  account: { plan: 'free', billingEnabled: true, bikeLimit: 3 } as any,
  refreshAccount: vi.fn(), openUpgrade: vi.fn(), manageBilling: vi.fn(),
  setups: [], refreshSetups: vi.fn(), shares: [], refreshShares: vi.fn(async () => {}), sessionExpired: vi.fn(),
};

// California's automatic renewal law: the terms are clear and conspicuous, next to the button.
test('the renewal terms are full-size text right before the plan buttons', () => {
  render(<AppContext.Provider value={ctx}><UpgradeDialog open reason='menu' onClose={vi.fn()} /></AppContext.Provider>);
  const terms = screen.getByTestId('renewal-terms');
  expect(terms).toHaveTextContent('every year at $24 on the yearly plan');
  expect(terms).toHaveTextContent('every month at $2.99 on the monthly plan');
  expect(terms).toHaveTextContent('No minimum term');
  expect(terms.className).toMatch(/MuiTypography-body2/); // not caption fine print

  // nothing between the terms and the first plan button in the page's reading order
  const yearly = screen.getByRole('button', { name: /\$24 \/ year/ });
  const all = Array.from(document.body.querySelectorAll('*'));
  const between = all.slice(all.indexOf(terms) + 1, all.indexOf(yearly))
    .filter((el) => !terms.contains(el) && !el.contains(yearly) && el.textContent?.trim());
  expect(between).toEqual([]);
});
