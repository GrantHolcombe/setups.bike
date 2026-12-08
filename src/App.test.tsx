import { render, screen } from '@testing-library/react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import App from './App';

// The landing page itself is static HTML in index.html (landing/landing.html, tested in
// e2e/landing.spec.ts). Signed out, React shows it and leaves the header and footer to it.
test('signed out, the app shows the static landing page and adds no header or footer of its own', () => {
  document.documentElement.className = 'in-app';
  render(
    <GoogleOAuthProvider clientId='test-client'>
      <App />
    </GoogleOAuthProvider>
  );
  expect(document.documentElement.classList.contains('in-app')).toBe(false);
  expect(screen.queryByRole('img', { name: 'Setups.Bike' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Terms' })).toBeNull();
});
