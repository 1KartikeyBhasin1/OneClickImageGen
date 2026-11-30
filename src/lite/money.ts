/**
 * Money, as shown to a person.
 *
 * Both providers bill in dollars, and the ledger on disk keeps dollars, because
 * that is the number that will appear on the card statement at the end of the
 * month and a stored rupee figure would drift away from it the moment the rate
 * moved. So dollars stay the unit of account and this is the only place that
 * turns one into the other.
 *
 * The rate is a setting, not a fact. Nothing here calls out to a rate feed: a
 * run that could not start because a currency API was down would be a
 * ridiculous way to lose a campaign, and a frame priced at ₹4.40 instead of
 * ₹4.38 has never changed anybody's mind. Set `USD_INR_RATE` when it has
 * drifted far enough to matter.
 *
 * `USD_INR_RATE` is a server variable, not a `NEXT_PUBLIC_` one, so the browser
 * cannot read it: the pages that run in a browser take the rate as a prop and
 * hand it to `inr` as its second argument. A client component that skipped that
 * would quietly price everything at the default while the server used the rate
 * that was set.
 */

/** What one dollar is taken to be worth. Override with `USD_INR_RATE`. */
export const USD_INR = Number(process.env.USD_INR_RATE ?? 88);

/**
 * A dollar amount as rupees, grouped the Indian way: ₹1,23,456, not ₹123,456.
 *
 * Paise appear only where they carry information. The cut is at ₹20, which is
 * where per-frame prices stop and totals begin: a frame is ₹4.4 and a reference
 * adds ₹2.1, and without the decimal the three quality tiers would all read as
 * ₹4 — while a set is ₹54 and a budget ₹88, where a decimal is just noise.
 * Anything under half a paisa shows as ₹0 rather than rounding up to something
 * that was never spent.
 */
export function inr(usd: number): string {
  return inrAt(usd, USD_INR);
}

/**
 * The same, at a rate handed in: what a client component uses, since it cannot
 * read the server's own.
 *
 * It is a separate function rather than a second argument to `inr` so that
 * `prices.map(inr)` stays correct — `map` passes the index as the second
 * argument, which would quietly price everything at a rate of 0, 1, 2…
 */
export function inrAt(usd: number, rate: number): string {
  const value = usd * rate;
  const digits = value > 0 && value < 20 ? 1 : 0;
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/**
 * The same amount with the dollars it is really billed in, for the one place
 * that has to reconcile against an invoice: `₹46 (US$0.52)`.
 */
export function inrWithUsd(usd: number, rate: number = USD_INR): string {
  return `${inrAt(usd, rate)} (US$${usd.toFixed(3)})`;
}
