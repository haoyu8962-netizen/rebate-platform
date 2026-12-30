// commission's admin rule version console (B2-03l, contract CT-24zzw; BR-CALC-22, BR-CALC-11):
// /admin/v1/commission-rules and its seven sub-routes. app.module imports this module on the admin
// entry only. Permission checks go through platform's AdminOperationGuard, which the admin module
// provides on the admin entry (commission never imports admin); the audit writer bound to each use
// case's transaction, content's configuration reader (commission.platforms) and the B2-03p
// beneficiary resolver come from app.module as options. Without a database (isolated HTTP unit
// tests) the routes still register and every call fails closed (50001).
//
// Also compiled by the `test` project: a class decorator only (no parameter decorators or
// parameter properties; dependencies are injected through factories).
import { type DynamicModule, Module } from '@nestjs/common';
import type { DB as Database } from '@couli/db';
import type { Kysely, Transaction } from 'kysely';
import {
  CLOCK,
  DB,
  ROOT_LOGGER,
  type AuditPort,
  type Clock,
  type RootLogger,
} from '../platform/index.ts';
import {
  createRulePublicationRunner,
  type RulePublicationRunner,
} from './application/rule-publication.ts';
import type { SnapshotBeneficiaryResolver } from './application/snapshot.ts';
import {
  AdminCommissionRulesController,
  COMMISSION_ADMIN_NAMES,
  COMMISSION_RULE_RUNNER,
  type CommissionAdminNames,
} from './http/admin/commission-rules.controller.ts';

export interface CommissionAdminOptions {
  /** Binds the audit port to a transaction handle (app.module: admin's createAuditWriter). */
  readonly auditWriter: (db: Kysely<Database>, clock: Clock) => AuditPort;
  /** A configuration value of the app read on the handle (app.module: content's reader). */
  readonly configValue: (
    db: Kysely<Database>,
    clock: Clock,
    appId: string,
    key: string,
  ) => Promise<unknown>;
  /** The trial's indirect-person resolver on the handle (app.module: B2-03p's resolver). */
  readonly beneficiaries: (db: Kysely<Database>, logger: RootLogger) => SnapshotBeneficiaryResolver;
  /** The publishers' names (app.module: admin's display name reader). */
  readonly adminNames: (db: Kysely<Database>) => CommissionAdminNames;
}

/** Stands in for the runner when the entry has no database: fails closed. */
function unavailable(): RulePublicationRunner {
  const fail = () => Promise.reject(new Error('commission: rule versions need the database'));
  return {
    list: fail,
    detail: fail,
    create: fail,
    validate: fail,
    trial: fail,
    publish: fail,
    revoke: fail,
    remove: fail,
  };
}

@Module({})
export class CommissionAdminModule {
  static forAdmin(options: CommissionAdminOptions): DynamicModule {
    return {
      module: CommissionAdminModule,
      controllers: [AdminCommissionRulesController],
      providers: [
        {
          provide: COMMISSION_RULE_RUNNER,
          inject: [CLOCK, ROOT_LOGGER, { token: DB, optional: true }],
          useFactory: (
            clock: Clock,
            logger: RootLogger,
            db?: Kysely<Database>,
          ): RulePublicationRunner =>
            db === undefined
              ? unavailable()
              : createRulePublicationRunner({
                  db,
                  clock,
                  auditOn: (trx: Transaction<Database>) => options.auditWriter(trx, clock),
                  configValue: (trx, appId, key) => options.configValue(trx, clock, appId, key),
                  beneficiaries: (trx) => options.beneficiaries(trx, logger),
                }),
        },
        {
          provide: COMMISSION_ADMIN_NAMES,
          inject: [{ token: DB, optional: true }],
          useFactory: (db?: Kysely<Database>): CommissionAdminNames =>
            db === undefined
              ? () => Promise.reject(new Error('commission: admin names need the database'))
              : options.adminNames(db),
        },
      ],
    };
  }
}
