import { PRICES, renewalTerms } from './billing';

test('the renewal terms state each price and interval, no minimum, and how to cancel', () => {
  const terms = renewalTerms();
  expect(terms).toContain(`every year at ${PRICES.year.amount} on the yearly plan`);
  expect(terms).toContain(`every month at ${PRICES.month.amount} on the monthly plan`);
  expect(terms).toContain('renews automatically until you cancel');
  expect(terms).toContain('No minimum term');
  expect(terms).toContain('Manage Subscription');
});

test('the plan buttons and the terms use the same prices', () => {
  expect(PRICES.year.label.startsWith(PRICES.year.amount)).toBe(true);
  expect(PRICES.month.label.startsWith(PRICES.month.amount)).toBe(true);
});
