/**
 * Agent keypair loading.
 *
 * Keys live in `service/keys/<role>.key` (one hex private key per file,
 * mode 600, NEVER committed — see `keys/.gitignore`). The contract
 * builder creates them; until then the code reads whatever directory
 * `SETTLESAFE_KEYS_DIR` points at, so tests can use throwaway keypairs
 * in /tmp without ever touching this workdir.
 *
 * NEVER load Danny's wallets (0x99eF…, 0xf2c6…, 0x8430…baf) here.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import type { PrivateKeyAccount } from 'viem/accounts';

export type AgentRole = 'buyer' | 'seller' | 'verifier' | 'adapter';

export function keysDir(): string {
  return resolve(
    process.env.SETTLESAFE_KEYS_DIR ??
      join(process.cwd(), 'keys'),
  );
}

export function loadKey(role: AgentRole): `0x${string}` {
  const path = join(keysDir(), `${role}.key`);
  if (!existsSync(path)) {
    throw new Error(
      `Missing key file for role "${role}": ${path}\n` +
        `Create it with a FRESH test keypair (mode 600) — never a real wallet.\n` +
        `For local testing, point SETTLESAFE_KEYS_DIR at a /tmp dir with dummy keys.`,
    );
  }
  const raw = readFileSync(path, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(`Key file ${path} is not a 0x-prefixed 32-byte private key.`);
  }
  return raw as `0x${string}`;
}

export function loadAccount(role: AgentRole): PrivateKeyAccount {
  return privateKeyToAccount(loadKey(role));
}
