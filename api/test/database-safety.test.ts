import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertSafeTestDatabase } from './helpers.js';

const LOCAL_URL =
  'postgresql://stockroom:stockroom@127.0.0.1:5432/stockroom_test';

const CI_URL =
  'postgresql://stockroom:stockroom@localhost:5432/stockroom';

function configureEnvironment(
  databaseUrl: string | undefined,
  ci = 'false',
  githubActions = 'false',
) {
  vi.stubEnv('DATABASE_URL', databaseUrl);
  vi.stubEnv('CI', ci);
  vi.stubEnv('GITHUB_ACTIONS', githubActions);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Test database safety', () => {
  it('allows the dedicated local test database', () => {
    configureEnvironment(LOCAL_URL);

    expect(() => assertSafeTestDatabase()).not.toThrow();
  });

  it('allows the disposable GitHub Actions database', () => {
    configureEnvironment(CI_URL, 'true', 'true');

    expect(() => assertSafeTestDatabase()).not.toThrow();
  });

  it('rejects the CI database outside GitHub Actions', () => {
    configureEnvironment(CI_URL);

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });

  it('rejects the CI database with only the CI flag', () => {
    configureEnvironment(CI_URL, 'true', 'false');

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });

  it('rejects the CI database with only the GitHub Actions flag', () => {
    configureEnvironment(CI_URL, 'false', 'true');

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });

  it('rejects the normal local application database', () => {
    configureEnvironment(
      'postgresql://stockroom:stockroom@127.0.0.1:5432/stockroom',
    );

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });

  it('rejects remote databases even in CI', () => {
    configureEnvironment(
      'postgresql://user:password@production.example.com:5432/stockroom_test',
      'true',
      'true',
    );

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });

  it('rejects a missing database URL', () => {
    configureEnvironment(undefined);

    expect(() => assertSafeTestDatabase()).toThrow(
      'Unsafe test database',
    );
  });
});
