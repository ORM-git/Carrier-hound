// @vitest-environment jsdom
// Row 8: order history keeps the amount that was charged, and a weekly price that is no longer sold printed as if
// it were today's price. The note appears only when the charged amount differs from today's catalog price for the
// same item, and it never prints today's price. Removing the comparison, or printing today's number, turns this red.
import React from 'react';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {render,screen,cleanup} from '@testing-library/react';
import PaymentHistory from '../PaymentHistory';
import {PLAN_PRICING, ADD_ON_PACKS} from '@/config/plans';

const mocks = vi.hoisted(() => ({from: vi.fn(), session: vi.fn()}));
vi.mock('@/lib/supabase/client', () => ({createClient: () => ({from: mocks.from, auth: {getSession: mocks.session}})}));
afterEach(() => {cleanup(); vi.unstubAllEnvs(); vi.clearAllMocks();});

function history(result: any) {
  vi.stubEnv('NEXT_PUBLIC_RAZORPAY_KEY_ID', 'rzp_live_fixture');
  const query: any = {select: vi.fn(() => query), eq: vi.fn(() => query), order: vi.fn(() => query), limit: vi.fn(async () => result)};
  mocks.from.mockReturnValue(query);
  render(<PaymentHistory userId="fixture-user" />);
}

const NOTE = /not today's price/i;
const order = (o: Record<string, unknown>) => ({
  id: `o-${o.amount_paise}`,
  provider_order_id: `order_${o.amount_paise}`,
  plan_code: null,
  addon_code: null,
  currency: 'INR',
  status: 'paid',
  created_at: '2026-11-27T05:00:00Z',
  paid_at: '2026-11-27T05:01:00Z',
  mode: 'live',
  ...o,
});

describe('order history states the price it was charged at (row 8)', () => {
  it('an order at a weekly price that is no longer sold carries the note, and today\'s price is not printed', async () => {
    history({data: [order({plan_code: 'weekly', amount_paise: 39900})]});
    await screen.findByText('Paid');
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(document.body.textContent).toContain('399');
    // The row must not print today's weekly price anywhere.
    expect(document.body.textContent).not.toContain(String(PLAN_PRICING.weekly.price_inr));
  });

  it('an order at today\'s price carries no note', async () => {
    history({data: [order({plan_code: 'monthly', amount_paise: PLAN_PRICING.monthly.price_paise})]});
    await screen.findByText('Paid');
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('an old one-time purchase never names an add-on, and still carries the price note when its price differs', async () => {
    const pack = ADD_ON_PACKS[0];
    history({data: [
      order({id: 'a', provider_order_id: 'order_a', addon_code: pack.code, amount_paise: pack.price * 100}),
      order({id: 'b', provider_order_id: 'order_b', addon_code: pack.code, amount_paise: (pack.price - 50) * 100}),
    ]});
    await screen.findAllByText('Paid');
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.getAllByText('One-time purchase')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/add-?on/i);
  });

  it('a non-INR order is never compared with the INR catalog, so it gets no note', async () => {
    history({data: [order({plan_code: 'monthly', amount_paise: 999, currency: 'USD'})]});
    await screen.findByText('Paid');
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('a plan code that is not in the catalog gets no note rather than a guess', async () => {
    history({data: [order({plan_code: 'legacy_lifetime', amount_paise: 12300})]});
    await screen.findByText('Paid');
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
