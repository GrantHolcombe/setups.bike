# BIMI: the Setups.Bike logo in inboxes

Board card: "Configure app logo for BIMI in resend" (Marketing). The full plan is on the card.
Source: Resend's guide, https://resend.com/docs/dashboard/domains/bimi

## Logo file

[setups-bike-bimi.svg](setups-bike-bimi.svg) is made by [make_bimi_svg.py](make_bimi_svg.py),
which traces `public/logo512.png` (Grant's original design):

- SVG Tiny P/S (`version="1.2"`, `baseProfile="tiny-ps"`), with a `<title>`, a square 512
  viewBox, a solid red background, and the white mark as one path. No scripts, images or
  links. 9.6 KB (the limit is 32 KB).
- The mark is at 90% size, so it stays inside the circular crop some inboxes use.
- Checked 2026-11-23 against those rules and by eye next to the PNG. Before publishing, also
  run it through the BIMI group's checker (https://bimigroup.org/bimi-generator/).
- If an original vector file of the logo turns up, use it instead of the trace.

## App mark (for the dev session)

[setups-bike-mark.svg](setups-bike-mark.svg): the same trace as a plain SVG, the white mark only,
transparent background, cropped to the mark (377 x 294), 6.0 KB (2.3 KB gzipped). It's meant to
replace the header's `Setups-350.webp`. **The dev session went another way (2026-11-23):** it
traced the whole header artwork, lettering included, into `public/img/logos/setups-logo.svg`
(25.9 KB raw, about 9 KB gzipped), because the Fira Sans-like lettering isn't installed on most
devices. So the mark-only file is for email and other marketing use.

## Steps

1. ✅ **Hosted** at `https://setups.bike/bimi/logo.svg` (live 2026-11-23: 200, `image/svg+xml`,
   identical bytes; exempt from the North America geo limit).
2. ✅ **BIMI record** added in Cloudflare 2026-11-23 and resolving: TXT
   `default._bimi.mail.setups.bike` = `v=BIMI1; l=https://setups.bike/bimi/logo.svg;` (add
   `a=<certificate .pem URL>` once there is a certificate).
3. ✅ **DMARC `p=quarantine`** live on `setups.bike` since 2026-12-08 (`pct` defaults to 100;
   `mail.setups.bike` inherits it). Yahoo can now show the logo, though it may also weigh sending
   volume and reputation. Still to do: run the BIMI checker (https://bimigroup.org/bimi-generator/)
   against `mail.setups.bike`.
4. **Later, when revenue covers it:** a CMC certificate (DigiCert, GlobalSign or SSL.com) for
   Gmail. Proof of more than a year of public use: the logo has been in the repo since
   2024-07-20, and the Wayback Machine has setups.bike from 2024-10-12. Issuers also want
   public proof the business exists (for example a Google Business Profile). Apple Mail needs a
   VMC, which needs a registered trademark.
