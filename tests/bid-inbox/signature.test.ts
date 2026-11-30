import { Resend } from 'resend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signForwarder, signStandard, verifyInbound } from '@/lib/signals/bid-inbox/signature';

const SECRET = `whsec_${Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')}`;
const NOW = new Date('2026-11-29T15:00:00Z');
const ts = (offset = 0) => String(Math.floor(NOW.getTime() / 1000) + offset);
const BODY = JSON.stringify({ type: 'email.received', data: { email_id: 'e1' } });
const h = (o: Record<string, string>) => new Headers(o);

describe('signature check (Standard Webhooks, the scheme Resend uses)', () => {
  afterEach(() => vi.useRealTimers());

  it('accepts a signature the Resend SDK itself accepts, and the SDK accepts ours', () => {
    const id = 'msg_1';
    const sig = signStandard(SECRET, id, ts(), BODY);
    // The Resend SDK's own verifier (the same library Resend signs with) agrees with the signature this module makes.
    // The SDK checks the timestamp against the real clock: hold it at NOW for this call.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const sdk = new Resend('re_test_key').webhooks.verify({ payload: BODY, headers: { id, timestamp: ts(), signature: sig }, webhookSecret: SECRET });
    expect(sdk.type).toBe('email.received');
    expect(verifyInbound({ body: BODY, headers: h({ 'svix-id': id, 'svix-timestamp': ts(), 'svix-signature': sig }), secret: SECRET, now: NOW })).toEqual({ ok: true, scheme: 'standard' });
  });

  it('accepts one good signature among several, and the webhook-* header names', () => {
    const sig = signStandard(SECRET, 'm', ts(), BODY);
    const many = `v1,AAAA ${sig} v2,BBBB`;
    expect(verifyInbound({ body: BODY, headers: h({ 'webhook-id': 'm', 'webhook-timestamp': ts(), 'webhook-signature': many }), secret: SECRET, now: NOW }).ok).toBe(true);
  });

  it('refuses a changed body, a wrong secret, a changed id, a stale or future timestamp', () => {
    const sig = signStandard(SECRET, 'm', ts(), BODY);
    const base = { 'svix-id': 'm', 'svix-timestamp': ts(), 'svix-signature': sig };
    expect(verifyInbound({ body: `${BODY} `, headers: h(base), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyInbound({ body: BODY, headers: h(base), secret: `whsec_${Buffer.from('another secret value here!!').toString('base64')}`, now: NOW })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifyInbound({ body: BODY, headers: h({ ...base, 'svix-id': 'other' }), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'mismatch' });
    const old = signStandard(SECRET, 'm', ts(-301), BODY);
    expect(verifyInbound({ body: BODY, headers: h({ 'svix-id': 'm', 'svix-timestamp': ts(-301), 'svix-signature': old }), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'stale' });
    const future = signStandard(SECRET, 'm', ts(301), BODY);
    expect(verifyInbound({ body: BODY, headers: h({ 'svix-id': 'm', 'svix-timestamp': ts(301), 'svix-signature': future }), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'stale' });
  });

  it('refuses anything unsigned, and everything when no secret is set', () => {
    expect(verifyInbound({ body: BODY, headers: h({}), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'no_signature' });
    expect(verifyInbound({ body: BODY, headers: h({ 'svix-id': 'm' }), secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'no_signature' });
    const sig = signStandard(SECRET, 'm', ts(), BODY);
    const signed = h({ 'svix-id': 'm', 'svix-timestamp': ts(), 'svix-signature': sig });
    for (const secret of [undefined, '', '   ']) expect(verifyInbound({ body: BODY, headers: signed, secret, now: NOW })).toEqual({ ok: false, reason: 'no_secret' });
  });
});

describe('signature check (a forwarder such as a Cloudflare Email Routing worker)', () => {
  const secret = 'a-long-shared-secret-for-the-forwarder';
  it('accepts sha256=<hex of HMAC over "<timestamp>.<body>"> within five minutes', () => {
    const sig = signForwarder(secret, ts(), BODY);
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-timestamp': ts(), 'x-holler-signature': sig }), secret, now: NOW })).toEqual({ ok: true, scheme: 'holler' });
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-timestamp': ts(), 'x-holler-signature': sig.replace('sha256=', '') }), secret, now: NOW }).ok).toBe(true);
  });
  it('refuses a wrong secret, a changed body, a stale timestamp and a header with no timestamp', () => {
    const sig = signForwarder(secret, ts(), BODY);
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-timestamp': ts(), 'x-holler-signature': sig }), secret: 'nope', now: NOW }).ok).toBe(false);
    expect(verifyInbound({ body: `${BODY}x`, headers: h({ 'x-holler-timestamp': ts(), 'x-holler-signature': sig }), secret, now: NOW }).ok).toBe(false);
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-timestamp': ts(-400), 'x-holler-signature': signForwarder(secret, ts(-400), BODY) }), secret, now: NOW })).toEqual({ ok: false, reason: 'stale' });
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-signature': sig }), secret, now: NOW })).toEqual({ ok: false, reason: 'no_signature' });
  });
  it('a plain shared-secret header is not accepted (a replayable value proves nothing about the body)', () => {
    expect(verifyInbound({ body: BODY, headers: h({ 'x-holler-secret': secret, authorization: `Bearer ${secret}` }), secret, now: NOW })).toEqual({ ok: false, reason: 'no_signature' });
  });
});
