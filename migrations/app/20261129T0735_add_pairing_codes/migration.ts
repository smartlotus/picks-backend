#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/ddd9662f9898d0c6331fca07cc42278dcccecbcff2605a2452036f8a9ca79353/contract';
import startContract from '../../snapshots/ddd9662f9898d0c6331fca07cc42278dcccecbcff2605a2452036f8a9ca79353/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/e59137fe7687813e3002af8455c444a659dd51f22193f48d715aeda42250867b/contract';
import endContract from '../../snapshots/e59137fe7687813e3002af8455c444a659dd51f22193f48d715aeda42250867b/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'PairingCode',
        columns: [
          col('codeHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('usedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PairingCode',
        constraint: 'PairingCode_codeHash_key',
        columns: ['codeHash'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PairingCode',
        index: 'PairingCode_expiresAt_idx_6b6b8c10',
        columns: ['expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PairingCode',
        index: 'PairingCode_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PairingCode',
        foreignKey: {
          name: 'PairingCode_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
