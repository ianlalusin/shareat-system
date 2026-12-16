import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthenticationError } from '@shareat/auth';

/**
 * T-663 S-06 - three causes of "could not verify", told apart: our configuration is missing (FIREBASE_PROJECT_ID), the token is bad/expired, the identity service's keys could not be fetched.
 * Each has its own log reason and its own caller sentence. MUTANTS: authApp() back inside the try (config reads as a bad token); key-fetch failures read as a bad token.
 */
const { warn, error, verifyIdToken, projectId } = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), verifyIdToken: vi.fn(), projectId: { value: 'p' as string | undefined } }));
vi.mock('@shareat/core/logger', () => ({ logger: { warn, error } }));
vi.mock('@shareat/core/env', () => ({ env: () => ({ FIREBASE_PROJECT_ID: projectId.value }) }));
vi.mock('firebase-admin/app', () => ({ getApps: () => [], initializeApp: () => ({ name: 'x' }) }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken }) }));

import { verifyFirebaseIdToken, SIGN_IN_NOT_CONFIGURED, SIGN_IN_SERVICE_UNREACHABLE } from '../src/lib/firebase-auth-admin';

beforeEach(() => {
  warn.mockReset();
  error.mockReset();
  verifyIdToken.mockReset();
  projectId.value = 'p';
});

describe('verifyFirebaseIdToken causes', () => {
  it('missing FIREBASE_PROJECT_ID: reason auth_config, "not set up" sentence', async () => {
    projectId.value = undefined;
    const err = await verifyFirebaseIdToken('t').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as Error).message).toBe(SIGN_IN_NOT_CONFIGURED);
    expect(error.mock.calls[0]![0].reason).toBe('auth_config');
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
  it('a rejected or expired token: reason token_rejected, the flat "could not be verified" sentence', async () => {
    verifyIdToken.mockRejectedValue(Object.assign(new Error('Firebase ID token has expired.'), { code: 'auth/id-token-expired' }));
    const err = await verifyFirebaseIdToken('t').catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/could not be verified/);
    expect(warn.mock.calls[0]![0].reason).toBe('token_rejected');
    expect(error).not.toHaveBeenCalled();
  });
  it('public keys unreachable: reason key_fetch_failed, "could not reach" sentence', async () => {
    verifyIdToken.mockRejectedValue(Object.assign(new Error('Error fetching public keys for Google certs: getaddrinfo ENOTFOUND'), { code: 'auth/internal-error' }));
    const err = await verifyFirebaseIdToken('t').catch((e: unknown) => e);
    expect((err as Error).message).toBe(SIGN_IN_SERVICE_UNREACHABLE);
    expect(error.mock.calls[0]![0].reason).toBe('key_fetch_failed');
    expect(warn).not.toHaveBeenCalled();
  });
});
